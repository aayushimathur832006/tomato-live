const crypto = require('crypto');
const { Prisma } = require('@prisma/client');

const { prisma } = require('../config/database');
const HttpError = require('../utils/http-error');
const { serializeOrder } = require('../utils/order-response');
const { enqueueDispatch } = require('../config/queue');
const {
  publishOrderEvent,
} = require('./tracking-events.service');

const MAX_P2028_RETRIES = 2;
const P2028_RETRY_DELAY_MS = 100;

function logPrismaTransactionError(error) {
  console.error('Prisma transaction error.', {
    code: error.code,
    message: error.message,
  });
}

function mapPrismaTransactionError(error) {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError
    && error.code === 'P2028'
  ) {
    logPrismaTransactionError(error);

    return new HttpError(
      503,
      'Database transaction is temporarily unavailable.'
    );
  }

  if (
    error instanceof Prisma.PrismaClientKnownRequestError
    && error.code === 'P2034'
  ) {
    logPrismaTransactionError(error);

    return new HttpError(
      409,
      'Order status changed concurrently. Please retry.'
    );
  }

  return error;
}

async function waitForP2028Retry(attempt) {
  await new Promise((resolve) => {
    setTimeout(resolve, P2028_RETRY_DELAY_MS * (attempt + 1));
  });
}

const ORDER_INCLUDE = {
  customer: {
    select: {
      id: true,
      email: true,
      fullName: true,
      phone: true,
      role: true,
    },
  },
  restaurant: {
    select: {
      id: true,
      ownerId: true,
      name: true,
      address: true,
      phone: true,
    },
  },
  rider: {
    select: {
      id: true,
      userId: true,
      vehicleType: true,
      isAvailable: true,
    },
  },
  items: {
    orderBy: { createdAt: 'asc' },
  },
};

function requestHash(input) {
  const normalized = {
    restaurantId: input.restaurantId,
    deliveryAddress: input.deliveryAddress,
    deliveryLatitude: input.deliveryLatitude,
    deliveryLongitude: input.deliveryLongitude,
    deliveryLatitude: input.deliveryLatitude,
    deliveryLongitude: input.deliveryLongitude,
    deliveryFeeCents: input.deliveryFeeCents,
    items: input.items.map((item) => ({
      itemName: item.itemName,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
    })),
  };

  return crypto
    .createHash('sha256')
    .update(JSON.stringify(normalized))
    .digest('hex');
}

function moneyFromCents(cents) {
  return new Prisma.Decimal(cents).div(100);
}

function canViewOrder(order, user) {
  if (user.role === 'ADMIN') {
    return true;
  }

  if (user.role === 'CUSTOMER') {
    return order.customerId === user.id;
  }

  if (user.role === 'RESTAURANT_OWNER') {
    return order.restaurant.ownerId === user.id;
  }

  if (user.role === 'RIDER') {
    return Boolean(order.rider && order.rider.userId === user.id);
  }

  return false;
}

function allowedStatusTransition(role, currentStatus, nextStatus, order, userId) {
  if (role === 'ADMIN') {
    const adminTransitions = {
      PLACED: ['ACCEPTED', 'CANCELLED'],
      ACCEPTED: ['READY', 'CANCELLED'],
      READY: ['PICKED_UP', 'CANCELLED'],
      PICKED_UP: ['DELIVERED', 'CANCELLED'],
    };

    return (adminTransitions[currentStatus] || []).includes(nextStatus);
  }

  if (role === 'CUSTOMER') {
    return currentStatus === 'PLACED' && nextStatus === 'CANCELLED'
      && order.customerId === userId;
  }

  if (role === 'RESTAURANT_OWNER') {
    if (order.restaurant.ownerId !== userId) {
      return false;
    }

    const ownerTransitions = {
      PLACED: ['CANCELLED'],
      ACCEPTED: ['READY', 'CANCELLED'],
    };

    if (
      currentStatus === 'PLACED'
      && nextStatus === 'ACCEPTED'
      && order.payment
      && order.payment.status === 'SUCCEEDED'
    ) {
      return true;
    }

    return (ownerTransitions[currentStatus] || []).includes(nextStatus);
  }

  if (role === 'RIDER') {
    if (!order.rider || order.rider.userId !== userId) {
      return false;
    }

    const riderTransitions = {
      READY: ['PICKED_UP'],
      PICKED_UP: ['DELIVERED'],
    };

    return (riderTransitions[currentStatus] || []).includes(nextStatus);
  }

  return false;
}

async function findOrderForResponse(tx, orderId) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: ORDER_INCLUDE,
  });

  if (!order) {
    throw new HttpError(500, 'Order could not be loaded.');
  }

  return serializeOrder(order);
}

async function resolveExistingIdempotentOrder(
  customerId,
  idempotencyKey,
  requestHash
) {
  const existingKey = await prisma.idempotencyKey.findUnique({
    where: {
      customerId_key: {
        customerId,
        key: idempotencyKey,
      },
    },
  });

  if (!existingKey) {
    return null;
  }

  if (existingKey.requestHash !== requestHash) {
    throw new HttpError(
      409,
      'Idempotency-Key was already used with a different request.'
    );
  }

  const order = await prisma.order.findUnique({
    where: { id: existingKey.orderId },
    include: ORDER_INCLUDE,
  });

  if (!order) {
    throw new HttpError(500, 'Order could not be loaded.');
  }

  return {
    created: false,
    order: serializeOrder(order),
  };
}

async function createOrder(customerId, input, idempotencyKey) {
  const hash = requestHash(input);

  async function createInTransaction(tx) {
    const existingKey = await tx.idempotencyKey.findUnique({
      where: {
        customerId_key: {
          customerId,
          key: idempotencyKey,
        },
      },
    });

    if (existingKey) {
      if (existingKey.requestHash !== hash) {
        throw new HttpError(
          409,
          'Idempotency-Key was already used with a different request.'
        );
      }

      return {
        created: false,
        order: await findOrderForResponse(tx, existingKey.orderId),
      };
    }

    const restaurant = await tx.restaurant.findUnique({
      where: { id: input.restaurantId },
      select: { id: true },
    });

    if (!restaurant) {
      throw new HttpError(404, 'Restaurant not found.');
    }

    const subtotalCents = input.items.reduce(
      (sum, item) => sum + item.unitPriceCents * item.quantity,
      0
    );
    const totalCents = subtotalCents + input.deliveryFeeCents;

    const order = await tx.order.create({
      data: {
        customerId,
        restaurantId: input.restaurantId,
        status: 'PLACED',
        deliveryAddress: input.deliveryAddress,
        deliveryLatitude: input.deliveryLatitude,
        deliveryLongitude: input.deliveryLongitude,
        deliveryFee: moneyFromCents(input.deliveryFeeCents),
        subtotal: moneyFromCents(subtotalCents),
        total: moneyFromCents(totalCents),
        items: {
          create: input.items.map((item) => ({
            itemName: item.itemName,
            quantity: item.quantity,
            unitPrice: moneyFromCents(item.unitPriceCents),
            lineTotal: moneyFromCents(item.unitPriceCents * item.quantity),
          })),
        },
      },
    });

    await tx.idempotencyKey.create({
      data: {
        customerId,
        key: idempotencyKey,
        requestHash: hash,
        orderId: order.id,
      },
    });

    return {
      created: true,
      order: await findOrderForResponse(tx, order.id),
    };
  }

  for (let attempt = 0; attempt <= MAX_P2028_RETRIES; attempt += 1) {
    try {
      return await prisma.$transaction(
        (tx) => createInTransaction(tx),
        {
          isolationLevel: 'Serializable',
          maxWait: 5000,
          timeout: 10000,
        }
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2028' && attempt < MAX_P2028_RETRIES) {
          logPrismaTransactionError(error);
          await waitForP2028Retry(attempt);
          continue;
        }

        if (error.code === 'P2034' && attempt < MAX_P2028_RETRIES) {
          logPrismaTransactionError(error);
          await waitForP2028Retry(attempt);
          continue;
        }

        if (error.code === 'P2034') {
          const existingResult = await resolveExistingIdempotentOrder(
            customerId,
            idempotencyKey,
            hash
          );

          if (existingResult) {
            return existingResult;
          }

          throw mapPrismaTransactionError(error);
        }

        if (error.code === 'P2028') {
          throw mapPrismaTransactionError(error);
        }

        if (error.code === 'P2002') {
          const existingResult = await resolveExistingIdempotentOrder(
            customerId,
            idempotencyKey,
            hash
          );

          if (existingResult) {
            return existingResult;
          }
        }
      }

      throw error;
    }
  }

  throw new HttpError(409, 'The order request could not be completed.');
}

async function getOrder(orderId, user) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: ORDER_INCLUDE,
  });

  if (!order) {
    throw new HttpError(404, 'Order not found.');
  }

  if (!canViewOrder(order, user)) {
    throw new HttpError(403, 'You do not have permission to view this order.');
  }

  return serializeOrder(order);
}

async function transitionOrderStatus(orderId, nextStatus, user) {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          restaurant: {
            select: { ownerId: true },
          },
          rider: {
            select: { userId: true },
          },
          payment: {
            select: { status: true },
          },
        },
      });

      if (!order) {
        throw new HttpError(404, 'Order not found.');
      }

      if (
        !allowedStatusTransition(
          user.role,
          order.status,
          nextStatus,
          order,
          user.id
        )
      ) {
        const isOwnerOrRider =
          (user.role === 'RESTAURANT_OWNER'
            && order.restaurant.ownerId === user.id)
          || (user.role === 'RIDER'
            && order.rider && order.rider.userId === user.id);

        if (
          user.role === 'CUSTOMER'
          || user.role === 'ADMIN'
          || isOwnerOrRider
        ) {
          throw new HttpError(
            400,
            'This order status transition is not allowed.'
          );
        }

        throw new HttpError(
          403,
          'You do not have permission to change this order.'
        );
      }

      const updated = await tx.order.updateMany({
        where: {
          id: orderId,
          status: order.status,
        },
        data: { status: nextStatus },
      });

      if (updated.count !== 1) {
        throw new HttpError(
          409,
          'Order status changed concurrently. Please retry.'
        );
      }

      return findOrderForResponse(tx, orderId);
    }, {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    });

    if (nextStatus === 'READY') {
      await enqueueDispatch(orderId);
    }

    await publishOrderEvent(orderId, {
      type: 'status',
      status: nextStatus,
      riderId: result.riderId,
    });

    return result;
  } catch (error) {
    throw mapPrismaTransactionError(error);
  }
}

module.exports = {
  createOrder,
  getOrder,
  transitionOrderStatus,
};

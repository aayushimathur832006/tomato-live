const { Prisma } = require('@prisma/client');

const { prisma } = require('../config/database');
const {
  enqueueDispatch,
  enqueueOfferExpiry,
} = require('../config/queue');
const {
  findNearbyOnlineRiders,
} = require('./rider-location.service');
const HttpError = require('../utils/http-error');
const {
  publishOrderEvent,
} = require('./tracking-events.service');

const OFFER_TTL_MS = 30 * 1000;
const DISPATCH_RADIUS_KM = 20;
const MAX_TRANSACTION_RETRIES = 2;
const RETRY_DELAY_MS = 100;

function isTransactionConflict(error) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError
    && (
      error.code === 'P2034'
      || error.code === 'P2028'
      || (
        error.code === 'P2010'
        && /40001|serialization failure|could not serialize/i.test(
          error.message
        )
      )
    )
  );
}

async function waitForRetry(attempt) {
  await new Promise((resolve) => {
    setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1));
  });
}

async function lockRider(tx, riderId) {
  await tx.$queryRaw`
    SELECT "id"
    FROM "riders"
    WHERE "id" = ${riderId}::uuid
    FOR UPDATE
  `;
}

async function lockOrder(tx, orderId) {
  await tx.$queryRaw`
    SELECT "id"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
    FOR UPDATE
  `;
}

async function createOfferForRider(order, riderId, now) {
  async function createOffer(tx) {
    await lockOrder(tx, order.id);
    await lockRider(tx, riderId);

    const rider = await tx.rider.findUnique({
      where: { id: riderId },
      select: {
        id: true,
        deliveryCapacity: true,
        isAvailable: true,
      },
    });

    if (!rider || !rider.isAvailable) {
      return null;
    }

    const existingPendingOffer = await tx.riderOffer.findFirst({
      where: {
        orderId: order.id,
        status: 'PENDING',
      },
      select: {
        id: true,
      },
    });

    if (existingPendingOffer) {
      return null;
    }

    const [activeOrders, pendingOffers] = await Promise.all([
      tx.order.count({
        where: {
          riderId,
          status: {
            in: ['READY', 'PICKED_UP'],
          },
        },
      }),
      tx.riderOffer.count({
        where: {
          riderId,
          status: 'PENDING',
          expiresAt: {
            gt: now,
          },
        },
      }),
    ]);

    if (activeOrders + pendingOffers >= rider.deliveryCapacity) {
      return null;
    }

    const expiresAt = new Date(now.getTime() + OFFER_TTL_MS);

    return tx.riderOffer.create({
      data: {
        orderId: order.id,
        riderId,
        amount: order.deliveryFee,
        status: 'PENDING',
        expiresAt,
      },
    });
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await prisma.$transaction(
        createOffer,
        {
          isolationLevel: 'Serializable',
          maxWait: 5000,
          timeout: 10000,
        }
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002'
      ) {
        return prisma.riderOffer.findUnique({
          where: {
            orderId_riderId: {
              orderId: order.id,
              riderId,
            },
          },
        });
      }

      if (isTransactionConflict(error) && attempt < 4) {
        await new Promise((resolve) => {
          setTimeout(resolve, 100 * (attempt + 1));
        });
        continue;
      }

      throw error;
    }
  }

  throw new HttpError(409, 'Rider capacity changed concurrently.');
}

async function dispatchOrder(orderId, options = {}) {
  const now = options.now || new Date();
  const findNearby =
    options.findNearbyOnlineRiders || findNearbyOnlineRiders;

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      riderId: true,
      deliveryFee: true,
      deliveryLatitude: true,
      deliveryLongitude: true,
    },
  });

  if (!order || order.status !== 'READY' || order.riderId) {
    return null;
  }

  if (
    order.deliveryLatitude === null
    || order.deliveryLongitude === null
  ) {
    return null;
  }

  const priorOffers = await prisma.riderOffer.findMany({
    where: { orderId },
    select: { riderId: true },
  });
  const excludedRiderIds = new Set(
    priorOffers.map((offer) => offer.riderId)
  );

  const nearbyRiders = await findNearby({
    latitude: order.deliveryLatitude,
    longitude: order.deliveryLongitude,
    radius: options.radius || DISPATCH_RADIUS_KM,
    unit: 'km',
  }, now.getTime());

  for (const rider of nearbyRiders) {
    if (excludedRiderIds.has(rider.id)) {
      continue;
    }

    const offer = await createOfferForRider(order, rider.id, now);

    if (offer) {
      await enqueueOfferExpiry(
        offer.id,
        offer.expiresAt.getTime() - now.getTime()
      );

      return offer;
    }
  }

  return null;
}

async function verifyRiderOwnership(riderId, user) {
  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: { id: true, userId: true },
  });

  if (!rider) {
    throw new HttpError(404, 'Rider not found.');
  }

  if (user.role === 'RIDER' && rider.userId !== user.id) {
    throw new HttpError(403, 'You can only manage your own offers.');
  }

  return rider;
}

async function acceptOffer(riderId, offerId, user, now = new Date()) {
  await verifyRiderOwnership(riderId, user);

  let result;

  for (let attempt = 0; attempt <= MAX_TRANSACTION_RETRIES; attempt += 1) {
    try {
      result = await prisma.$transaction(async (tx) => {
      await lockRider(tx, riderId);

      const offer = await tx.riderOffer.findUnique({
        where: { id: offerId },
      });

      if (!offer || offer.riderId !== riderId) {
        throw new HttpError(404, 'Rider offer not found.');
      }

      if (offer.status !== 'PENDING') {
        throw new HttpError(409, 'Rider offer is no longer pending.');
      }

      if (offer.expiresAt <= now) {
        await tx.riderOffer.update({
          where: { id: offerId },
          data: { status: 'EXPIRED' },
        });

        return {
          expired: true,
          orderId: offer.orderId,
        };
      }

      await lockOrder(tx, offer.orderId);

      const order = await tx.order.findUnique({
        where: { id: offer.orderId },
        select: {
          id: true,
          status: true,
          riderId: true,
        },
      });

      if (!order || order.status !== 'READY' || order.riderId) {
        await tx.riderOffer.update({
          where: { id: offerId },
          data: { status: 'DECLINED' },
        });

        throw new HttpError(409, 'Order is no longer available.');
      }

      const rider = await tx.rider.findUnique({
        where: { id: riderId },
        select: { deliveryCapacity: true },
      });
      const activeOrders = await tx.order.count({
        where: {
          riderId,
          status: {
            in: ['READY', 'PICKED_UP'],
          },
        },
      });

      if (activeOrders >= rider.deliveryCapacity) {
        await tx.riderOffer.update({
          where: { id: offerId },
          data: { status: 'DECLINED' },
        });

        return {
          capacityUnavailable: true,
          orderId: offer.orderId,
        };
      }

      const offerUpdated = await tx.riderOffer.updateMany({
        where: {
          id: offerId,
          status: 'PENDING',
          expiresAt: {
            gt: now,
          },
        },
        data: { status: 'ACCEPTED' },
      });

      if (offerUpdated.count !== 1) {
        throw new HttpError(409, 'Rider offer changed concurrently.');
      }

      const orderUpdated = await tx.order.updateMany({
        where: {
          id: offer.orderId,
          status: 'READY',
          riderId: null,
        },
        data: { riderId },
      });

      if (orderUpdated.count !== 1) {
        throw new HttpError(409, 'Order was assigned concurrently.');
      }

      return {
        offerId,
        orderId: offer.orderId,
        riderId,
        status: 'ACCEPTED',
      };
      }, {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 10000,
      });
      break;
    } catch (error) {
      if (
        isTransactionConflict(error)
        && attempt < MAX_TRANSACTION_RETRIES
      ) {
        await waitForRetry(attempt);
        continue;
      }

      if (isTransactionConflict(error)) {
        throw new HttpError(
          409,
          'Offer changed concurrently. Please retry.'
        );
      }

      throw error;
    }
  }

  if (result.expired) {
    await enqueueDispatch(result.orderId);
    throw new HttpError(410, 'Rider offer has expired.');
  }

  if (result.capacityUnavailable) {
    await enqueueDispatch(result.orderId);
    throw new HttpError(409, 'Rider capacity is no longer available.');
  }

  await publishOrderEvent(result.orderId, {
    type: 'assignment',
    status: 'READY',
    riderId: result.riderId,
  });

  return result;
}

async function rejectOffer(riderId, offerId, user, now = new Date()) {
  await verifyRiderOwnership(riderId, user);

  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockRider(tx, riderId);

      const offer = await tx.riderOffer.findUnique({
        where: { id: offerId },
      });

      if (!offer || offer.riderId !== riderId) {
        throw new HttpError(404, 'Rider offer not found.');
      }

      if (offer.status !== 'PENDING') {
        throw new HttpError(409, 'Rider offer is no longer pending.');
      }

      const updated = await tx.riderOffer.updateMany({
        where: {
          id: offerId,
          status: 'PENDING',
          expiresAt: {
            gt: now,
          },
        },
        data: { status: 'DECLINED' },
      });

      if (updated.count !== 1) {
        throw new HttpError(409, 'Rider offer changed concurrently.');
      }

      return {
        offerId,
        orderId: offer.orderId,
        status: 'DECLINED',
      };
    }, {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    });

    await enqueueDispatch(result.orderId);
    return result;
  } catch (error) {
    if (isTransactionConflict(error)) {
      throw new HttpError(409, 'Offer changed concurrently. Please retry.');
    }

    throw error;
  }
}

async function expireOffer(offerId, now = new Date()) {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const offer = await tx.riderOffer.findUnique({
        where: { id: offerId },
      });

      if (!offer) {
        return null;
      }

      if (offer.status !== 'PENDING' || offer.expiresAt > now) {
        return null;
      }

      await lockRider(tx, offer.riderId);

      const updated = await tx.riderOffer.updateMany({
        where: {
          id: offerId,
          status: 'PENDING',
          expiresAt: {
            lte: now,
          },
        },
        data: { status: 'EXPIRED' },
      });

      return updated.count === 1 ? offer.orderId : null;
    }, {
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    });

    if (result) {
      await enqueueDispatch(result);
    }

    return Boolean(result);
  } catch (error) {
    if (isTransactionConflict(error)) {
      throw new HttpError(409, 'Offer changed concurrently. Please retry.');
    }

    throw error;
  }
}

async function getRiderOffers(riderId, user) {
  await verifyRiderOwnership(riderId, user);

  const offers = await prisma.riderOffer.findMany({
    where: {
      riderId,
      status: 'PENDING',
    },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      orderId: true,
      amount: true,
      status: true,
      expiresAt: true,
      createdAt: true,
    },
  });

  return offers.map((offer) => ({
    ...offer,
    amount: offer.amount.toJSON(),
  }));
}

module.exports = {
  OFFER_TTL_MS,
  dispatchOrder,
  acceptOffer,
  rejectOffer,
  expireOffer,
  getRiderOffers,
};

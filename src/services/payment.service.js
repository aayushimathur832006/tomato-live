const { Prisma } = require('@prisma/client');

const { prisma } = require('../config/database');
const HttpError = require('../utils/http-error');

const PROVIDER = 'payment_webhook';
const MAX_TRANSACTION_RETRIES = 2;
const RETRY_DELAY_MS = 100;

function isRetryableTransactionError(error) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError
    && (
      error.code === 'P2028'
      || error.code === 'P2034'
      || (
        error.code === 'P2010'
        && /40001|serialization failure|could not serialize/i.test(
          error.message
        )
      )
    )
  );
}

function transactionConflictError(error) {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError
    && error.code === 'P2028'
  ) {
    return new HttpError(
      503,
      'Payment transaction is temporarily unavailable.'
    );
  }

  return new HttpError(
    409,
    'Payment transaction conflicted. Please retry.'
  );
}

async function waitForRetry(attempt) {
  await new Promise((resolve) => {
    setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1));
  });
}

async function processWebhook(payload) {
  for (let attempt = 0; attempt <= MAX_TRANSACTION_RETRIES; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
      await tx.webhookEvent.create({
        data: {
          provider: PROVIDER,
          eventId: payload.eventId,
          payload,
        },
      });

      const order = await tx.order.findUnique({
        where: { id: payload.orderId },
        select: {
          id: true,
          total: true,
        },
      });

      if (!order) {
        throw new HttpError(404, 'Order not found.');
      }

      const webhookAmount = new Prisma.Decimal(payload.amount);
      const orderTotal = new Prisma.Decimal(order.total);

      if (!webhookAmount.equals(orderTotal)) {
        throw new HttpError(
          400,
          'Payment amount does not match the order total.'
        );
      }

      await tx.payment.upsert({
        where: { orderId: order.id },
        create: {
          orderId: order.id,
          provider: PROVIDER,
          providerReference: payload.eventId,
          amount: webhookAmount,
          status: 'SUCCEEDED',
        },
        update: {
          provider: PROVIDER,
          providerReference: payload.eventId,
          amount: webhookAmount,
          status: 'SUCCEEDED',
        },
      });

      await tx.webhookEvent.update({
        where: {
          provider_eventId: {
            provider: PROVIDER,
            eventId: payload.eventId,
          },
        },
        data: {
          processedAt: new Date(),
        },
      });

      return {
        duplicate: false,
        eventId: payload.eventId,
        orderId: order.id,
        status: 'SUCCEEDED',
      };
      }, {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 10000,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002'
      ) {
        const existing = await prisma.webhookEvent.findUnique({
          where: {
            provider_eventId: {
              provider: PROVIDER,
              eventId: payload.eventId,
            },
          },
        });

        if (existing) {
          return {
            duplicate: true,
            eventId: payload.eventId,
            status: 'SUCCEEDED',
          };
        }
      }

      if (
        isRetryableTransactionError(error)
        && attempt < MAX_TRANSACTION_RETRIES
      ) {
        await waitForRetry(attempt);
        continue;
      }

      if (isRetryableTransactionError(error)) {
        throw transactionConflictError(error);
      }

      throw error;
    }
  }

  throw transactionConflictError(
    new Prisma.PrismaClientKnownRequestError(
      'Payment transaction retry limit reached.',
      {
        code: 'P2034',
        clientVersion: '6.19.3',
      }
    )
  );
}

module.exports = {
  processWebhook,
};

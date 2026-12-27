const { prisma } = require('../config/database');
const {
  enqueueDispatch,
  enqueueOfferExpiry,
} = require('../config/queue');

async function recoverPendingWork() {
  try {
    const now = new Date();
    const [readyOrders, pendingOffers] = await Promise.all([
      prisma.order.findMany({
        where: {
          status: 'READY',
          riderId: null,
          riderOffers: {
            none: {
              status: 'PENDING',
            },
          },
        },
        select: {
          id: true,
        },
      }),
      prisma.riderOffer.findMany({
        where: {
          status: 'PENDING',
        },
        select: {
          id: true,
          expiresAt: true,
        },
      }),
    ]);

    const results = await Promise.allSettled([
      ...readyOrders.map((order) => enqueueDispatch(order.id)),
      ...pendingOffers.map((offer) =>
        enqueueOfferExpiry(
          offer.id,
          Math.max(0, offer.expiresAt.getTime() - now.getTime())
        )
      ),
    ]);
    const failures = results
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason);

    for (const error of failures) {
      console.error('Failed to recover queued dispatch work.', {
        code: error.code || 'UNKNOWN',
      });
    }

    return {
      dispatchRecovered: readyOrders.length,
      expiryRecovered: pendingOffers.length,
      failures: failures.length,
    };
  } catch (error) {
    console.error('Failed to scan pending dispatch work.', {
      code: error.code || 'UNKNOWN',
    });

    return {
      dispatchRecovered: 0,
      expiryRecovered: 0,
      failures: 1,
    };
  }
}

module.exports = {
  recoverPendingWork,
};

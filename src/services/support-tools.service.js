const { prisma } = require('../config/database');
const {
  getRiderLocation,
  getRiderOnlineStatus,
} = require('./rider-location.service');
const { calculateEta } = require('./tracking.service');

async function findOwnedOrder(orderId, customerId, select) {
  return prisma.order.findFirst({
    where: {
      id: orderId,
      customerId,
    },
    select,
  });
}

async function getOrderSnapshot(orderId, customerId) {
  const order = await findOwnedOrder(orderId, customerId, {
    id: true,
    status: true,
    createdAt: true,
    updatedAt: true,
    restaurant: {
      select: {
        name: true,
      },
    },
    rider: {
      select: {
        id: true,
        vehicleType: true,
        isAvailable: true,
      },
    },
  });

  if (!order) {
    return null;
  }

  return {
    orderId: order.id,
    status: order.status,
    restaurantName: order.restaurant.name,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    assignedRider: order.rider
      ? {
          riderId: order.rider.id,
          vehicleType: order.rider.vehicleType,
          isAvailable: order.rider.isAvailable,
        }
      : null,
  };
}

async function getAssignedRiderLocation(orderId, customerId) {
  const order = await findOwnedOrder(orderId, customerId, {
    riderId: true,
  });

  if (!order || !order.riderId) {
    return {
      available: false,
      reason: 'No rider is assigned.',
      location: null,
    };
  }

  try {
    const [location, onlineStatus] = await Promise.all([
      getRiderLocation(order.riderId),
      getRiderOnlineStatus(order.riderId),
    ]);

    if (!location || !onlineStatus.online) {
      return {
        available: false,
        reason: 'Rider location is missing or stale.',
        location: null,
      };
    }

    return {
      available: true,
      reason: null,
      location: {
        latitude: location.latitude,
        longitude: location.longitude,
        lastSeenAt: location.lastSeenAt,
      },
    };
  } catch (error) {
    if (error && error.statusCode === 503) {
      return {
        available: false,
        reason: 'Location service is temporarily unavailable.',
        location: null,
      };
    }

    throw error;
  }
}

async function calculateOrderEta(orderId, customerId) {
  const order = await findOwnedOrder(orderId, customerId, {
    deliveryLatitude: true,
    deliveryLongitude: true,
    riderId: true,
  });

  if (
    !order
    || !order.riderId
    || order.deliveryLatitude === null
    || order.deliveryLongitude === null
  ) {
    return null;
  }

  try {
    const riderLocation = await getRiderLocation(order.riderId);

    if (!riderLocation) {
      return null;
    }

    const eta = calculateEta(order, riderLocation);

    return eta
      ? {
          ...eta,
          estimate: true,
        }
      : null;
  } catch (error) {
    if (error && error.statusCode === 503) {
      return null;
    }

    throw error;
  }
}

async function getPaymentState(orderId, customerId) {
  const order = await findOwnedOrder(orderId, customerId, {
    payment: {
      select: {
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    },
  });

  if (!order || !order.payment) {
    return null;
  }

  return {
    status: order.payment.status,
    createdAt: order.payment.createdAt.toISOString(),
    updatedAt: order.payment.updatedAt.toISOString(),
  };
}

async function classifyOrderDelay(orderId, customerId) {
  const order = await findOwnedOrder(orderId, customerId, {
    status: true,
    riderId: true,
    payment: {
      select: {
        status: true,
      },
    },
    rider: {
      select: {
        isAvailable: true,
      },
    },
    riderOffers: {
      select: {
        status: true,
        expiresAt: true,
      },
      orderBy: {
        createdAt: 'asc',
      },
    },
  });

  if (!order) {
    return null;
  }

  const confirmedFacts = [`Current order status is ${order.status}.`];
  const supportedIndicators = [];
  const possibleExplanations = [];

  if (order.payment) {
    confirmedFacts.push(`Payment status is ${order.payment.status}.`);
  } else {
    confirmedFacts.push('No payment record is available.');
  }

  if (order.rider) {
    confirmedFacts.push(
      `An assigned rider is ${order.rider.isAvailable ? 'available' : 'unavailable'}`
    );
  } else {
    confirmedFacts.push('No rider is assigned.');
  }

  const offerStatuses = order.riderOffers.map((offer) => offer.status);
  const pendingOffers = offerStatuses.filter(
    (status) => status === 'PENDING'
  ).length;

  if (pendingOffers > 0) {
    confirmedFacts.push(
      `${pendingOffers} pending rider offer(s) are available.`
    );
  }

  if (order.status === 'PLACED' && order.payment?.status === 'PENDING') {
    supportedIndicators.push('payment_pending');
    possibleExplanations.push(
      'Payment is pending, which may explain why the order has not progressed.'
    );
  }

  if (order.status === 'READY' && !order.riderId) {
    supportedIndicators.push('awaiting_rider_assignment');
    possibleExplanations.push(
      'The order is ready but no rider is assigned; rider assignment may be pending.'
    );
  }

  if (order.rider && order.rider.isAvailable === false) {
    supportedIndicators.push('assigned_rider_unavailable');
    possibleExplanations.push(
      'The assigned rider is currently unavailable.'
    );
  }

  if (pendingOffers > 0) {
    supportedIndicators.push('pending_rider_offers');
  }

  return {
    confirmedFacts,
    supportedIndicators,
    possibleExplanations,
  };
}

async function getOrderTimeline(orderId, customerId) {
  const order = await findOwnedOrder(orderId, customerId, {
    createdAt: true,
    updatedAt: true,
  });

  if (!order) {
    return null;
  }

  return {
    createdAt: order.createdAt.toISOString(),
    lastRecordUpdatedAt: order.updatedAt.toISOString(),
    statusHistoryAvailable: false,
    note:
      'Order.updatedAt is only the last record update time, not a confirmed status-transition timestamp. Historical status transitions are unavailable because no status-history table currently exists.',
  };
}

module.exports = {
  getOrderSnapshot,
  getAssignedRiderLocation,
  calculateOrderEta,
  getPaymentState,
  classifyOrderDelay,
  getOrderTimeline,
};

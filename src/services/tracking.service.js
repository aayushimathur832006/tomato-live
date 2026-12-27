const HttpError = require('../utils/http-error');
const {
  getRiderLocation,
} = require('./rider-location.service');
const {
  subscribeToOrderTracking,
} = require('./tracking-events.service');

const EARTH_RADIUS_KM = 6371;
const RIDER_AVERAGE_SPEED_KMH = 30;

function radians(degrees) {
  return degrees * Math.PI / 180;
}

function distanceKm(from, to) {
  const latitudeDifference = radians(to.latitude - from.latitude);
  const longitudeDifference = radians(to.longitude - from.longitude);
  const first =
    Math.sin(latitudeDifference / 2) ** 2
    + Math.cos(radians(from.latitude))
      * Math.cos(radians(to.latitude))
      * Math.sin(longitudeDifference / 2) ** 2;

  return EARTH_RADIUS_KM
    * 2
    * Math.atan2(Math.sqrt(first), Math.sqrt(1 - first));
}

function calculateEta(order, riderLocation) {
  if (
    order.deliveryLatitude === null
    || order.deliveryLongitude === null
    || !riderLocation
  ) {
    return null;
  }

  const minutes = Math.max(
    1,
    Math.ceil(
      distanceKm(
        {
          latitude: riderLocation.latitude,
          longitude: riderLocation.longitude,
        },
        {
          latitude: order.deliveryLatitude,
          longitude: order.deliveryLongitude,
        }
      ) / RIDER_AVERAGE_SPEED_KMH * 60
    )
  );

  return {
    minutes,
    estimatedArrivalAt: new Date(
      Date.now() + minutes * 60 * 1000
    ).toISOString(),
  };
}

function buildSnapshot(order, riderLocation) {
  return {
    orderId: order.id,
    status: order.status,
    riderId: order.riderId,
    riderLocation,
    eta: calculateEta(order, riderLocation),
    updatedAt: order.updatedAt,
  };
}

function sendSseEvent(response, eventName, payload) {
  response.write(`event: ${eventName}\n`);
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function openOrderTrackingStream(order, request, response) {
  response.status(200);
  response.setHeader('Content-Type', 'text/event-stream');
  response.setHeader('Cache-Control', 'no-cache');
  response.setHeader('Connection', 'keep-alive');
  response.flushHeaders();

  let currentRiderId = order.riderId;
  let cleanupSubscription;
  let stopped = false;
  let heartbeat;

  const cleanup = async () => {
    if (stopped) {
      return;
    }

    stopped = true;
    clearInterval(heartbeat);

    if (cleanupSubscription) {
      await cleanupSubscription();
    }
  };

  const handleSubscriptionError = (error) => {
    if (stopped) {
      return;
    }

    sendSseEvent(response, 'error', {
      message: 'Live tracking is temporarily unavailable.',
    });

    if (typeof response.end === 'function') {
      response.end();
    }

    void cleanup();
  };

  const handleEvent = (event) => {
    if (stopped) {
      return;
    }

    if (event.type === 'status' || event.type === 'assignment') {
      currentRiderId = event.riderId || currentRiderId;
      sendSseEvent(response, event.type, event);
      return;
    }

    if (event.type === 'location') {
      const eta = calculateEta(order, event);
      sendSseEvent(response, 'location', event);
      sendSseEvent(response, 'eta', {
        orderId: order.id,
        eta,
      });
    }
  };

  request.on('close', cleanup);
  response.on('close', cleanup);

  try {
    cleanupSubscription = await subscribeToOrderTracking(
      order.id,
      currentRiderId,
      handleEvent,
      handleSubscriptionError
    );

    if (stopped) {
      await cleanupSubscription();
      cleanupSubscription = null;
    }

    let riderLocation = null;

    if (currentRiderId) {
      try {
        riderLocation = await getRiderLocation(currentRiderId);
      } catch (error) {
        if (!(error instanceof HttpError) || error.statusCode !== 503) {
          throw error;
        }
      }
    }

    sendSseEvent(
      response,
      'snapshot',
      buildSnapshot(order, riderLocation)
    );
  } catch (error) {
    console.error('Failed to open order tracking stream.', {
      name: error.name,
      code: error.code || 'UNKNOWN',
    });

    if (!stopped) {
      sendSseEvent(response, 'error', {
        message: 'Live tracking is temporarily unavailable.',
      });
    }

    await cleanup();

    if (typeof response.end === 'function') {
      response.end();
    }
  }

  if (!stopped) {
    heartbeat = setInterval(() => {
      if (!stopped) {
        response.write(': heartbeat\n\n');
      }
    }, 25000);
  }

  return cleanup;
}

module.exports = {
  calculateEta,
  buildSnapshot,
  openOrderTrackingStream,
};

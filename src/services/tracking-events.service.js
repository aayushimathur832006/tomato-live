const {
  getRedisClient,
  ensureRedisConnected,
} = require('../config/redis');
const { getEnvironment } = require('../config/environment');

function channel(name) {
  return `${getEnvironment().redisKeyPrefix}tracking:${name}`;
}

function orderChannel(orderId) {
  return channel(`order:${orderId}`);
}

function riderChannel(riderId) {
  return channel(`rider:${riderId}`);
}

async function publishOrderEvent(orderId, event) {
  try {
    const redis = await ensureRedisConnected();
    await redis.publish(
      orderChannel(orderId),
      JSON.stringify({
        ...event,
        orderId,
        publishedAt: new Date().toISOString(),
      })
    );

    return true;
  } catch (error) {
    console.error('Failed to publish order tracking event.', error);
    return false;
  }
}

async function publishRiderLocation(riderId, location) {
  try {
    const redis = await ensureRedisConnected();
    await redis.publish(
      riderChannel(riderId),
      JSON.stringify({
        type: 'location',
        riderId,
        ...location,
        publishedAt: new Date().toISOString(),
      })
    );

    return true;
  } catch (error) {
    console.error('Failed to publish rider location event.', error);
    return false;
  }
}

let subscriberFactory;

function setSubscriberFactory(factory) {
  subscriberFactory = factory;
}

function createSubscriber() {
  if (subscriberFactory) {
    return subscriberFactory();
  }

  return getRedisClient().duplicate();
}

async function subscribeToOrderTracking(
  orderId,
  initialRiderId,
  onEvent,
  onError = () => {}
) {
  const subscriber = createSubscriber();
  let riderId = initialRiderId;
  let stopped = false;
  let failureReported = false;

  const cleanup = async () => {
    if (stopped) {
      return;
    }

    stopped = true;
    subscriber.removeListener('message', messageHandler);
    subscriber.removeListener('error', errorHandler);
    subscriber.removeListener('close', closeHandler);
    subscriber.removeListener('end', endHandler);

    try {
      await subscriber.unsubscribe();
    } catch (error) {
      console.error('Failed to unsubscribe tracking subscriber.', {
        code: error.code || 'UNKNOWN',
      });
    }

    if (typeof subscriber.quit === 'function') {
      try {
        await subscriber.quit();
      } catch (error) {
        console.error('Failed to close tracking subscriber.', {
          code: error.code || 'UNKNOWN',
        });
      }
    }
  };

  const reportFailure = (error) => {
    if (failureReported || stopped) {
      return;
    }

    failureReported = true;

    try {
      onError(error);
    } catch (handlerError) {
      console.error('Failed to handle tracking subscriber error.', {
        code: handlerError.code || 'UNKNOWN',
      });
    } finally {
      void cleanup();
    }
  };

  const errorHandler = (error) => {
    reportFailure(error);
  };

  const closeHandler = () => {
    reportFailure(
      new Error('Redis tracking subscriber disconnected.')
    );
  };

  const endHandler = () => {
    reportFailure(
      new Error('Redis tracking subscriber ended.')
    );
  };

  const messageHandler = (subscribedChannel, message) => {
    if (stopped) {
      return;
    }

    try {
      const event = JSON.parse(message);

      if (
        event.riderId
        && event.riderId !== riderId
        && subscribedChannel === orderChannel(orderId)
      ) {
        const previousRiderId = riderId;
        riderId = event.riderId;

        if (previousRiderId) {
          Promise.resolve(
            subscriber.unsubscribe(riderChannel(previousRiderId))
          ).catch(reportFailure);
        }

        Promise.resolve(
          subscriber.subscribe(riderChannel(riderId))
        ).catch(reportFailure);
      }

      onEvent(event);
    } catch (error) {
      console.error('Failed to process tracking event.', error);
    }
  };

  subscriber.on('error', errorHandler);
  subscriber.on('close', closeHandler);
  subscriber.on('end', endHandler);
  subscriber.on('message', messageHandler);

  try {
    if (
      subscriber.status !== 'ready'
      && typeof subscriber.connect === 'function'
    ) {
      await subscriber.connect();
    }

    await subscriber.subscribe(orderChannel(orderId));

    if (riderId) {
      await subscriber.subscribe(riderChannel(riderId));
    }
  } catch (error) {
    await cleanup();
    throw error;
  }

  return cleanup;
}

module.exports = {
  publishOrderEvent,
  publishRiderLocation,
  subscribeToOrderTracking,
  setSubscriberFactory,
};

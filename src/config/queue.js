const { Queue } = require('bullmq');
const IORedis = require('ioredis');
const crypto = require('crypto');

const { getEnvironment } = require('./environment');

const QUEUE_NAME = 'tomato-live-rider-dispatch';
let dispatchQueue;
let dispatchQueueConnection;

function createQueueConnection() {
  const environment = getEnvironment();

  return new IORedis(environment.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
}

function getDispatchQueue() {
  if (!dispatchQueue) {
    dispatchQueueConnection = createQueueConnection();
    dispatchQueue = new Queue(QUEUE_NAME, {
      connection: dispatchQueueConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    });
  }

  return dispatchQueue;
}

async function enqueueDispatch(orderId) {
  const queue = getDispatchQueue();

  await queue.add(
    'dispatch-order',
    { orderId },
    {
      jobId: `dispatch-${orderId}-${crypto.randomUUID()}`,
    }
  );
}

async function enqueueOfferExpiry(offerId, delayMs) {
  const queue = getDispatchQueue();

  await queue.add(
    'expire-offer',
    { offerId },
    {
      jobId: `offer-expiry-${offerId}`,
      delay: Math.max(0, delayMs),
    }
  );
}

async function closeDispatchQueue() {
  if (!dispatchQueue) {
    return;
  }

  await dispatchQueue.close();
  dispatchQueue = null;

  if (dispatchQueueConnection) {
    await dispatchQueueConnection.quit();
    dispatchQueueConnection = null;
  }
}

module.exports = {
  QUEUE_NAME,
  createQueueConnection,
  getDispatchQueue,
  enqueueDispatch,
  enqueueOfferExpiry,
  closeDispatchQueue,
};

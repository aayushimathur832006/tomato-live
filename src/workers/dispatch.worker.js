const { Worker } = require('bullmq');

const {
  QUEUE_NAME,
  createQueueConnection,
} = require('../config/queue');
const {
  dispatchOrder,
  expireOffer,
} = require('../services/dispatch.service');
const { disconnectDatabase } = require('../config/database');
const { disconnectRedis } = require('../config/redis');
const {
  recoverPendingWork,
} = require('../services/queue-recovery.service');

const workerConnection = createQueueConnection();
let recoveryInterval;

const worker = new Worker(
  QUEUE_NAME,
  async (job) => {
    if (job.name === 'dispatch-order') {
      return dispatchOrder(job.data.orderId);
    }

    if (job.name === 'expire-offer') {
      return expireOffer(job.data.offerId);
    }

    throw new Error(`Unknown dispatch job: ${job.name}`);
  },
  {
    connection: workerConnection,
    concurrency: 5,
  }
);

worker.on('error', (error) => {
  console.error('Dispatch worker error.', {
    code: error.code || 'UNKNOWN',
  });
});

worker.on('ready', () => {
  console.log('Dispatch worker ready.');

  if (!recoveryInterval) {
    void recoverPendingWork();
    recoveryInterval = setInterval(() => {
      void recoverPendingWork();
    }, 5000);
  }
});

worker.on('completed', (job) => {
  console.log('Dispatch worker completed.', {
    name: job.name,
    id: job.id,
    result: job.returnvalue ? 'offer-created' : 'no-offer',
  });
});

worker.on('failed', (job, error) => {
  console.error('Dispatch worker job failed.', {
    name: job ? job.name : 'unknown',
    id: job ? job.id : 'unknown',
    code: error.code || 'UNKNOWN',
  });
});

async function shutdown(signal) {
  console.log(`${signal} received. Closing dispatch worker.`);

  let failed = false;

  if (recoveryInterval) {
    clearInterval(recoveryInterval);
    recoveryInterval = null;
  }

  try {
    await worker.close();
  } catch (error) {
    failed = true;
    console.error('Failed to close dispatch worker.', error);
  }

  try {
    await workerConnection.quit();
  } catch (error) {
    failed = true;
    console.error(
      'Failed to close dispatch worker Redis connection.',
      error
    );
  }

  try {
    await disconnectDatabase();
  } catch (error) {
    failed = true;
    console.error('Failed to disconnect the database.', error);
  }

  try {
    await disconnectRedis();
  } catch (error) {
    failed = true;
    console.error('Failed to disconnect Redis.', error);
  }

  if (failed) {
    process.exitCode = 1;
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

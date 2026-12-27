const Redis = require('ioredis');

const { getEnvironment } = require('./environment');

let redisClient;

function createRedisClient() {
  const environment = getEnvironment();

  const client = new Redis(environment.redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: environment.redisConnectTimeout,
    retryStrategy(times) {
      if (times > environment.redisMaxRetries) {
        return null;
      }

      return Math.min(times * 100, 2000);
    },
  });

  client.on('error', (error) => {
    console.error('Redis client error.', {
      code: error.code || 'UNKNOWN',
    });
  });

  return client;
}

function getRedisClient() {
  if (!redisClient) {
    redisClient = createRedisClient();
  }

  return redisClient;
}

function setRedisClient(client) {
  redisClient = client;
}

async function ensureRedisConnected() {
  const client = getRedisClient();

  if (client.status === 'ready') {
    return client;
  }

  if (typeof client.connect !== 'function') {
    return client;
  }

  try {
    await client.connect();
  } catch (error) {
    console.error('Redis connection failed.', {
      code: error.code || 'UNKNOWN',
    });
    const connectionError = new Error('Redis connection failed.');
    connectionError.statusCode = 503;
    throw connectionError;
  }

  return client;
}

async function pingRedis() {
  try {
    const client = await ensureRedisConnected();
    const response = await client.ping();

    if (response !== 'PONG') {
      throw new Error(
        'Redis health check returned an unexpected response.'
      );
    }

    return true;
  } catch (error) {
    if (error.statusCode === 503) {
      throw error;
    }

    console.error('Redis health check failed.', {
      code: error.code || 'UNKNOWN',
    });
    const healthError = new Error('Redis health check failed.');
    healthError.statusCode = 503;
    throw healthError;
  }
}

async function disconnectRedis() {
  if (!redisClient) {
    return;
  }

  if (typeof redisClient.quit === 'function') {
    await redisClient.quit();
  }

  redisClient = null;
}

module.exports = {
  createRedisClient,
  getRedisClient,
  setRedisClient,
  ensureRedisConnected,
  pingRedis,
  disconnectRedis,
};

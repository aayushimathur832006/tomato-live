const { pingRedis } = require('../config/redis');

function getHealth(request, response) {
  response.status(200).json({
    status: 'ok',
    service: process.env.APP_NAME || 'tomato-live',
    timestamp: new Date().toISOString(),
  });
}

async function getRedisHealth(request, response, next) {
  try {
    await pingRedis();

    return response.status(200).json({
      status: 'ok',
      redis: 'connected',
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getHealth,
  getRedisHealth,
};

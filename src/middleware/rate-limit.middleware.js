const crypto = require('crypto');

const { getEnvironment } = require('../config/environment');
const { ensureRedisConnected } = require('../config/redis');
const HttpError = require('../utils/http-error');

const RATE_LIMIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
local ttl = redis.call('PTTL', KEYS[1])
local limit = tonumber(ARGV[1])
if count > limit then
  return {0, 0, ttl, count}
end
return {1, limit - count, ttl, count}
`;

function hashKey(value) {
  return crypto
    .createHash('sha256')
    .update(String(value))
    .digest('hex');
}

function ipKey(request) {
  return `ip:${hashKey(request.ip || 'unknown')}`;
}

function userKey(request) {
  if (!request.user || !request.user.id) {
    return ipKey(request);
  }

  return `user:${hashKey(request.user.id)}`;
}

function setRateLimitHeaders(response, limit, remaining, resetAt) {
  response.setHeader('X-RateLimit-Limit', String(limit));
  response.setHeader('X-RateLimit-Remaining', String(remaining));
  response.setHeader(
    'X-RateLimit-Reset',
    String(Math.ceil(resetAt / 1000))
  );
}

function createRateLimiter(options) {
  const environment = getEnvironment();

  if (!environment.rateLimitEnabled) {
    return function passThrough(request, response, next) {
      return next();
    };
  }

  const limit = options.limit;
  const windowMs = options.windowMs;
  const policy = options.policy;
  const keyGenerator = options.keyGenerator || ipKey;

  if (
    !Number.isInteger(limit)
    || limit < 1
    || !Number.isInteger(windowMs)
    || windowMs < 1000
  ) {
    throw new Error('Rate limit configuration is invalid.');
  }

  return async function rateLimit(request, response, next) {
    try {
      const redis = await ensureRedisConnected();
      const key = `${environment.redisKeyPrefix}rate-limit:${policy}:${keyGenerator(request)}`;
      const now = Date.now();
      const result = await redis.eval(
        RATE_LIMIT_SCRIPT,
        1,
        key,
        String(limit),
        String(windowMs),
        String(now)
      );
      const allowed = Number(result[0]) === 1;
      const remaining = Math.max(0, Number(result[1]));
      const ttlMs = Math.max(0, Number(result[2]));
      const resetAt = now + ttlMs;

      setRateLimitHeaders(
        response,
        limit,
        remaining,
        resetAt
      );

      if (!allowed) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil(ttlMs / 1000)
        );

        response.setHeader(
          'Retry-After',
          String(retryAfterSeconds)
        );

        return next(
          new HttpError(
            429,
            'Too many requests. Please retry later.'
          )
        );
      }

      return next();
    } catch (error) {
      console.error('Redis rate limiter failure.', {
        code: error.code || 'UNKNOWN',
      });

      return next(
        new HttpError(
          503,
          'Rate limiter is temporarily unavailable.'
        )
      );
    }
  };
}

module.exports = {
  createRateLimiter,
  ipKey,
  userKey,
};

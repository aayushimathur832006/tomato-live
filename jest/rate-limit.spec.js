const express = require('express');
const request = require('supertest');

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';
const originalRateLimitEnabled = process.env.RATE_LIMIT_ENABLED;
process.env.RATE_LIMIT_ENABLED = 'true';

const app = require('../src/app');
const { setRedisClient } = require('../src/config/redis');
const errorMiddleware = require('../src/middleware/error.middleware');
const {
  createRateLimiter,
  ipKey,
  userKey,
} = require('../src/middleware/rate-limit.middleware');

class FakeRedis {
  constructor() {
    this.status = 'ready';
    this.windows = new Map();
    this.evalCalls = 0;
    this.failure = null;
  }

  eval(script, keyCount, key, limit, windowMs, now) {
    this.evalCalls += 1;

    if (this.failure) {
      return Promise.reject(this.failure);
    }

    const existing = this.windows.get(key);
    const currentTime = Number(now);
    const max = Number(limit);
    const window = Number(windowMs);
    let count = 1;
    let resetAt = currentTime + window;

    if (existing && existing.resetAt > currentTime) {
      count = existing.count + 1;
      resetAt = existing.resetAt;
    }

    this.windows.set(key, {
      count,
      resetAt,
    });

    if (count > max) {
      return Promise.resolve([
        0,
        0,
        resetAt - currentTime,
        count,
      ]);
    }

    return Promise.resolve([
      1,
      max - count,
      resetAt - currentTime,
      count,
    ]);
  }
}

function createResponse() {
  const headers = {};

  return {
    headers,
    setHeader(name, value) {
      headers[name] = value;
    },
  };
}

async function invoke(middleware, requestObject) {
  let error;
  const response = createResponse();

  await middleware(
    requestObject,
    response,
    (nextError) => {
      error = nextError;
    }
  );

  return {
    error,
    response,
  };
}

afterEach(() => {
  setRedisClient(null);
});

afterAll(() => {
  if (originalRateLimitEnabled === undefined) {
    delete process.env.RATE_LIMIT_ENABLED;
  } else {
    process.env.RATE_LIMIT_ENABLED = originalRateLimitEnabled;
  }
});

test('allows requests within limit and sets rate-limit headers', async () => {
  const fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);

  const limiter = createRateLimiter({
    policy: 'test-within',
    limit: 2,
    windowMs: 60000,
    keyGenerator: ipKey,
  });
  const requestObject = { ip: '127.0.0.1' };
  const first = await invoke(limiter, requestObject);
  const second = await invoke(limiter, requestObject);

  expect(first.error).toBeUndefined();
  expect(second.error).toBeUndefined();
  expect(second.response.headers['X-RateLimit-Limit']).toBe('2');
  expect(second.response.headers['X-RateLimit-Remaining']).toBe('0');
  expect(second.response.headers['X-RateLimit-Reset']).toBeDefined();
});

test('returns consistent HTTP 429 response and Retry-After', async () => {
  const fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);

  const limiter = createRateLimiter({
    policy: 'test-429',
    limit: 1,
    windowMs: 60000,
    keyGenerator: ipKey,
  });
  const testApp = express();

  testApp.get('/limited', limiter, (requestObject, response) => {
    response.status(200).json({ ok: true });
  });
  testApp.use(errorMiddleware);

  const first = await request(testApp).get('/limited');
  const second = await request(testApp).get('/limited');

  expect(first.status).toBe(200);
  expect(second.status).toBe(429);
  expect(second.body).toEqual({
    error: {
      message: 'Too many requests. Please retry later.',
    },
  });
  expect(second.headers['x-ratelimit-limit']).toBe('1');
  expect(second.headers['x-ratelimit-remaining']).toBe('0');
  expect(second.headers['x-ratelimit-reset']).toBeDefined();
  expect(Number(second.headers['retry-after'])).toBeGreaterThan(0);
});

test('uses independent authenticated user keys', async () => {
  const fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);

  const limiter = createRateLimiter({
    policy: 'test-users',
    limit: 1,
    windowMs: 60000,
    keyGenerator: userKey,
  });
  const firstUser = {
    ip: '127.0.0.1',
    user: { id: 'customer-one' },
  };
  const secondUser = {
    ip: '127.0.0.1',
    user: { id: 'customer-two' },
  };

  expect((await invoke(limiter, firstUser)).error).toBeUndefined();
  expect((await invoke(limiter, firstUser)).error.statusCode).toBe(429);
  expect((await invoke(limiter, secondUser)).error).toBeUndefined();
});

test('uses IP keys for unauthenticated requests', async () => {
  const fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);

  const limiter = createRateLimiter({
    policy: 'test-ip',
    limit: 1,
    windowMs: 60000,
    keyGenerator: ipKey,
  });
  const first = await invoke(limiter, { ip: '192.0.2.10' });
  const second = await invoke(limiter, { ip: '192.0.2.10' });
  const other = await invoke(limiter, { ip: '192.0.2.11' });

  expect(first.error).toBeUndefined();
  expect(second.error.statusCode).toBe(429);
  expect(other.error).toBeUndefined();
});

test('shares limits across middleware instances using Redis', async () => {
  const fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);

  const firstLimiter = createRateLimiter({
    policy: 'test-shared',
    limit: 1,
    windowMs: 60000,
    keyGenerator: ipKey,
  });
  const secondLimiter = createRateLimiter({
    policy: 'test-shared',
    limit: 1,
    windowMs: 60000,
    keyGenerator: ipKey,
  });
  const requestObject = { ip: '198.51.100.2' };

  expect(
    (await invoke(firstLimiter, requestObject)).error
  ).toBeUndefined();
  expect(
    (await invoke(secondLimiter, requestObject)).error.statusCode
  ).toBe(429);
});

test('fails closed with HTTP 503 when Redis is unavailable', async () => {
  const fakeRedis = new FakeRedis();
  fakeRedis.failure = new Error('Redis unavailable');
  setRedisClient(fakeRedis);

  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {});

  try {
    const limiter = createRateLimiter({
      policy: 'test-failure',
      limit: 1,
      windowMs: 60000,
      keyGenerator: ipKey,
    });
    const result = await invoke(limiter, { ip: '203.0.113.1' });

    expect(result.error.statusCode).toBe(503);
    expect(result.error.message).toBe(
      'Rate limiter is temporarily unavailable.'
    );
  } finally {
    consoleError.mockRestore();
  }
});

test('does not rate-limit health or Swagger documentation', async () => {
  const fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);

  const health = await request(app).get('/api/health');
  const docs = await request(app).get('/docs');

  expect(health.status).toBe(200);
  expect(docs.status).toBe(200);
  expect(fakeRedis.evalCalls).toBe(0);
});

test('preserves general API behavior within configured limits', async () => {
  const fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);

  const response = await request(app)
    .get('/api/not-a-real-route');

  expect(response.status).toBe(404);
  expect(response.body.error.message).toContain('Route not found');
  expect(fakeRedis.evalCalls).toBeGreaterThan(0);
});

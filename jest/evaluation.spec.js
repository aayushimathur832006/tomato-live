const request = require('supertest');

jest.setTimeout(30000);

jest.mock('../src/config/queue', () => ({
  enqueueDispatch: jest.fn(),
  enqueueOfferExpiry: jest.fn(),
}));

jest.mock('../src/services/tracking-events.service', () => ({
  publishOrderEvent: jest.fn(),
  publishRiderLocation: jest.fn(),
}));

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';

const app = require('../src/app');
const { prisma, disconnectDatabase } = require('../src/config/database');
const { setRedisClient } = require('../src/config/redis');
const {
  verifyAccessToken,
} = require('../src/utils/jwt');

const createdRiderIds = [];
const createdRestaurantIds = [];
const createdUserIds = [];

class FakeRedis {
  constructor() {
    this.status = 'ready';
    this.geo = new Map();
    this.hashes = new Map();
  }

  multi() {
    const commands = [];
    const redis = this;
    const chain = {};

    chain.geoadd = (...args) => {
      commands.push(['geoadd', ...args]);
      return chain;
    };

    chain.hset = (...args) => {
      commands.push(['hset', ...args]);
      return chain;
    };

    chain.exec = async () => {
      for (const command of commands) {
        if (command[0] === 'geoadd') {
          await redis.geoadd(...command.slice(1));
        } else {
          await redis.hset(...command.slice(1));
        }
      }

      return [];
    };

    return chain;
  }

  geoadd(key, longitude, latitude, riderId) {
    if (!this.geo.has(key)) {
      this.geo.set(key, new Map());
    }

    this.geo.get(key).set(riderId, {
      latitude,
      longitude,
    });

    return Promise.resolve(1);
  }

  hset(key, field, value) {
    if (!this.hashes.has(key)) {
      this.hashes.set(key, new Map());
    }

    this.hashes.get(key).set(field, value);
    return Promise.resolve(1);
  }

  publish() {
    return Promise.resolve(1);
  }

  ping() {
    return Promise.resolve('PONG');
  }
}

function evalRequestBody() {
  return {
    riders: 2,
    restaurants: 1,
    customers: 2,
    near: {
      lat: 23.2599,
      lng: 77.4126,
    },
    rider_capacity: 2,
  };
}

afterAll(async () => {
  setRedisClient(null);

  await prisma.rider.deleteMany({
    where: {
      id: {
        in: createdRiderIds,
      },
    },
  });
  await prisma.restaurant.deleteMany({
    where: {
      id: {
        in: createdRestaurantIds,
      },
    },
  });
  await prisma.user.deleteMany({
    where: {
      id: {
        in: createdUserIds,
      },
    },
  });

  await disconnectDatabase();
});

test('evaluation actors endpoint is disabled by default', async () => {
  delete process.env.ENABLE_EVAL_ACTORS;

  const response = await request(app)
    .post('/api/eval/actors')
    .send(evalRequestBody());

  expect(response.status).toBe(404);
});

test('evaluation actors endpoint validates actor counts and coordinates', async () => {
  process.env.ENABLE_EVAL_ACTORS = 'true';

  const response = await request(app)
    .post('/api/eval/actors')
    .send({
      ...evalRequestBody(),
      riders: 0,
      near: {
        lat: 91,
        lng: 77,
      },
    });

  expect(response.status).toBe(400);
});

test('creates evaluation actors with exact response structure', async () => {
  process.env.ENABLE_EVAL_ACTORS = 'true';
  const fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);

  const response = await request(app)
    .post('/api/eval/actors')
    .send(evalRequestBody());

  expect(response.status).toBe(201);
  expect(Object.keys(response.body).sort()).toEqual([
    'customers',
    'restaurants',
    'riders',
  ]);
  expect(response.body.riders).toHaveLength(2);
  expect(response.body.restaurants).toHaveLength(1);
  expect(response.body.customers).toHaveLength(2);

  response.body.riders.forEach((rider) => {
    expect(Object.keys(rider).sort()).toEqual([
      'capacity',
      'id',
      'token',
    ]);
    expect(rider.capacity).toBe(2);
    createdRiderIds.push(rider.id);
  });
  response.body.restaurants.forEach((restaurant) => {
    expect(Object.keys(restaurant).sort()).toEqual(['id', 'token']);
    createdRestaurantIds.push(restaurant.id);
  });
  response.body.customers.forEach((customer) => {
    expect(Object.keys(customer).sort()).toEqual(['id', 'token']);
  });

  const riderRecords = await prisma.rider.findMany({
    where: {
      id: {
        in: createdRiderIds,
      },
    },
    select: {
      id: true,
      userId: true,
      isAvailable: true,
      deliveryCapacity: true,
    },
  });

  expect(riderRecords).toHaveLength(2);
  riderRecords.forEach((rider) => {
    expect(rider.isAvailable).toBe(true);
    expect(rider.deliveryCapacity).toBe(2);
    createdUserIds.push(rider.userId);
  });

  const restaurantRecords = await prisma.restaurant.findMany({
    where: {
      id: {
        in: createdRestaurantIds,
      },
    },
    select: {
      id: true,
      ownerId: true,
    },
  });

  restaurantRecords.forEach((restaurant) => {
    createdUserIds.push(restaurant.ownerId);
  });

  response.body.customers.forEach((customer) => {
    createdUserIds.push(customer.id);
  });

  for (const rider of response.body.riders) {
    const record = riderRecords.find((item) => item.id === rider.id);
    const payload = verifyAccessToken(rider.token);
    expect(payload.sub).toBe(record.userId);
    expect(payload.role).toBe('RIDER');
  }

  for (const restaurant of response.body.restaurants) {
    const record = restaurantRecords.find(
      (item) => item.id === restaurant.id
    );
    const payload = verifyAccessToken(restaurant.token);
    expect(payload.sub).toBe(record.ownerId);
    expect(payload.role).toBe('RESTAURANT_OWNER');
  }

  for (const customer of response.body.customers) {
    const payload = verifyAccessToken(customer.token);
    expect(payload.sub).toBe(customer.id);
    expect(payload.role).toBe('CUSTOMER');
  }

  const locationMap = Array.from(fakeRedis.geo.values())[0];
  expect(locationMap.size).toBe(2);

  for (const rider of response.body.riders) {
    expect(locationMap.get(rider.id)).toEqual({
      latitude: 23.2599,
      longitude: 77.4126,
    });
  }

  const serialized = JSON.stringify(response.body);
  expect(serialized).not.toContain('passwordHash');
  expect(serialized).not.toContain('password');
});

test('Swagger UI is available at /docs', async () => {
  const response = await request(app).get('/docs');
  const bundle = await request(app)
    .get('/docs/swagger-ui-bundle.js');

  expect(response.status).toBe(200);
  expect(response.headers['content-type']).toContain('text/html');
  expect(response.text).toContain('swagger-ui-bundle.js');
  expect(bundle.status).toBe(200);
  expect(bundle.headers['content-type']).toContain('javascript');
});

test('Redis health endpoint reports a connected Redis client', async () => {
  setRedisClient(new FakeRedis());

  const response = await request(app)
    .get('/api/health/redis');

  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    status: 'ok',
    redis: 'connected',
  });
});

test('Redis health endpoint reports connection failures safely', async () => {
  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {});

  setRedisClient({
    status: 'ready',
    ping: () => Promise.reject(new Error('Redis unavailable')),
  });

  try {
    const response = await request(app)
      .get('/api/health/redis');

    expect(response.status).toBe(503);
    expect(response.body.error.message).toBe(
      'Redis health check failed.'
    );
  } finally {
    consoleError.mockRestore();
  }
});

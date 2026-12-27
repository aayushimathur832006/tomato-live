const request = require('supertest');

jest.setTimeout(30000);

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';

const app = require('../src/app');
const { prisma, disconnectDatabase } = require('../src/config/database');
const { signAccessToken } = require('../src/utils/jwt');
const {
  findNearbyOnlineRiders,
  getRiderOnlineStatus,
  setRedisClient,
} = require('../src/services/rider-location.service');

const testSuffix = `${Date.now()}-${process.pid}`;
const testUserIds = [];
let riderOneUser;
let riderTwoUser;
let adminUser;
let customerUser;
let ownerUser;
let riderOne;
let riderTwo;
let restaurant;
let riderOneToken;
let riderTwoToken;
let adminToken;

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

  hget(key, field) {
    const hash = this.hashes.get(key);
    return Promise.resolve(hash ? hash.get(field) || null : null);
  }

  publish() {
    return Promise.resolve(1);
  }

  hmget(key, ...fields) {
    const hash = this.hashes.get(key);
    return Promise.resolve(
      fields.map((field) => (hash ? hash.get(field) || null : null))
    );
  }

  georadius(key, longitude, latitude, radius, unit) {
    const locations = this.geo.get(key) || new Map();
    const radiusKm = unit === 'm' ? radius / 1000 : radius;
    const results = [];

    for (const [riderId, location] of locations.entries()) {
      const distance = haversineKm(
        latitude,
        longitude,
        location.latitude,
        location.longitude
      );

      if (distance <= radiusKm) {
        results.push([riderId, String(distance)]);
      }
    }

    return Promise.resolve(results);
  }

  async flushall() {
    this.geo.clear();
    this.hashes.clear();
  }
}

function haversineKm(latitude1, longitude1, latitude2, longitude2) {
  const earthRadiusKm = 6371;
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDifference = radians(latitude2 - latitude1);
  const longitudeDifference = radians(longitude2 - longitude1);
  const first = Math.sin(latitudeDifference / 2) ** 2
    + Math.cos(radians(latitude1))
      * Math.cos(radians(latitude2))
      * Math.sin(longitudeDifference / 2) ** 2;

  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(first), Math.sqrt(1 - first));
}

async function createTestUser(role, label) {
  const user = await prisma.user.create({
    data: {
      email: `${label}-${testSuffix}@example.com`,
      fullName: `Test ${label}`,
      role,
    },
  });

  testUserIds.push(user.id);
  return user;
}

async function createTestRider(user, vehicleType) {
  return prisma.rider.create({
    data: {
      userId: user.id,
      vehicleType,
      isAvailable: true,
    },
  });
}

let fakeRedis;

beforeAll(async () => {
  riderOneUser = await createTestUser('RIDER', 'location-rider-one');
  riderTwoUser = await createTestUser('RIDER', 'location-rider-two');
  adminUser = await createTestUser('ADMIN', 'location-admin');
  customerUser = await createTestUser('CUSTOMER', 'location-customer');
  ownerUser = await createTestUser(
    'RESTAURANT_OWNER',
    'location-owner'
  );

  riderOne = await createTestRider(riderOneUser, 'Bicycle');
  riderTwo = await createTestRider(riderTwoUser, 'Scooter');

  restaurant = await prisma.restaurant.create({
    data: {
      ownerId: ownerUser.id,
      name: 'Location Test Restaurant',
      address: '123 Location Test Street',
    },
  });

  riderOneToken = signAccessToken(riderOneUser);
  riderTwoToken = signAccessToken(riderTwoUser);
  adminToken = signAccessToken(adminUser);

  fakeRedis = new FakeRedis();
  setRedisClient(fakeRedis);
});

afterAll(async () => {
  await prisma.order.deleteMany({
    where: {
      customerId: customerUser.id,
    },
  });

  await prisma.rider.deleteMany({
    where: {
      userId: {
        in: testUserIds,
      },
    },
  });

  await prisma.restaurant.deleteMany({
    where: {
      ownerId: ownerUser.id,
    },
  });

  await prisma.user.deleteMany({
    where: {
      id: {
        in: testUserIds,
      },
    },
  });

  setRedisClient(null);
  await disconnectDatabase();
});

test('rejects location updates without authentication', async () => {
  const response = await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .send({ latitude: 12.3, longitude: 77.6 });

  expect(response.status).toBe(401);
});

test.each([
  { latitude: 91, longitude: 77.6 },
  { latitude: 12.3, longitude: 181 },
  { latitude: '12.3', longitude: 77.6 },
])('rejects invalid coordinates', async (coordinates) => {
  const response = await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .set('Authorization', `Bearer ${riderOneToken}`)
    .send(coordinates);

  expect(response.status).toBe(400);
});

test('allows a rider to update only their own location', async () => {
  const forbidden = await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .set('Authorization', `Bearer ${riderTwoToken}`)
    .send({ latitude: 12.3, longitude: 77.6 });

  const ownLocation = await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .set('Authorization', `Bearer ${riderOneToken}`)
    .send({ latitude: 12.3, longitude: 77.6 });

  expect(forbidden.status).toBe(403);
  expect(ownLocation.status).toBe(200);
  expect(ownLocation.body.location.riderId).toBe(riderOne.id);
});

test('allows an admin to update a rider location', async () => {
  const response = await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ latitude: 12.31, longitude: 77.61 });

  expect(response.status).toBe(200);
});

test('finds nearby online riders and excludes stale riders', async () => {
  await fakeRedis.flushall();

  await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .set('Authorization', `Bearer ${riderOneToken}`)
    .send({ latitude: 12.3, longitude: 77.6 });

  await request(app)
    .post(`/api/riders/${riderTwo.id}/location`)
    .set('Authorization', `Bearer ${riderTwoToken}`)
    .send({ latitude: 12.31, longitude: 77.61 });

  const nearby = await findNearbyOnlineRiders({
    latitude: 12.3,
    longitude: 77.6,
    radius: 5,
    unit: 'km',
  });

  expect(nearby.map((rider) => rider.id).sort()).toEqual(
    [riderOne.id, riderTwo.id].sort()
  );

  const staleTimestamp = String(Date.now() - 61000);
  await fakeRedis.hset(
    'tomato-live:rider:last-seen',
    riderOne.id,
    staleTimestamp
  );

  const status = await getRiderOnlineStatus(riderOne.id);

  expect(status.online).toBe(false);
  expect(status.lastSeenAt).toBe(new Date(Number(staleTimestamp)).toISOString());
});

test('excludes unavailable riders from nearby results', async () => {
  await fakeRedis.flushall();
  await prisma.rider.update({
    where: { id: riderOne.id },
    data: { isAvailable: false },
  });

  await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .set('Authorization', `Bearer ${riderOneToken}`)
    .send({ latitude: 12.3, longitude: 77.6 });

  await request(app)
    .post(`/api/riders/${riderTwo.id}/location`)
    .set('Authorization', `Bearer ${riderTwoToken}`)
    .send({ latitude: 12.31, longitude: 77.61 });

  const nearby = await findNearbyOnlineRiders({
    latitude: 12.3,
    longitude: 77.6,
    radius: 5,
    unit: 'km',
  });

  expect(nearby.map((rider) => rider.id)).not.toContain(riderOne.id);
  expect(nearby.map((rider) => rider.id)).toContain(riderTwo.id);

  await prisma.rider.update({
    where: { id: riderOne.id },
    data: { isAvailable: true },
  });
});

test('excludes riders without remaining capacity', async () => {
  await fakeRedis.flushall();

  await prisma.rider.update({
    where: { id: riderOne.id },
    data: {
      isAvailable: true,
      deliveryCapacity: 1,
    },
  });

  await prisma.order.create({
    data: {
      customerId: customerUser.id,
      restaurantId: restaurant.id,
      status: 'READY',
      deliveryAddress: 'Capacity test delivery address',
      deliveryLatitude: 12.3,
      deliveryLongitude: 77.6,
      deliveryFee: 5,
      subtotal: 100,
      total: 105,
      riderId: riderOne.id,
    },
  });

  await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .set('Authorization', `Bearer ${riderOneToken}`)
    .send({ latitude: 12.3, longitude: 77.6 });

  await request(app)
    .post(`/api/riders/${riderTwo.id}/location`)
    .set('Authorization', `Bearer ${riderTwoToken}`)
    .send({ latitude: 12.31, longitude: 77.61 });

  const nearby = await findNearbyOnlineRiders({
    latitude: 12.3,
    longitude: 77.6,
    radius: 5,
    unit: 'km',
  });

  expect(nearby.map((rider) => rider.id)).not.toContain(riderOne.id);
  expect(nearby.map((rider) => rider.id)).toContain(riderTwo.id);

  await prisma.order.deleteMany({
    where: {
      customerId: customerUser.id,
    },
  });
  await prisma.rider.update({
    where: { id: riderOne.id },
    data: {
      deliveryCapacity: 1,
      isAvailable: true,
    },
  });
});

test('returns a service unavailable error when Redis fails', async () => {
  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {});

  setRedisClient({
    status: 'ready',
    multi() {
      return {
        geoadd() {
          return this;
        },
        hset() {
          return this;
        },
        exec() {
          return Promise.reject(new Error('Redis unavailable'));
        },
      };
    },
  });

  const response = await request(app)
    .post(`/api/riders/${riderOne.id}/location`)
    .set('Authorization', `Bearer ${riderOneToken}`)
    .send({ latitude: 12.3, longitude: 77.6 });

  expect(response.status).toBe(503);

  consoleError.mockRestore();
  setRedisClient(fakeRedis);
});

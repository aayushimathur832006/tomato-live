const EventEmitter = require('node:events');
const request = require('supertest');

jest.setTimeout(30000);

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';

const app = require('../src/app');
const { prisma, disconnectDatabase } = require('../src/config/database');
const { setRedisClient } = require('../src/config/redis');
const { signAccessToken } = require('../src/utils/jwt');
const orderController = require('../src/controllers/order.controller');
const orderService = require('../src/services/order.service');
const trackingService = require('../src/services/tracking.service');
const {
  setSubscriberFactory,
} = require('../src/services/tracking-events.service');

const testSuffix = `${Date.now()}-${process.pid}`;
const testUserIds = [];
let customer;
let secondCustomer;
let owner;
let riderUser;
let restaurant;
let rider;
let customerToken;
let order;
let fakeRedis;
let fakeSubscriber;

class FakeSubscriber extends EventEmitter {
  constructor() {
    super();
    this.channels = new Set();
    this.unsubscribeCalls = 0;
    this.quitCalls = 0;
    this.status = 'ready';
    this.connectError = null;
    this.subscribeError = null;
    this.subscribeErrorChannel = null;
  }

  connect() {
    if (this.connectError) {
      return Promise.reject(this.connectError);
    }

    this.status = 'ready';
    return Promise.resolve();
  }

  subscribe(channel) {
    if (
      this.subscribeError
      && (
        !this.subscribeErrorChannel
        || channel === this.subscribeErrorChannel
      )
    ) {
      return Promise.reject(this.subscribeError);
    }

    this.channels.add(channel);
    return Promise.resolve();
  }

  unsubscribe(channel) {
    this.unsubscribeCalls += 1;

    if (channel) {
      this.channels.delete(channel);
    } else {
      this.channels.clear();
    }

    return Promise.resolve();
  }

  quit() {
    this.quitCalls += 1;
    return Promise.resolve();
  }

  emitMessage(channel, event) {
    this.emit('message', channel, JSON.stringify(event));
  }
}

function createFakeRedis() {
  return {
    status: 'ready',
    locationAvailable: true,
    async geopos(key, riderId) {
      if (riderId === rider.id && this.locationAvailable) {
        return [[77.6, 12.3]];
      }

      return [null];
    },
    async hget(key, riderId) {
      if (riderId === rider.id && this.locationAvailable) {
        return String(Date.now());
      }

      return null;
    },
    async publish() {
      return 1;
    },
  };
}

function createFakeResponse() {
  const response = new EventEmitter();
  response.writes = [];
  response.headers = {};
  response.status = jest.fn(() => response);
  response.setHeader = jest.fn((name, value) => {
    response.headers[name] = value;
  });
  response.flushHeaders = jest.fn();
  response.write = jest.fn((value) => {
    response.writes.push(value);
  });
  response.end = jest.fn();

  return response;
}

function createFakeRequest() {
  return new EventEmitter();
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

beforeAll(async () => {
  customer = await createTestUser('CUSTOMER', 'tracking-customer');
  secondCustomer = await createTestUser(
    'CUSTOMER',
    'tracking-second-customer'
  );
  owner = await createTestUser('RESTAURANT_OWNER', 'tracking-owner');
  riderUser = await createTestUser('RIDER', 'tracking-rider');

  restaurant = await prisma.restaurant.create({
    data: {
      ownerId: owner.id,
      name: 'Tracking Test Restaurant',
      address: '123 Tracking Street',
    },
  });

  rider = await prisma.rider.create({
    data: {
      userId: riderUser.id,
      vehicleType: 'Bicycle',
      isAvailable: true,
    },
  });

  order = await prisma.order.create({
    data: {
      customerId: customer.id,
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'READY',
      deliveryAddress: '456 Tracking Delivery Street',
      deliveryLatitude: 12.31,
      deliveryLongitude: 77.61,
      deliveryFee: 5,
      subtotal: 100,
      total: 105,
    },
  });

  customerToken = signAccessToken(customer);
  fakeRedis = createFakeRedis();
  setRedisClient(fakeRedis);

  fakeSubscriber = new FakeSubscriber();
  setSubscriberFactory(() => fakeSubscriber);
});

beforeEach(() => {
  fakeSubscriber.removeAllListeners();
  fakeSubscriber.channels.clear();
  fakeSubscriber.unsubscribeCalls = 0;
  fakeSubscriber.quitCalls = 0;
  fakeSubscriber.status = 'ready';
  fakeSubscriber.connectError = null;
  fakeSubscriber.subscribeError = null;
});

afterAll(async () => {
  await prisma.order.deleteMany({
    where: {
      customerId: {
        in: testUserIds,
      },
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
      ownerId: owner.id,
    },
  });

  await prisma.user.deleteMany({
    where: {
      id: {
        in: testUserIds,
      },
    },
  });

  setSubscriberFactory(null);
  setRedisClient(null);
  await disconnectDatabase();
});

test('requires authentication for the tracking endpoint', async () => {
  const response = await request(app)
    .get(`/api/orders/${order.id}/track`);

  expect(response.status).toBe(401);
});

test('rejects a customer who does not own the order', async () => {
  let nextError;
  const response = createFakeResponse();

  await orderController.track(
    {
      params: { id: order.id },
      user: {
        id: secondCustomer.id,
        role: 'CUSTOMER',
      },
    },
    response,
    (error) => {
      nextError = error;
    }
  );

  expect(nextError.statusCode).toBe(403);
});

test('sends an initial order snapshot', async () => {
  const currentOrder = await orderService.getOrder(order.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
  const response = createFakeResponse();

  const cleanup = await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  const output = response.writes.join('');

  expect(output).toContain('event: snapshot');
  expect(output).toContain(`"status":"READY"`);
  expect(output).toContain(`"riderId":"${rider.id}"`);
  expect(output).toContain('"riderLocation"');
  expect(output).toContain('"eta"');

  await cleanup();
});

test('sends status and location updates through subscriptions', async () => {
  const currentOrder = await orderService.getOrder(order.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
  const response = createFakeResponse();

  const cleanup = await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  fakeSubscriber.emitMessage(
    `tomato-live:tracking:order:${order.id}`,
    {
      type: 'status',
      status: 'PICKED_UP',
      riderId: rider.id,
    }
  );

  fakeSubscriber.emitMessage(
    `tomato-live:tracking:rider:${rider.id}`,
    {
      type: 'location',
      riderId: rider.id,
      latitude: 12.32,
      longitude: 77.62,
      lastSeenAt: new Date().toISOString(),
    }
  );

  const output = response.writes.join('');

  expect(output).toContain('event: status');
  expect(output).toContain('"status":"PICKED_UP"');
  expect(output).toContain('event: location');
  expect(output).toContain('event: eta');

  await cleanup();
});

test('cleans up subscriptions on client disconnect', async () => {
  fakeSubscriber.unsubscribeCalls = 0;
  fakeSubscriber.quitCalls = 0;

  const currentOrder = await orderService.getOrder(order.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
  const response = createFakeResponse();

  await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  requestObject.emit('close');
  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  expect(fakeSubscriber.unsubscribeCalls).toBeGreaterThan(0);
  expect(fakeSubscriber.quitCalls).toBe(1);
});

test('handles subscriber connection errors and closes the stream', async () => {
  fakeSubscriber.status = 'connecting';
  fakeSubscriber.connectError = new Error('Redis connection failed.');

  const currentOrder = await orderService.getOrder(order.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
  const response = createFakeResponse();

  await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  const output = response.writes.join('');
  expect(output).toContain('event: error');
  expect(response.end).toHaveBeenCalledTimes(1);
  expect(fakeSubscriber.quitCalls).toBe(1);
});

test('handles subscription failures and closes the stream', async () => {
  fakeSubscriber.subscribeError = new Error('Subscription failed.');

  const currentOrder = await orderService.getOrder(order.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
  const response = createFakeResponse();

  await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  const output = response.writes.join('');
  expect(output).toContain('event: error');
  expect(response.end).toHaveBeenCalledTimes(1);
  expect(fakeSubscriber.unsubscribeCalls).toBeGreaterThan(0);
  expect(fakeSubscriber.quitCalls).toBe(1);
});

test('handles unexpected subscriber disconnection without unhandled errors', async () => {
  const currentOrder = await orderService.getOrder(order.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
  const response = createFakeResponse();

  const cleanup = await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  expect(() => {
    fakeSubscriber.emit('error', new Error('Unexpected Redis error.'));
  }).not.toThrow();

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  const output = response.writes.join('');
  expect(output).toContain('event: error');
  expect(response.end).toHaveBeenCalledTimes(1);
  expect(fakeSubscriber.listenerCount('message')).toBe(0);
  expect(fakeSubscriber.listenerCount('error')).toBe(0);
  expect(fakeSubscriber.listenerCount('close')).toBe(0);
  expect(fakeSubscriber.listenerCount('end')).toBe(0);
  expect(fakeSubscriber.quitCalls).toBe(1);

  await cleanup();
});

test('handles unexpected close events and removes listeners', async () => {
  const currentOrder = await orderService.getOrder(order.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
  const response = createFakeResponse();

  const cleanup = await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  fakeSubscriber.emit('close');

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  expect(response.writes.join('')).toContain('event: error');
  expect(fakeSubscriber.listenerCount('message')).toBe(0);
  expect(fakeSubscriber.listenerCount('error')).toBe(0);
  expect(fakeSubscriber.listenerCount('close')).toBe(0);
  expect(fakeSubscriber.listenerCount('end')).toBe(0);

  await cleanup();
});

test('handles rider subscription failures after assignment', async () => {
  const currentOrder = await orderService.getOrder(order.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
  const response = createFakeResponse();

  const cleanup = await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  fakeSubscriber.subscribeError = new Error(
    'Rider channel subscription failed.'
  );
  fakeSubscriber.subscribeErrorChannel =
    'tomato-live:tracking:rider:other-rider';

  fakeSubscriber.emitMessage(
    `tomato-live:tracking:order:${order.id}`,
    {
      type: 'assignment',
      status: 'READY',
      riderId: 'other-rider',
    }
  );

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  expect(response.writes.join('')).toContain('event: error');
  expect(response.end).toHaveBeenCalledTimes(1);
  expect(fakeSubscriber.listenerCount('error')).toBe(0);
  expect(fakeSubscriber.quitCalls).toBe(1);

  await cleanup();
});

test('returns null rider location and ETA when location is missing', async () => {
  fakeRedis.locationAvailable = false;

  const orderWithoutLocation = await prisma.order.create({
    data: {
      customerId: customer.id,
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'READY',
      deliveryAddress: '789 Missing Location Street',
      deliveryLatitude: 12.31,
      deliveryLongitude: 77.61,
      deliveryFee: 5,
      subtotal: 100,
      total: 105,
    },
  });

  const currentOrder = await orderService.getOrder(orderWithoutLocation.id, {
    id: customer.id,
    role: 'CUSTOMER',
  });
  const requestObject = createFakeRequest();
   const response = createFakeResponse();

  const cleanup = await trackingService.openOrderTrackingStream(
    currentOrder,
    requestObject,
    response
  );

  const output = response.writes.join('');

  expect(output).toContain('"riderLocation":null');
  expect(output).toContain('"eta":null');

  await cleanup();
  fakeRedis.locationAvailable = true;
});

test('returns null rider details when no rider is assigned', () => {
  const snapshot = trackingService.buildSnapshot(
    {
      id: order.id,
      status: 'READY',
      riderId: null,
      deliveryLatitude: 12.31,
      deliveryLongitude: 77.61,
      updatedAt: new Date(),
    },
    null
  );

  expect(snapshot.riderId).toBeNull();
  expect(snapshot.riderLocation).toBeNull();
  expect(snapshot.eta).toBeNull();
});

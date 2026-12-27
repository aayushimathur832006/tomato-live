const request = require('supertest');

jest.setTimeout(30000);

const mockEnqueueDispatch = jest.fn();
const mockEnqueueOfferExpiry = jest.fn();

jest.mock('../src/config/queue', () => ({
  enqueueDispatch: (...args) => mockEnqueueDispatch(...args),
  enqueueOfferExpiry: (...args) => mockEnqueueOfferExpiry(...args),
}));

jest.mock('../src/services/tracking-events.service', () => ({
  publishOrderEvent: jest.fn(),
}));

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';

const app = require('../src/app');
const { prisma, disconnectDatabase } = require('../src/config/database');
const { signAccessToken } = require('../src/utils/jwt');
const orderService = require('../src/services/order.service');
const dispatchService = require('../src/services/dispatch.service');
const {
  recoverPendingWork,
} = require('../src/services/queue-recovery.service');

const testSuffix = `${Date.now()}-${process.pid}`;
const testUserIds = [];
let customer;
let owner;
let riderUser;
let restaurant;
let rider;
let ownerToken;

async function createTestUser(role, label) {
  const user = await prisma.user.create({
    data: {
      email: `${label}-${testSuffix}@example.com`,
      fullName: `Recovery ${label}`,
      role,
    },
  });

  testUserIds.push(user.id);
  return user;
}

async function createOrder(status, overrides = {}) {
  return prisma.order.create({
    data: {
      customerId: customer.id,
      restaurantId: restaurant.id,
      status,
      deliveryAddress: `Recovery delivery ${testSuffix}`,
      deliveryLatitude: 12.3,
      deliveryLongitude: 77.6,
      deliveryFee: 5,
      subtotal: 100,
      total: 105,
      ...overrides,
    },
  });
}

beforeAll(async () => {
  customer = await createTestUser('CUSTOMER', 'customer');
  owner = await createTestUser('RESTAURANT_OWNER', 'owner');
  riderUser = await createTestUser('RIDER', 'rider');

  restaurant = await prisma.restaurant.create({
    data: {
      ownerId: owner.id,
      name: 'Recovery Test Restaurant',
      address: '123 Recovery Street',
    },
  });

  rider = await prisma.rider.create({
    data: {
      userId: riderUser.id,
      vehicleType: 'Bicycle',
      isAvailable: true,
      deliveryCapacity: 2,
    },
  });

  ownerToken = signAccessToken(owner);
});

beforeEach(async () => {
  mockEnqueueDispatch.mockReset();
  mockEnqueueOfferExpiry.mockReset();
  mockEnqueueDispatch.mockResolvedValue(true);
  mockEnqueueOfferExpiry.mockResolvedValue(true);

  await prisma.order.deleteMany({
    where: {
      customerId: customer.id,
    },
  });
});

afterAll(async () => {
  await prisma.order.deleteMany({
    where: {
      customerId: customer.id,
    },
  });
  await prisma.rider.deleteMany({
    where: {
      userId: riderUser.id,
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

  await disconnectDatabase();
});

test('recovers READY orders and pending offer expiry jobs', async () => {
  const readyOrder = await createOrder('READY');
  const offerOrder = await createOrder('READY');
  const offer = await prisma.riderOffer.create({
    data: {
      orderId: offerOrder.id,
      riderId: rider.id,
      amount: 5,
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 30000),
    },
  });

  const result = await recoverPendingWork();

  expect(result.dispatchRecovered).toBe(1);
  expect(result.expiryRecovered).toBe(1);
  expect(result.failures).toBe(0);
  expect(mockEnqueueDispatch).toHaveBeenCalledWith(readyOrder.id);
  expect(mockEnqueueOfferExpiry).toHaveBeenCalledWith(
    offer.id,
    expect.any(Number)
  );
});

test('recovers work after an enqueue failure', async () => {
  const order = await createOrder('ACCEPTED');

  await prisma.payment.create({
    data: {
      orderId: order.id,
      provider: 'payment_webhook',
      providerReference: `recovery-${testSuffix}`,
      amount: 105,
      status: 'SUCCEEDED',
    },
  });

  mockEnqueueDispatch.mockRejectedValueOnce(
    new Error('Redis queue unavailable.')
  );

  await expect(
    orderService.transitionOrderStatus(
      order.id,
      'READY',
      {
        id: owner.id,
        role: 'RESTAURANT_OWNER',
      }
    )
  ).rejects.toThrow('Redis queue unavailable.');

  const committed = await prisma.order.findUnique({
    where: { id: order.id },
    select: { status: true },
  });

  expect(committed.status).toBe('READY');

  mockEnqueueDispatch.mockResolvedValue(true);
  const result = await recoverPendingWork();

  expect(result.dispatchRecovered).toBe(1);
  expect(result.failures).toBe(0);
  expect(mockEnqueueDispatch).toHaveBeenCalledWith(order.id);
});

test('recovery does not enqueue dispatch for an order with a pending offer', async () => {
  const order = await createOrder('READY');

  await prisma.riderOffer.create({
    data: {
      orderId: order.id,
      riderId: rider.id,
      amount: 5,
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 30000),
    },
  });

  await recoverPendingWork();

  expect(mockEnqueueDispatch).not.toHaveBeenCalledWith(order.id);
  expect(mockEnqueueOfferExpiry).toHaveBeenCalledTimes(1);
});

test('recovery remains safe when queue enqueue fails', async () => {
  await createOrder('READY');
  mockEnqueueDispatch.mockRejectedValue(
    new Error('Redis queue unavailable.')
  );

  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {});

  try {
    const result = await recoverPendingWork();

    expect(result.dispatchRecovered).toBe(1);
    expect(result.failures).toBe(1);
  } finally {
    consoleError.mockRestore();
  }
});

test('duplicate recovery dispatch creates only one offer', async () => {
  const order = await createOrder('READY');

  await recoverPendingWork();
  await recoverPendingWork();

  const findNearby = async () => [{
    id: rider.id,
    distance: 1,
  }];

  await dispatchService.dispatchOrder(order.id, {
    findNearbyOnlineRiders: findNearby,
  });
  await dispatchService.dispatchOrder(order.id, {
    findNearbyOnlineRiders: findNearby,
  });

  const offers = await prisma.riderOffer.findMany({
    where: {
      orderId: order.id,
      status: 'PENDING',
    },
  });

  expect(offers).toHaveLength(1);
  expect(offers[0].riderId).toBe(rider.id);
});

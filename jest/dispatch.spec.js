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
  publishRiderLocation: jest.fn(),
}));

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';

const app = require('../src/app');
const { prisma, disconnectDatabase } = require('../src/config/database');
const { signAccessToken } = require('../src/utils/jwt');
const dispatchService = require('../src/services/dispatch.service');

const testSuffix = `${Date.now()}-${process.pid}`;
const testUserIds = [];
let customer;
let riderOneUser;
let riderTwoUser;
let restaurantOwner;
let restaurant;
let riderOne;
let riderTwo;
let riderOneToken;
let riderTwoToken;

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

async function createTestRider(user, capacity) {
  return prisma.rider.create({
    data: {
      userId: user.id,
      vehicleType: 'Bicycle',
      isAvailable: true,
      deliveryCapacity: capacity,
    },
  });
}

async function createReadyOrder(label, overrides = {}) {
  return prisma.order.create({
    data: {
      customerId: customer.id,
      restaurantId: restaurant.id,
      status: 'READY',
      deliveryAddress: `Test address ${label}`,
      deliveryLatitude: 12.3,
      deliveryLongitude: 77.6,
      deliveryFee: 5,
      subtotal: 100,
      total: 105,
    },
  });
}

async function createOffer(orderId, riderId, expiresAt) {
  return prisma.riderOffer.create({
    data: {
      orderId,
      riderId,
      amount: 5,
      status: 'PENDING',
      expiresAt,
    },
  });
}

function nearbyRiders(...riders) {
  return async () => riders.map((rider) => ({
    id: rider.id,
    distance: 1,
  }));
}

beforeAll(async () => {
  customer = await createTestUser('CUSTOMER', 'dispatch-customer');
  riderOneUser = await createTestUser('RIDER', 'dispatch-rider-one');
  riderTwoUser = await createTestUser('RIDER', 'dispatch-rider-two');
  restaurantOwner = await createTestUser(
    'RESTAURANT_OWNER',
    'dispatch-owner'
  );

  riderOne = await createTestRider(riderOneUser, 2);
  riderTwo = await createTestRider(riderTwoUser, 2);
  riderOneToken = signAccessToken(riderOneUser);
  riderTwoToken = signAccessToken(riderTwoUser);

  restaurant = await prisma.restaurant.create({
    data: {
      ownerId: restaurantOwner.id,
      name: 'Dispatch Test Restaurant',
      address: '123 Dispatch Street',
    },
  });
});

beforeEach(async () => {
  await prisma.order.deleteMany({
    where: {
      customerId: customer.id,
    },
  });

  await prisma.rider.update({
    where: { id: riderOne.id },
    data: {
      deliveryCapacity: 2,
      isAvailable: true,
    },
  });
  await prisma.rider.update({
    where: { id: riderTwo.id },
    data: {
      deliveryCapacity: 2,
      isAvailable: true,
    },
  });

  mockEnqueueDispatch.mockClear();
  mockEnqueueOfferExpiry.mockClear();
});

afterAll(async () => {
  await prisma.order.deleteMany({
    where: {
      customerId: customer.id,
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
      ownerId: restaurantOwner.id,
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

test('selects the nearest eligible rider', async () => {
  const order = await createReadyOrder('nearest');
  const offer = await dispatchService.dispatchOrder(order.id, {
    findNearbyOnlineRiders: nearbyRiders(riderOne, riderTwo),
  });

  expect(offer.riderId).toBe(riderOne.id);
  expect(mockEnqueueOfferExpiry).toHaveBeenCalledTimes(1);
});

test('skips riders who have reached delivery capacity', async () => {
  await prisma.rider.update({
    where: { id: riderOne.id },
    data: { deliveryCapacity: 1 },
  });

  const activeOrder = await createReadyOrder('active');
  await prisma.order.update({
    where: { id: activeOrder.id },
    data: { riderId: riderOne.id },
  });

  const targetOrder = await createReadyOrder('capacity');
  const offer = await dispatchService.dispatchOrder(targetOrder.id, {
    findNearbyOnlineRiders: nearbyRiders(riderOne, riderTwo),
  });

  expect(offer.riderId).toBe(riderTwo.id);
});

test('skips unavailable riders and offers the next available rider', async () => {
  await prisma.rider.update({
    where: { id: riderOne.id },
    data: { isAvailable: false },
  });

  const order = await createReadyOrder('unavailable');
  const offer = await dispatchService.dispatchOrder(order.id, {
    findNearbyOnlineRiders: nearbyRiders(riderOne, riderTwo),
  });

  expect(offer.riderId).toBe(riderTwo.id);
});

test('rechecks availability after nearby lookup', async () => {
  const order = await createReadyOrder('availability-race');
  const findNearby = async () => {
    await prisma.rider.update({
      where: { id: riderOne.id },
      data: { isAvailable: false },
    });

    return nearbyRiders(riderOne, riderTwo)();
  };

  const offer = await dispatchService.dispatchOrder(order.id, {
    findNearbyOnlineRiders: findNearby,
  });

  expect(offer.riderId).toBe(riderTwo.id);

  const unavailableOffers = await prisma.riderOffer.findMany({
    where: {
      orderId: order.id,
      riderId: riderOne.id,
    },
  });

  expect(unavailableOffers).toHaveLength(0);
});

test('concurrent dispatch requests cannot offer an unavailable rider', async () => {
  await prisma.rider.update({
    where: { id: riderOne.id },
    data: { isAvailable: false },
  });

  const order = await createReadyOrder('concurrent-unavailable');
  const findNearby = nearbyRiders(riderOne, riderTwo);
  const offers = await Promise.all([
    dispatchService.dispatchOrder(order.id, {
      findNearbyOnlineRiders: findNearby,
    }),
    dispatchService.dispatchOrder(order.id, {
      findNearbyOnlineRiders: findNearby,
    }),
  ]);

  const createdOffers = offers.filter(Boolean);
  expect(createdOffers.length).toBeGreaterThanOrEqual(1);
  expect(
    createdOffers.every((offer) => offer.riderId === riderTwo.id)
  ).toBe(true);

  const unavailableOffers = await prisma.riderOffer.findMany({
    where: {
      orderId: order.id,
      riderId: riderOne.id,
    },
  });

  expect(unavailableOffers).toHaveLength(0);
});

test('allows only one simultaneous offer acceptance', async () => {
  const order = await createReadyOrder('simultaneous');
  const offer = await createOffer(
    order.id,
    riderOne.id,
    new Date(Date.now() + 30000)
  );
  const user = { id: riderOneUser.id, role: 'RIDER' };

  const responses = await Promise.allSettled([
    dispatchService.acceptOffer(riderOne.id, offer.id, user),
    dispatchService.acceptOffer(riderOne.id, offer.id, user),
  ]);

  expect(responses.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(responses.filter((result) => result.status === 'rejected')).toHaveLength(1);

  const assignedOrder = await prisma.order.findUnique({
    where: { id: order.id },
  });

  expect(assignedOrder.riderId).toBe(riderOne.id);
});

test('duplicate dispatch jobs create only one offer', async () => {
  const order = await createReadyOrder('duplicate');
  const findNearby = nearbyRiders(riderOne);

  await dispatchService.dispatchOrder(order.id, {
    findNearbyOnlineRiders: findNearby,
  });
  await dispatchService.dispatchOrder(order.id, {
    findNearbyOnlineRiders: findNearby,
  });

  const offers = await prisma.riderOffer.findMany({
    where: { orderId: order.id },
  });

  expect(offers).toHaveLength(1);
});

test('expires an offer and enqueues the next dispatch', async () => {
  const order = await createReadyOrder('expiry');
  const offer = await createOffer(
    order.id,
    riderOne.id,
    new Date(Date.now() - 1000)
  );

  const expired = await dispatchService.expireOffer(offer.id);

  expect(expired).toBe(true);
  expect(mockEnqueueDispatch).toHaveBeenCalledWith(order.id);

  const updatedOffer = await prisma.riderOffer.findUnique({
    where: { id: offer.id },
  });

  expect(updatedOffer.status).toBe('EXPIRED');
});

test('rejects late acceptance after offer expiry', async () => {
  const order = await createReadyOrder('late');
  const offer = await createOffer(
    order.id,
    riderOne.id,
    new Date(Date.now() - 1000)
  );
  const user = { id: riderOneUser.id, role: 'RIDER' };

  await expect(
    dispatchService.acceptOffer(riderOne.id, offer.id, user)
  ).rejects.toMatchObject({ statusCode: 410 });
});

test('prevents multiple orders competing for a single rider capacity', async () => {
  await prisma.rider.update({
    where: { id: riderOne.id },
    data: { deliveryCapacity: 1 },
  });

  const orderOne = await createReadyOrder('competing-one');
  const orderTwo = await createReadyOrder('competing-two');
  const findNearby = nearbyRiders(riderOne);

  const [offerOne, offerTwo] = await Promise.all([
    dispatchService.dispatchOrder(orderOne.id, {
      findNearbyOnlineRiders: findNearby,
    }),
    dispatchService.dispatchOrder(orderTwo.id, {
      findNearbyOnlineRiders: findNearby,
    }),
  ]);

  expect([offerOne, offerTwo].filter(Boolean)).toHaveLength(1);
});

test('rider offer APIs enforce ownership', async () => {
  const order = await createReadyOrder('api');
  const offer = await createOffer(
    order.id,
    riderOne.id,
    new Date(Date.now() + 30000)
  );

  const response = await request(app)
    .get(`/api/riders/${riderOne.id}/offers`)
    .set('Authorization', `Bearer ${riderOneToken}`);

  expect(response.status).toBe(200);
  expect(response.body.offers).toEqual([{
    offer_id: offer.id,
    order_id: order.id,
  }]);

  const unauthorized = await request(app)
    .get(`/api/riders/${riderOne.id}/offers`)
    .set('Authorization', `Bearer ${riderTwoToken}`);

  expect(unauthorized.status).toBe(403);
});

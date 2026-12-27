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
const { signAccessToken } = require('../src/utils/jwt');
const supportTools = require('../src/services/support-tools.service');

const testSuffix = `${Date.now()}-${process.pid}`;
const testUserIds = [];
let customer;
let secondCustomer;
let owner;
let riderUser;
let restaurant;
let rider;
let customerToken;
let secondCustomerToken;
let ownerToken;
let ownOrder;
let otherOrder;
let paymentOrder;
let delayOrder;
let noRiderOrder;

class FakeRedis {
  constructor(location = null, lastSeen = null) {
    this.status = 'ready';
    this.location = location;
    this.lastSeen = lastSeen;
  }

  geopos() {
    return Promise.resolve(
      this.location
        ? [[this.location.longitude, this.location.latitude]]
        : null
    );
  }

  hget() {
    return Promise.resolve(this.lastSeen);
  }
}

async function createTestUser(role, label, overrides = {}) {
  const user = await prisma.user.create({
    data: {
      email: `${label}-${testSuffix}@example.com`,
      fullName: `Test ${label}`,
      phone: `+1555${testUserIds.length}${testUserIds.length}`,
      role,
      passwordHash: `secret-${label}`,
      ...overrides,
    },
  });

  testUserIds.push(user.id);
  return user;
}

async function createOrder(customerId, status, overrides = {}) {
  return prisma.order.create({
    data: {
      customerId,
      restaurantId: restaurant.id,
      status,
      deliveryAddress: `Test delivery address ${testSuffix}`,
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
  customer = await createTestUser('CUSTOMER', 'support-customer');
  secondCustomer = await createTestUser(
    'CUSTOMER',
    'support-second-customer'
  );
  owner = await createTestUser(
    'RESTAURANT_OWNER',
    'support-owner'
  );
  riderUser = await createTestUser('RIDER', 'support-rider');

  restaurant = await prisma.restaurant.create({
    data: {
      ownerId: owner.id,
      name: 'Support Test Restaurant',
      address: '123 Support Test Street',
    },
  });

  rider = await prisma.rider.create({
    data: {
      userId: riderUser.id,
      vehicleType: 'Bicycle',
      isAvailable: true,
    },
  });

  ownOrder = await createOrder(customer.id, 'READY', {
    riderId: rider.id,
  });
  otherOrder = await createOrder(secondCustomer.id, 'PLACED');
  paymentOrder = await createOrder(customer.id, 'PLACED');
  delayOrder = await createOrder(customer.id, 'READY');
  noRiderOrder = await createOrder(customer.id, 'READY', {
    deliveryLatitude: null,
    deliveryLongitude: null,
  });

  await prisma.payment.create({
    data: {
      orderId: paymentOrder.id,
      provider: 'payment_webhook',
      providerReference: 'secret-provider-reference',
      amount: 105,
      status: 'PENDING',
    },
  });

  await prisma.riderOffer.create({
    data: {
      orderId: delayOrder.id,
      riderId: rider.id,
      amount: 5,
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 60000),
    },
  });

  customerToken = signAccessToken(customer);
  secondCustomerToken = signAccessToken(secondCustomer);
  ownerToken = signAccessToken(owner);
});

afterAll(async () => {
  setRedisClient(null);

  await prisma.riderOffer.deleteMany({
    where: {
      orderId: {
        in: [
          ownOrder.id,
          otherOrder.id,
          paymentOrder.id,
          delayOrder.id,
          noRiderOrder.id,
        ],
      },
    },
  });
  await prisma.payment.deleteMany({
    where: {
      orderId: {
        in: [
          ownOrder.id,
          otherOrder.id,
          paymentOrder.id,
          delayOrder.id,
          noRiderOrder.id,
        ],
      },
    },
  });
  await prisma.order.deleteMany({
    where: {
      customerId: {
        in: testUserIds,
      },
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

beforeEach(() => {
  delete process.env.GEMINI_API_KEY;
  setRedisClient(new FakeRedis());
});

test('requires customer authentication', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .send({
      orderId: ownOrder.id,
      question: 'What is my order status?',
    });

  expect(response.status).toBe(401);
});

test('allows only CUSTOMER users', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({
      orderId: ownOrder.id,
      question: 'What is my order status?',
    });

  expect(response.status).toBe(403);
});

test('customer can access their own order', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({
      orderId: ownOrder.id,
      customerId: secondCustomer.id,
      question: 'What is my order status?',
    });

  expect(response.status).toBe(200);
  expect(response.body.orderStatus).toBe('READY');
});

test('customer cannot access another customer order', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({
      orderId: otherOrder.id,
      question: 'What is my order status?',
    });

  expect(response.status).toBe(404);
});

test('missing order returns 404', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({
      orderId: '00000000-0000-4000-8000-000000000000',
      question: 'What is my order status?',
    });

  expect(response.status).toBe(404);
});

test('returns a valid current status response', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({
      orderId: ownOrder.id,
      question: 'What is the current order status?',
    });

  expect(response.status).toBe(200);
  expect(response.body.answer).toContain('READY');
  expect(response.body.orderStatus).toBe('READY');
  expect(Array.isArray(response.body.confirmedFacts)).toBe(true);
});

test('returns rider location when available and unavailable', async () => {
  setRedisClient(new FakeRedis(
    { latitude: 12.31, longitude: 77.61 },
    String(Date.now())
  ));

  const available = await supportTools.getAssignedRiderLocation(
    ownOrder.id,
    customer.id
  );
  expect(available.available).toBe(true);

  setRedisClient(new FakeRedis());

  const unavailable = await supportTools.getAssignedRiderLocation(
    ownOrder.id,
    customer.id
  );
  expect(unavailable.available).toBe(false);
  expect(unavailable.location).toBeNull();
});

test('returns ETA when available and unavailable', async () => {
  setRedisClient(new FakeRedis(
    { latitude: 12.31, longitude: 77.61 },
    String(Date.now())
  ));

  const available = await supportTools.calculateOrderEta(
    ownOrder.id,
    customer.id
  );
  expect(available).not.toBeNull();
  expect(available.estimate).toBe(true);

  const unavailable = await supportTools.calculateOrderEta(
    noRiderOrder.id,
    customer.id
  );
  expect(unavailable).toBeNull();
});

test('retrieves payment state without provider references', async () => {
  const payment = await supportTools.getPaymentState(
    paymentOrder.id,
    customer.id
  );

  expect(payment.status).toBe('PENDING');
  expect(payment.createdAt).toBeDefined();
  expect(payment.updatedAt).toBeDefined();
  expect(payment.providerReference).toBeUndefined();
});

test('classifies delay with real available data', async () => {
  const delay = await supportTools.classifyOrderDelay(
    delayOrder.id,
    customer.id
  );

  expect(delay.supportedIndicators).toContain('awaiting_rider_assignment');
  expect(delay.supportedIndicators).toContain('pending_rider_offers');
  expect(delay.confirmedFacts).toContain(
    '1 pending rider offer(s) are available.'
  );
});

test('handles missing status history correctly', async () => {
  const timeline = await supportTools.getOrderTimeline(
    ownOrder.id,
    customer.id
  );

  expect(timeline.statusHistoryAvailable).toBe(false);
  expect(timeline.note).toContain('no status-history table');
  expect(timeline.note).toContain('not a confirmed status-transition');
});

test('uses deterministic fallback when Gemini key is missing', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({
      orderId: ownOrder.id,
      question: 'What is my order status?',
    });

  expect(response.status).toBe(200);
  expect(response.body.answer).toContain('READY');
});

test('uses deterministic fallback when Gemini API fails', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const originalFetch = global.fetch;
  global.fetch = jest.fn(() => Promise.reject(new Error('API failure')));

  try {
    const response = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        orderId: ownOrder.id,
        question: 'What is my order status?',
      });

    expect(response.status).toBe(200);
    expect(response.body.answer).toContain('READY');
  } finally {
    global.fetch = originalFetch;
  }
});

test('does not leak sensitive information', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({
      orderId: paymentOrder.id,
      question: 'What is the payment state?',
    });

  const serialized = JSON.stringify(response.body);
  expect(serialized).not.toContain(customer.email);
  expect(serialized).not.toContain(customer.phone);
  expect(serialized).not.toContain('secret-support-customer');
  expect(serialized).not.toContain('secret-provider-reference');
});

test('rejects invalid support requests', async () => {
  const response = await request(app)
    .post('/api/support/ask')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({
      orderId: 'not-a-uuid',
      question: '',
    });

  expect(response.status).toBe(400);
});

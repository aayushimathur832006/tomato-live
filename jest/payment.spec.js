const crypto = require('crypto');
const request = require('supertest');

jest.setTimeout(30000);

jest.mock('../src/services/tracking-events.service', () => ({
  publishOrderEvent: jest.fn(),
}));

process.env.PAYMENT_WEBHOOK_SECRET =
  process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';

const app = require('../src/app');
const { prisma, disconnectDatabase } = require('../src/config/database');
const { signAccessToken } = require('../src/utils/jwt');

const testSuffix = `${Date.now()}-${process.pid}`;
const eventPrefix = `payment-test-${testSuffix}`;
const testUserIds = [];
let customer;
let owner;
let restaurant;
let ownerToken;

function signatureFor(rawBody, timestamp) {
  return crypto
    .createHmac('sha256', 'whsec_aiopen_r2_test')
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
}

function webhookRequest(payload, options = {}) {
  const rawBody = options.rawBody || JSON.stringify(payload);
  const timestamp = options.timestamp || String(Math.floor(Date.now() / 1000));
  const signature = options.signature || signatureFor(rawBody, timestamp);

  return request(app)
    .post('/api/payments/webhook')
    .set('content-type', 'application/json')
    .set('X-Signature', `t=${timestamp},v1=${signature}`)
    .send(rawBody);
}

function paymentPayload(orderId, amount, eventId) {
  return {
    id: eventId,
    type: 'payment.succeeded',
    data: {
      order_id: orderId,
      amount,
    },
  };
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

async function createOrder(total) {
  return prisma.order.create({
    data: {
      customerId: customer.id,
      restaurantId: restaurant.id,
      status: 'PLACED',
      deliveryAddress: '123 Payment Test Street',
      deliveryFee: 0,
      subtotal: total,
      total,
    },
  });
}

beforeAll(async () => {
  customer = await createTestUser('CUSTOMER', 'payment-customer');
  owner = await createTestUser('RESTAURANT_OWNER', 'payment-owner');

  restaurant = await prisma.restaurant.create({
    data: {
      ownerId: owner.id,
      name: 'Payment Test Restaurant',
      address: '456 Payment Test Street',
    },
  });

  ownerToken = signAccessToken(owner);
});

afterAll(async () => {
  await prisma.order.deleteMany({
    where: {
      customerId: {
        in: testUserIds,
      },
    },
  });

  await prisma.webhookEvent.deleteMany({
    where: {
      provider: 'payment_webhook',
      eventId: {
        startsWith: eventPrefix,
      },
    },
  });

  await prisma.restaurant.deleteMany({
    where: {
      ownerId: owner ? owner.id : undefined,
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

test('accepts a valid webhook signature', async () => {
  const order = await createOrder(120);
  const payload = paymentPayload(
    order.id,
    120,
    `${eventPrefix}-valid-signature`
  );

  const response = await webhookRequest(payload);

  expect(response.status).toBe(200);
  expect(response.body.received).toBe(true);
});

test('rejects an invalid webhook signature', async () => {
  const order = await createOrder(130);
  const payload = paymentPayload(
    order.id,
    130,
    `${eventPrefix}-invalid-signature`
  );

  const response = await webhookRequest(payload, {
    signature: '0'.repeat(64),
  });

  expect(response.status).toBe(401);
});

test('rejects an expired timestamp', async () => {
  const order = await createOrder(140);
  const payload = paymentPayload(
    order.id,
    140,
    `${eventPrefix}-expired`
  );
  const expiredTimestamp = String(Math.floor(Date.now() / 1000) - 301);

  const response = await webhookRequest(payload, {
    timestamp: expiredTimestamp,
  });

  expect(response.status).toBe(401);
});

test('returns duplicate for an already processed webhook', async () => {
  const order = await createOrder(150);
  const payload = paymentPayload(
    order.id,
    150,
    `${eventPrefix}-duplicate`
  );

  const first = await webhookRequest(payload);
  const second = await webhookRequest(payload);

  expect(first.status).toBe(200);
  expect(first.body.duplicate).toBe(false);
  expect(second.status).toBe(200);
  expect(second.body.duplicate).toBe(true);
});

test('rejects a payment amount that does not match the order total', async () => {
  const order = await createOrder(160);
  const payload = paymentPayload(
    order.id,
    159,
    `${eventPrefix}-incorrect-amount`
  );

  const response = await webhookRequest(payload);

  expect(response.status).toBe(400);
});

test('updates payment atomically and gates restaurant acceptance', async () => {
  const order = await createOrder(170);
  const payload = paymentPayload(
    order.id,
    170,
    `${eventPrefix}-successful`
  );

  const beforePayment = await request(app)
    .post(`/api/orders/${order.id}/status`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ status: 'ACCEPTED' });

  const webhook = await webhookRequest(payload);

  const payment = await prisma.payment.findUnique({
    where: { orderId: order.id },
  });

  const afterPayment = await request(app)
    .post(`/api/orders/${order.id}/status`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ status: 'ACCEPTED' });

  expect(beforePayment.status).toBe(400);
  expect(webhook.status).toBe(200);
  expect(payment.status).toBe('SUCCEEDED');
  expect(afterPayment.status).toBe(200);
  expect(afterPayment.body.order.status).toBe('ACCEPTED');
});

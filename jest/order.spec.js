const request = require('supertest');

jest.setTimeout(30000);

jest.mock('../src/config/queue', () => ({
  enqueueDispatch: jest.fn(),
}));

jest.mock('../src/services/tracking-events.service', () => ({
  publishOrderEvent: jest.fn(),
}));

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';

const app = require('../src/app');
const { prisma, disconnectDatabase } = require('../src/config/database');
const { signAccessToken } = require('../src/utils/jwt');

const testSuffix = `${Date.now()}-${process.pid}`;
const testUserIds = [];
let owner;
let customer;
let secondCustomer;
let riderUser;
let admin;
let restaurant;
let rider;
let customerToken;
let secondCustomerToken;
let ownerToken;
let riderToken;
let adminToken;

function orderBody(overrides = {}) {
  return {
    restaurantId: restaurant.id,
    deliveryAddress: '123 Test Delivery Road',
    deliveryFee: 2.5,
    items: [
      {
        itemName: 'Tomato Pasta',
        quantity: 2,
        unitPrice: 5.99,
      },
      {
        itemName: 'Fresh Juice',
        quantity: 1,
        unitPrice: 2,
      },
    ],
    ...overrides,
  };
}

function createOrder(token, idempotencyKey, body = orderBody()) {
  return request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', idempotencyKey)
    .send(body);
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
  customer = await createTestUser('CUSTOMER', 'customer');
  secondCustomer = await createTestUser('CUSTOMER', 'second-customer');
  owner = await createTestUser('RESTAURANT_OWNER', 'owner');
  riderUser = await createTestUser('RIDER', 'rider-user');
  admin = await createTestUser('ADMIN', 'admin');

  restaurant = await prisma.restaurant.create({
    data: {
      ownerId: owner.id,
      name: 'Test Tomato Restaurant',
      address: '456 Restaurant Street',
    },
  });

  rider = await prisma.rider.create({
    data: {
      userId: riderUser.id,
      vehicleType: 'Bicycle',
      isAvailable: true,
    },
  });

  customerToken = signAccessToken(customer);
  secondCustomerToken = signAccessToken(secondCustomer);
  ownerToken = signAccessToken(owner);
  riderToken = signAccessToken(riderUser);
  adminToken = signAccessToken(admin);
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
      userId: riderUser ? riderUser.id : undefined,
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

test('creates an order and calculates totals on the backend', async () => {
  const response = await createOrder(
    customerToken,
    `create-${testSuffix}`
  );

  expect(response.status).toBe(201);
  expect(response.body.order.id).toBeDefined();
  expect(response.body.order.status).toBe('PLACED');
  expect(response.body.order.total).toBeDefined();
  expect(response.body.order.customerId).toBe(customer.id);
  expect(Number(response.body.order.subtotal)).toBe(13.98);
  expect(Number(response.body.order.total)).toBe(16.48);
  expect(response.body.order.items).toHaveLength(2);
});

test('persists delivery coordinates for dispatch', async () => {
  const response = await createOrder(
    customerToken,
    `coordinates-${testSuffix}`,
    orderBody({
      deliveryLatitude: 23.2599,
      deliveryLongitude: 77.4126,
    })
  );

  expect(response.status).toBe(201);
  expect(response.body.order.deliveryLatitude).toBe(23.2599);
  expect(response.body.order.deliveryLongitude).toBe(77.4126);
});

test('returns the original order for the same idempotency key and request', async () => {
  const key = `duplicate-${testSuffix}`;
  const body = orderBody();
  const first = await createOrder(customerToken, key, body);
  const second = await createOrder(customerToken, key, body);

  expect(first.status).toBe(201);
  expect(second.status).toBe(200);
  expect(second.body.order.id).toBe(first.body.order.id);
});

test('rejects the same idempotency key with a different request', async () => {
  const key = `conflict-${testSuffix}`;
  const first = await createOrder(customerToken, key);
  const second = await createOrder(
    customerToken,
    key,
    orderBody({ deliveryAddress: '999 Different Address' })
  );

  expect(first.status).toBe(201);
  expect(second.status).toBe(409);
});

test.each([
  ['empty items', () => orderBody({ items: [] })],
  [
    'zero quantity',
    () => orderBody({
      items: [{ itemName: 'Pasta', quantity: 0, unitPrice: 5 }],
    }),
  ],
  [
    'invalid price',
    () => orderBody({
      items: [{ itemName: 'Pasta', quantity: 1, unitPrice: -1 }],
    }),
  ],
])('rejects invalid order input: %s', async (label, makeBody) => {
  const response = await createOrder(
    customerToken,
    `invalid-${label}-${testSuffix}`,
    makeBody()
  );

  expect(response.status).toBe(400);
});

test('rejects unauthorized order access', async () => {
  const created = await createOrder(
    customerToken,
    `unauthorized-${testSuffix}`
  );

  const response = await request(app)
    .get(`/api/orders/${created.body.order.id}`)
    .set('Authorization', `Bearer ${secondCustomerToken}`);

  expect(response.status).toBe(403);
});

test('allows customer, restaurant owner, assigned rider and admin to view', async () => {
  const created = await createOrder(
    customerToken,
    `view-access-${testSuffix}`
  );
  const orderId = created.body.order.id;

  await prisma.order.update({
    where: { id: orderId },
    data: { riderId: rider.id },
  });

  const responses = await Promise.all([
    request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${customerToken}`),
    request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${ownerToken}`),
    request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${riderToken}`),
    request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${adminToken}`),
  ]);

  expect(responses.map((response) => response.status)).toEqual([
    200,
    200,
    200,
    200,
  ]);
});

test('allows valid restaurant and rider status transitions', async () => {
  const created = await createOrder(
    customerToken,
    `transition-${testSuffix}`
  );
  const orderId = created.body.order.id;

  await prisma.order.update({
    where: { id: orderId },
    data: { riderId: rider.id },
  });

  await prisma.payment.create({
    data: {
      orderId,
      provider: 'test',
      amount: 16.48,
      status: 'SUCCEEDED',
    },
  });

  const accepted = await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ status: 'ACCEPTED' });

  const ready = await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ status: 'READY' });

  const pickedUp = await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', `Bearer ${riderToken}`)
    .send({ status: 'PICKED_UP' });

  const delivered = await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', `Bearer ${riderToken}`)
    .send({ status: 'DELIVERED' });

  expect(accepted.status).toBe(200);
  expect(ready.body.order.status).toBe('READY');
  expect(pickedUp.body.order.status).toBe('PICKED_UP');
  expect(delivered.body.order.status).toBe('DELIVERED');
});

test('rejects invalid status transitions', async () => {
  const created = await createOrder(
    customerToken,
    `invalid-transition-${testSuffix}`
  );

  const response = await request(app)
    .post(`/api/orders/${created.body.order.id}/status`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ status: 'READY' });

  expect(response.status).toBe(400);
});

test('allows customer cancellation only from PLACED', async () => {
  const created = await createOrder(
    customerToken,
    `cancel-${testSuffix}`
  );

  const response = await request(app)
    .post(`/api/orders/${created.body.order.id}/status`)
    .set('Authorization', `Bearer ${customerToken}`)
    .send({ status: 'CANCELLED' });

  expect(response.status).toBe(200);
  expect(response.body.order.status).toBe('CANCELLED');
});

test('allows admin to perform an authorized status transition', async () => {
  const created = await createOrder(
    customerToken,
    `admin-transition-${testSuffix}`
  );

  const response = await request(app)
    .post(`/api/orders/${created.body.order.id}/status`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ status: 'ACCEPTED' });

  expect(response.status).toBe(200);
  expect(response.body.order.status).toBe('ACCEPTED');
});

test('prevents concurrent duplicate order requests', async () => {
  const key = `concurrent-${testSuffix}`;
  const body = orderBody();
  const responses = await Promise.all([
    createOrder(customerToken, key, body),
    createOrder(customerToken, key, body),
  ]);
  const createdResponse = responses.find(
    (response) => response.status === 201
  );
  const duplicateResponse = responses.find(
    (response) => response.status === 200
  );

  expect(responses.map((response) => response.status).sort()).toEqual([200, 201]);
  expect(createdResponse.body.order.id).toBe(
    duplicateResponse.body.order.id
  );
});

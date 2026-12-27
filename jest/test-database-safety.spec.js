const path = require('path');

const {
  validateTestDatabaseUrl,
  loadTestEnvironment,
  runWithTestDatabaseSafety,
} = require('../scripts/test-database-safety');
const {
  deleteTestOrderIfAvailable,
} = require('../scripts/test-cleanup');

const LOCAL_TEST_URL =
  'postgresql://test_user:test_password@127.0.0.1:5432/tomato_live_test?schema=public';

test('missing .env.test fails with a safe error', () => {
  expect(() =>
    loadTestEnvironment(
      path.resolve(__dirname, 'missing-env-test-file')
    )
  ).toThrow(
    'Test database safety validation failed: .env.test is required and readable.'
  );
});

test('rejects cloud database URLs before running an operation', () => {
  const operation = jest.fn();

  expect(() =>
    runWithTestDatabaseSafety(
      'postgresql://user:password@db.example.com:5432/tomato_live_test',
      operation
    )
  ).toThrow(
    'Test database safety validation failed'
  );
  expect(operation).not.toHaveBeenCalled();
});

test('accepts the approved local test database', () => {
  expect(validateTestDatabaseUrl(LOCAL_TEST_URL)).toBe(true);

  const operation = jest.fn(() => 'accepted');
  expect(
    runWithTestDatabaseSafety(LOCAL_TEST_URL, operation)
  ).toBe('accepted');
  expect(operation).toHaveBeenCalledTimes(1);
});

test('rejects a production database name', () => {
  expect(() =>
    validateTestDatabaseUrl(
      'postgresql://test_user:test_password@127.0.0.1:5432/tomato_live'
    )
  ).toThrow(
    'Test database safety validation failed'
  );
});

test('offer cleanup skips an unavailable order ID', async () => {
  const prisma = {
    order: {
      deleteMany: jest.fn(),
    },
  };

  await expect(
    deleteTestOrderIfAvailable(prisma, undefined)
  ).resolves.toBe(false);
  expect(prisma.order.deleteMany).not.toHaveBeenCalled();
});

test('offer cleanup deletes only the exact test-created order ID', async () => {
  const orderId = '00000000-0000-4000-8000-000000000001';
  const prisma = {
    order: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };

  await expect(
    deleteTestOrderIfAvailable(prisma, orderId)
  ).resolves.toBe(true);
  expect(prisma.order.deleteMany).toHaveBeenCalledWith({
    where: {
      id: {
        in: [orderId],
      },
    },
  });
});

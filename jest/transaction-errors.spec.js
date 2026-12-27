const { Prisma } = require('@prisma/client');

const mockTransaction = jest.fn();

jest.mock('../src/config/database', () => ({
  prisma: {
    $transaction: (...args) => mockTransaction(...args),
  },
}));

jest.mock('../src/config/queue', () => ({
  enqueueDispatch: jest.fn(),
}));

jest.mock('../src/services/tracking-events.service', () => ({
  publishOrderEvent: jest.fn(),
}));

const orderService = require('../src/services/order.service');

function prismaError(code, message) {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: '6.19.3',
  });
}

describe('order transaction error mapping', () => {
  let consoleError;

  beforeEach(() => {
    mockTransaction.mockReset();
    consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  test('maps P2028 to HTTP 503 and preserves the Prisma error in logs', async () => {
    const error = prismaError(
      'P2028',
      'Unable to start a transaction in the given time.'
    );
    mockTransaction.mockRejectedValue(error);

    await expect(
      orderService.transitionOrderStatus(
        '00000000-0000-4000-8000-000000000001',
        'ACCEPTED',
        {
          id: '00000000-0000-4000-8000-000000000002',
          role: 'RESTAURANT_OWNER',
        }
      )
    ).rejects.toMatchObject({
      statusCode: 503,
      message: 'Database transaction is temporarily unavailable.',
    });

    expect(consoleError).toHaveBeenCalledWith(
      'Prisma transaction error.',
      {
        code: 'P2028',
        message: 'Unable to start a transaction in the given time.',
      }
    );
  });

  test('maps P2034 to HTTP 409 and preserves the Prisma error in logs', async () => {
    const error = prismaError(
      'P2034',
      'Transaction failed due to a write conflict.'
    );
    mockTransaction.mockRejectedValue(error);

    await expect(
      orderService.transitionOrderStatus(
        '00000000-0000-4000-8000-000000000001',
        'ACCEPTED',
        {
          id: '00000000-0000-4000-8000-000000000002',
          role: 'RESTAURANT_OWNER',
        }
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      message: 'Order status changed concurrently. Please retry.',
    });

    expect(consoleError).toHaveBeenCalledWith(
      'Prisma transaction error.',
      {
        code: 'P2034',
        message: 'Transaction failed due to a write conflict.',
      }
    );
  });

  test('retries P2028 at most twice before returning HTTP 503', async () => {
    const error = prismaError(
      'P2028',
      'Unable to start a transaction in the given time.'
    );
    mockTransaction.mockRejectedValue(error);

    await expect(
      orderService.createOrder(
        '00000000-0000-4000-8000-000000000002',
        {
          restaurantId: '00000000-0000-4000-8000-000000000003',
          deliveryAddress: '123 Test Street',
          deliveryLatitude: null,
          deliveryLongitude: null,
          deliveryFeeCents: 0,
          items: [{
            itemName: 'Test item',
            quantity: 1,
            unitPriceCents: 100,
          }],
        },
        'test-idempotency-key'
      )
    ).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(mockTransaction).toHaveBeenCalledTimes(3);
  });
});

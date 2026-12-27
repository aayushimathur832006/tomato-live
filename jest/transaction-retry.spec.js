const { Prisma } = require('@prisma/client');

const mockTransaction = jest.fn();
const mockRiderFindUnique = jest.fn();
const mockEnqueueDispatch = jest.fn();
const mockPublishOrderEvent = jest.fn();

jest.mock('../src/config/database', () => ({
  prisma: {
    $transaction: (...args) => mockTransaction(...args),
    rider: {
      findUnique: (...args) => mockRiderFindUnique(...args),
    },
  },
}));

jest.mock('../src/config/queue', () => ({
  enqueueDispatch: (...args) => mockEnqueueDispatch(...args),
  enqueueOfferExpiry: jest.fn(),
}));

jest.mock('../src/services/tracking-events.service', () => ({
  publishOrderEvent: (...args) => mockPublishOrderEvent(...args),
}));

const paymentService = require('../src/services/payment.service');
const dispatchService = require('../src/services/dispatch.service');

function prismaError(code, message) {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: '6.19.3',
  });
}

describe('retryable transaction conflicts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('payment webhook retries P2034 and preserves idempotency', async () => {
    mockTransaction
      .mockRejectedValueOnce(
        prismaError('P2034', 'Transaction failed due to a write conflict.')
      )
      .mockResolvedValueOnce({
        duplicate: false,
        eventId: 'payment-event',
        orderId: '00000000-0000-4000-8000-000000000001',
        status: 'SUCCEEDED',
      });

    await expect(
      paymentService.processWebhook({
        eventId: 'payment-event',
        orderId: '00000000-0000-4000-8000-000000000001',
        amount: 100,
      })
    ).resolves.toMatchObject({
      duplicate: false,
      eventId: 'payment-event',
      status: 'SUCCEEDED',
    });

    expect(mockTransaction).toHaveBeenCalledTimes(2);
  });

  test('payment webhook retries P2010 SQLSTATE 40001', async () => {
    mockTransaction
      .mockRejectedValueOnce(
        prismaError(
          'P2010',
          'Raw query failed. Code: 40001. could not serialize access.'
        )
      )
      .mockResolvedValueOnce({
        duplicate: false,
        eventId: 'payment-event',
        orderId: '00000000-0000-4000-8000-000000000001',
        status: 'SUCCEEDED',
      });

    await expect(
      paymentService.processWebhook({
        eventId: 'payment-event',
        orderId: '00000000-0000-4000-8000-000000000001',
        amount: 100,
      })
    ).resolves.toMatchObject({
      duplicate: false,
      status: 'SUCCEEDED',
    });

    expect(mockTransaction).toHaveBeenCalledTimes(2);
  });

  test('payment webhook bounds retries and maps exhausted conflict to 409', async () => {
    mockTransaction.mockRejectedValue(
      prismaError(
        'P2010',
        'Raw query failed. Code: 40001. could not serialize access.'
      )
    );

    await expect(
      paymentService.processWebhook({
        eventId: 'payment-event',
        orderId: '00000000-0000-4000-8000-000000000001',
        amount: 100,
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      message: 'Payment transaction conflicted. Please retry.',
    });

    expect(mockTransaction).toHaveBeenCalledTimes(3);
  });

  test('offer acceptance retries P2010 SQLSTATE 40001', async () => {
    mockRiderFindUnique.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000002',
      userId: '00000000-0000-4000-8000-000000000003',
    });
    mockTransaction
      .mockRejectedValueOnce(
        prismaError(
          'P2010',
          'Raw query failed. Code: 40001. could not serialize access.'
        )
      )
      .mockResolvedValueOnce({
        offerId: '00000000-0000-4000-8000-000000000004',
        orderId: '00000000-0000-4000-8000-000000000001',
        riderId: '00000000-0000-4000-8000-000000000002',
        status: 'ACCEPTED',
      });

    await expect(
      dispatchService.acceptOffer(
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000004',
        {
          id: '00000000-0000-4000-8000-000000000003',
          role: 'RIDER',
        }
      )
    ).resolves.toMatchObject({
      status: 'ACCEPTED',
      riderId: '00000000-0000-4000-8000-000000000002',
    });

    expect(mockTransaction).toHaveBeenCalledTimes(2);
    expect(mockPublishOrderEvent).toHaveBeenCalledTimes(1);
  });

  test('offer acceptance bounds P2010 retries and maps to 409', async () => {
    mockRiderFindUnique.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000002',
      userId: '00000000-0000-4000-8000-000000000003',
    });
    mockTransaction.mockRejectedValue(
      prismaError(
        'P2010',
        'Raw query failed. Code: 40001. could not serialize access.'
      )
    );

    await expect(
      dispatchService.acceptOffer(
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000004',
        {
          id: '00000000-0000-4000-8000-000000000003',
          role: 'RIDER',
        }
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      message: 'Offer changed concurrently. Please retry.',
    });

    expect(mockTransaction).toHaveBeenCalledTimes(3);
    expect(mockPublishOrderEvent).not.toHaveBeenCalled();
  });
});

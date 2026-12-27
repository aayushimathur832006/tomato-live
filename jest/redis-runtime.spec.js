const { EventEmitter } = require('events');
const path = require('path');
const { spawn } = require('child_process');
const { Worker } = require('bullmq');

jest.setTimeout(30000);

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';
const originalRateLimitEnabled = process.env.RATE_LIMIT_ENABLED;
process.env.RATE_LIMIT_ENABLED = 'true';

const runtimeEnabled = process.env.REDIS_RUNTIME_TESTS === 'true';
const integrationDescribe = runtimeEnabled ? describe : describe.skip;

integrationDescribe('Redis and BullMQ runtime integration', () => {
  const { prisma, disconnectDatabase } = require('../src/config/database');
  const {
    createRedisClient,
    setRedisClient,
    disconnectRedis,
    pingRedis,
  } = require('../src/config/redis');
  const {
    QUEUE_NAME,
    createQueueConnection,
    closeDispatchQueue,
  } = require('../src/config/queue');
  const {
    updateRiderLocation,
    findNearbyOnlineRiders,
  } = require('../src/services/rider-location.service');
  const {
    dispatchOrder,
    acceptOffer,
    expireOffer,
  } = require('../src/services/dispatch.service');
  const orderService = require('../src/services/order.service');
  const trackingService = require('../src/services/tracking.service');
  const {
    publishOrderEvent,
    publishRiderLocation,
  } = require('../src/services/tracking-events.service');
  const {
    recoverPendingWork,
  } = require('../src/services/queue-recovery.service');
  const {
    createRateLimiter,
    ipKey,
  } = require('../src/middleware/rate-limit.middleware');

  const testSuffix = `${Date.now()}-${process.pid}`;
  const testUserIds = [];
  let redis;
  let worker;
  let workerConnection;
  let customer;
  let owner;
  let riderUser;
  let restaurant;
  let rider;
  let order;

  function waitFor(check, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();

      const poll = async () => {
        try {
          const value = await check();

          if (value) {
            resolve(value);
            return;
          }

          if (Date.now() - startedAt >= timeoutMs) {
            reject(new Error('Timed out waiting for runtime state.'));
            return;
          }

          setTimeout(poll, 50);
        } catch (error) {
          reject(error);
        }
      };

      poll();
    });
  }

  function runtimeWorkerProcessor(job) {
    if (job.name === 'dispatch-order') {
      return dispatchOrder(job.data.orderId);
    }

    if (job.name === 'expire-offer') {
      return expireOffer(job.data.offerId);
    }

    throw new Error(`Unknown runtime job: ${job.name}`);
  }

  async function startDirectWorker() {
    workerConnection = createQueueConnection();
    worker = new Worker(
      QUEUE_NAME,
      runtimeWorkerProcessor,
      {
        connection: workerConnection,
        concurrency: 1,
      }
    );

    worker.on('error', (error) => {
      console.error('Runtime dispatch worker error.', error);
    });

    await worker.waitUntilReady();
  }

  async function stopDirectWorker() {
    if (worker) {
      await worker.close();
      worker = null;
    }

    if (workerConnection) {
      await workerConnection.quit();
      workerConnection = null;
    }
  }

  async function createTestUser(role, label) {
    const user = await prisma.user.create({
      data: {
        email: `${label}-${testSuffix}@example.com`,
        fullName: `Runtime ${label}`,
        role,
      },
    });

    testUserIds.push(user.id);
    return user;
  }

  class FakeSseResponse extends EventEmitter {
    constructor() {
      super();
      this.chunks = [];
      this.statusCode = null;
      this.headers = {};
    }

    status(code) {
      this.statusCode = code;
      return this;
    }

    setHeader(name, value) {
      this.headers[name] = value;
    }

    flushHeaders() {}

    write(chunk) {
      this.chunks.push(chunk);
      return true;
    }
  }

  beforeAll(async () => {
    redis = createRedisClient();
    setRedisClient(redis);

    try {
      await redis.connect();
      await redis.ping();
    } catch (error) {
      throw new Error(
        'Redis runtime prerequisite unavailable. Start Redis at REDIS_URL.'
      );
    }

    customer = await createTestUser('CUSTOMER', 'runtime-customer');
    owner = await createTestUser(
      'RESTAURANT_OWNER',
      'runtime-owner'
    );
    riderUser = await createTestUser('RIDER', 'runtime-rider');

    restaurant = await prisma.restaurant.create({
      data: {
        ownerId: owner.id,
        name: 'Runtime Restaurant',
        address: 'Runtime Test Address',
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

    order = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: 'ACCEPTED',
        deliveryAddress: 'Runtime Delivery Address',
        deliveryLatitude: 23.2599,
        deliveryLongitude: 77.4126,
        deliveryFee: 5,
        subtotal: 100,
        total: 105,
      },
    });

    await prisma.payment.create({
      data: {
        orderId: order.id,
        provider: 'payment_webhook',
        providerReference: `runtime-${testSuffix}`,
        amount: 105,
        status: 'SUCCEEDED',
      },
    });

    await startDirectWorker();
  });

  afterAll(async () => {
    await stopDirectWorker();

    await closeDispatchQueue();
    await disconnectRedis();

    await prisma.riderOffer.deleteMany({
      where: {
        orderId: order ? order.id : undefined,
      },
    });
    await prisma.payment.deleteMany({
      where: {
        orderId: order ? order.id : undefined,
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

    if (originalRateLimitEnabled === undefined) {
      delete process.env.RATE_LIMIT_ENABLED;
    } else {
      process.env.RATE_LIMIT_ENABLED = originalRateLimitEnabled;
    }

  });

  test('Redis PING, GEO, and offline filtering', async () => {
    expect(await redis.ping()).toBe('PONG');

    expect(await pingRedis()).toBe(true);

    await updateRiderLocation(
      rider.id,
      {
        latitude: 23.2599,
        longitude: 77.4126,
      },
      { role: 'ADMIN' }
    );

    const nearby = await findNearbyOnlineRiders({
      latitude: 23.2599,
      longitude: 77.4126,
      radius: 5,
      unit: 'km',
    });

    expect(nearby.map((item) => item.id)).toContain(rider.id);

    const offline = await findNearbyOnlineRiders({
      latitude: 23.2599,
      longitude: 77.4126,
      radius: 5,
      unit: 'km',
    }, Date.now() + 61000);

    expect(offline).toHaveLength(0);
  });

  test('Redis-backed shared limits enforce a shared key', async () => {
    const policy = `runtime-${testSuffix}`;
    const firstLimiter = createRateLimiter({
      policy,
      limit: 1,
      windowMs: 60000,
      keyGenerator: ipKey,
    });
    const secondLimiter = createRateLimiter({
      policy,
      limit: 1,
      windowMs: 60000,
      keyGenerator: ipKey,
    });
    const requestObject = { ip: '203.0.113.20' };
    let firstError;
    let secondError;

    await firstLimiter(
      requestObject,
      {
        setHeader() {},
      },
      (error) => {
        firstError = error;
      }
    );
    await secondLimiter(
      requestObject,
      {
        setHeader() {},
      },
      (error) => {
        secondError = error;
      }
    );

    expect(firstError).toBeUndefined();
    expect(secondError.statusCode).toBe(429);

    const keys = await redis.keys(
      `${process.env.REDIS_KEY_PREFIX || 'tomato-live:'}rate-limit:${policy}:*`
    );

    if (keys.length > 0) {
      await redis.del(...keys);
    }
  });

  test('BullMQ worker processes automatic READY dispatch', async () => {
    const transitioned = await orderService.transitionOrderStatus(
      order.id,
      'READY',
      {
        id: owner.id,
        role: 'RESTAURANT_OWNER',
      }
    );

    expect(transitioned.status).toBe('READY');

    const offer = await waitFor(async () => {
      const pending = await prisma.riderOffer.findFirst({
        where: {
          orderId: order.id,
          riderId: rider.id,
          status: 'PENDING',
        },
      });

      return pending || null;
    });

    expect(offer.orderId).toBe(order.id);
    expect(offer.riderId).toBe(rider.id);

    const accepted = await acceptOffer(
      rider.id,
      offer.id,
      {
        id: riderUser.id,
        role: 'RIDER',
      }
    );

    expect(accepted.status).toBe('ACCEPTED');

    const assigned = await prisma.order.findUnique({
      where: { id: order.id },
      select: { riderId: true },
    });

    expect(assigned.riderId).toBe(rider.id);
  });

  test('worker recovery requeues committed READY work', async () => {
    const recoveryOrder = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: 'READY',
        deliveryAddress: 'Runtime Recovery Delivery',
        deliveryLatitude: 23.2599,
        deliveryLongitude: 77.4126,
        deliveryFee: 5,
        subtotal: 100,
        total: 105,
      },
    });

    const result = await recoverPendingWork();

    expect(result.dispatchRecovered).toBeGreaterThanOrEqual(1);

    const offer = await waitFor(async () => {
      const pending = await prisma.riderOffer.findFirst({
        where: {
          orderId: recoveryOrder.id,
          status: 'PENDING',
        },
      });

      return pending || null;
    });

    expect(offer.orderId).toBe(recoveryOrder.id);
    expect(offer.riderId).toBe(rider.id);

    await acceptOffer(
      rider.id,
      offer.id,
      {
        id: riderUser.id,
        role: 'RIDER',
      }
    );

    const assigned = await prisma.order.findUnique({
      where: { id: recoveryOrder.id },
      select: { riderId: true },
    });

    expect(assigned.riderId).toBe(rider.id);
  });

  test('standalone worker restart recovers committed READY work', async () => {
    await stopDirectWorker();
    await prisma.rider.update({
      where: { id: rider.id },
      data: { deliveryCapacity: 3 },
    });

    const recoveryOrder = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: 'READY',
        deliveryAddress: 'Standalone Worker Recovery Delivery',
        deliveryLatitude: 23.2599,
        deliveryLongitude: 77.4126,
        deliveryFee: 5,
        subtotal: 100,
        total: 105,
      },
    });

    const projectRoot = path.resolve(__dirname, '..');
    const workerProcess = spawn(
      process.execPath,
      [path.resolve(projectRoot, 'src/workers/dispatch.worker.js')],
      {
        cwd: projectRoot,
        env: {
          ...process.env,
          NODE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let workerOutput = '';

    workerProcess.stdout.setEncoding('utf8');
    workerProcess.stderr.setEncoding('utf8');
    workerProcess.stdout.on('data', (chunk) => {
      workerOutput += chunk;
    });
    workerProcess.stderr.on('data', (chunk) => {
      workerOutput += chunk;
    });

    const exitPromise = new Promise((resolve) => {
      workerProcess.once('exit', (code, signal) => {
        resolve({ code, signal });
      });
    });

    try {
      await waitFor(
        () => workerOutput.includes('Dispatch worker ready.')
      );

      const offer = await waitFor(async () => {
        const pending = await prisma.riderOffer.findFirst({
          where: {
            orderId: recoveryOrder.id,
            status: 'PENDING',
          },
        });

        return pending || null;
      });

      expect(offer.orderId).toBe(recoveryOrder.id);
    } catch (error) {
      throw new Error(
        `Standalone worker recovery failed. Output: ${workerOutput}`
      );
    } finally {
      workerProcess.kill('SIGTERM');
      await exitPromise;
      await prisma.rider.update({
        where: { id: rider.id },
        data: { deliveryCapacity: 2 },
      });
      await startDirectWorker();
    }
  });

  test('actual Redis Pub/Sub delivers SSE status and location events', async () => {
    const currentOrder = await orderService.getOrder(order.id, {
      id: customer.id,
      role: 'CUSTOMER',
    });
    const requestObject = new EventEmitter();
    const responseObject = new FakeSseResponse();

    const cleanup = await trackingService.openOrderTrackingStream(
      currentOrder,
      requestObject,
      responseObject
    );

    try {
      await waitFor(() =>
        responseObject.chunks.join('').includes('event: snapshot')
      );
    } catch (error) {
      throw new Error(
        `SSE snapshot timeout. Output: ${responseObject.chunks.join('')}`
      );
    }

    await publishOrderEvent(order.id, {
      type: 'status',
      status: 'PICKED_UP',
    });
    await publishRiderLocation(rider.id, {
      latitude: 23.2601,
      longitude: 77.4128,
      lastSeenAt: new Date().toISOString(),
    });

    try {
      await waitFor(() => {
        const output = responseObject.chunks.join('');
        return output.includes('event: status')
          && output.includes('event: location')
          && output.includes('event: eta');
      });
    } catch (error) {
      throw new Error(
        `SSE runtime event timeout. Output: ${responseObject.chunks.join('')}`
      );
    }

    const output = responseObject.chunks.join('');
    expect(output).toContain('event: snapshot');
    expect(output).toContain('event: status');
    expect(output).toContain('event: location');
    expect(output).toContain('event: eta');

    await cleanup();
  });

});

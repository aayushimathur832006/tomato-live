const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');
const IORedis = require('ioredis');
const { Queue } = require('bullmq');
const {
  deleteTestOrderIfAvailable,
} = require('./test-cleanup');

process.env.NODE_ENV = 'test';

const { getEnvironment } =
  require('../src/config/environment');
const {
  loadTestEnvironment,
  runWithTestDatabaseSafety,
} = require('./test-database-safety');
const { prisma, disconnectDatabase } =
  require('../src/config/database');

loadTestEnvironment();
runWithTestDatabaseSafety(
  process.env.DATABASE_URL,
  () => true
);

const projectRoot = path.resolve(__dirname, '..');
const environment = getEnvironment();
const baseUrl = 'http://127.0.0.1:3102';
const runId = crypto.randomUUID();
const runPrefix = `expiry-${runId}`;
const near = {
  lat: 23.2599,
  lng: 77.4126,
};

const createdRiderIds = [];
const createdRestaurantIds = [];
const createdCustomerIds = [];
const createdUserIds = [];
const cleanupErrors = [];
let apiProcess;
let workerProcess;
let apiOutput = '';
let workerOutput = '';
let actorResponse;
let orderId;
let firstOffer;
let nextOffer;
let databaseCleaned = false;
let redisCleaned = false;
let queueCleaned = false;
let apiStopped = false;
let workerStopped = false;

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function spawnProcess(label, scriptFile) {
  const child = spawn(
    process.execPath,
    [path.resolve(projectRoot, scriptFile)],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: '3102',
        ENABLE_EVAL_ACTORS: 'true',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  let output = '';
  let errorOutput = '';

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');

  child.stdout.on('data', (chunk) => {
    output += chunk;

    if (label === 'api') {
      apiOutput = output;
    } else {
      workerOutput = output;
    }
  });

  child.stderr.on('data', (chunk) => {
    errorOutput += chunk;

    if (label === 'api') {
      apiOutput += chunk;
    } else {
      workerOutput += chunk;
    }
  });

  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      resolve({ code, signal });
    });
  });

  return {
    child,
    exitPromise,
    getOutput() {
      return output + errorOutput;
    },
  };
}

async function waitForCondition(check, timeoutMs, label) {
  const startedAt = performance.now();

  while (performance.now() - startedAt < timeoutMs) {
    if (await check()) {
      return;
    }

    await sleep(100);
  }

  throw new Error(`Timed out waiting for ${label}.`);
}

async function waitForApiReady(processHandle) {
  await waitForCondition(async () => {
    if (processHandle.child.exitCode !== null) {
      throw new Error(
        `API exited before readiness: ${processHandle.getOutput()}`
      );
    }

    try {
      const response = await fetch(`${baseUrl}/api/health`);
      return response.status === 200;
    } catch (error) {
      return false;
    }
  }, 15000, 'API readiness');
}

async function waitForWorkerReady(processHandle) {
  await waitForCondition(() => {
    if (processHandle.child.exitCode !== null) {
      throw new Error(
        `Worker exited before readiness: ${processHandle.getOutput()}`
      );
    }

    return workerOutput.includes('Dispatch worker ready.');
  }, 15000, 'worker readiness');
}

async function stopProcess(processHandle) {
  if (!processHandle || processHandle.child.exitCode !== null) {
    return;
  }

  processHandle.child.kill('SIGTERM');

  const exited = await Promise.race([
    processHandle.exitPromise.then(() => true),
    sleep(5000).then(() => false),
  ]);

  if (!exited) {
    processHandle.child.kill('SIGKILL');
    await processHandle.exitPromise;
  }
}

async function apiRequest(method, requestPath, options = {}) {
  const headers = {
    ...(options.headers || {}),
  };

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  let body;

  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers['Content-Type'] = 'application/json';
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${baseUrl}${requestPath}`, {
    method,
    headers,
    body,
  });
  const text = await response.text();
  let responseBody = null;

  if (text) {
    try {
      responseBody = JSON.parse(text);
    } catch (error) {
      responseBody = text;
    }
  }

  return {
    status: response.status,
    body: responseBody,
  };
}

async function createActors() {
  const response = await apiRequest(
    'POST',
    '/api/eval/actors',
    {
      body: {
        riders: 2,
        restaurants: 1,
        customers: 1,
        near,
        rider_capacity: 1,
      },
    }
  );

  if (response.status !== 201) {
    throw new Error(
      `Actor creation failed with status ${response.status}.`
    );
  }

  actorResponse = response.body;

  actorResponse.riders.forEach((rider) => {
    createdRiderIds.push(rider.id);
  });
  actorResponse.restaurants.forEach((restaurant) => {
    createdRestaurantIds.push(restaurant.id);
  });
  actorResponse.customers.forEach((customer) => {
    createdCustomerIds.push(customer.id);
  });
}

async function initializeLocations() {
  for (const rider of actorResponse.riders) {
    const response = await apiRequest(
      'POST',
      `/api/riders/${rider.id}/location`,
      {
        token: rider.token,
        body: {
          latitude: near.lat,
          longitude: near.lng,
        },
      }
    );

    if (response.status !== 200) {
      throw new Error(
        `Rider location update failed with status ${response.status}.`
      );
    }
  }
}

async function createOrder() {
  const customer = actorResponse.customers[0];
  const restaurant = actorResponse.restaurants[0];
  const response = await apiRequest(
    'POST',
    '/api/orders',
    {
      token: customer.token,
      headers: {
        'Idempotency-Key': `${runPrefix}-order`,
      },
      body: {
        restaurantId: restaurant.id,
        deliveryAddress: `Expiry test delivery ${runId}`,
        deliveryLatitude: near.lat,
        deliveryLongitude: near.lng,
        deliveryFee: 5,
        items: [{
          itemName: 'Expiry test item',
          quantity: 1,
          unitPrice: 100,
        }],
      },
    }
  );

  if (response.status !== 201) {
    throw new Error(
      `Order creation failed with status ${response.status}.`
    );
  }

  orderId = response.body.order.id;
  return {
    orderId,
    amount: Number(response.body.order.total),
  };
}

async function createPayment(orderId, amount) {
  const rawBody = JSON.stringify({
    id: `${runPrefix}-payment`,
    type: 'payment.succeeded',
    data: {
      order_id: orderId,
      amount,
    },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto
    .createHmac('sha256', environment.paymentWebhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  const response = await apiRequest(
    'POST',
    '/api/payments/webhook',
    {
      rawBody,
      headers: {
        'X-Signature': `t=${timestamp},v1=${signature}`,
      },
    }
  );

  if (response.status !== 200) {
    throw new Error(
      `Payment failed with status ${response.status}.`
    );
  }
}

async function acceptOrder() {
  const restaurant = actorResponse.restaurants[0];
  const response = await apiRequest(
    'POST',
    `/api/orders/${orderId}/status`,
    {
      token: restaurant.token,
      body: { status: 'ACCEPTED' },
    }
  );

  if (response.status !== 200) {
    throw new Error(
      `Restaurant acceptance failed with status ${response.status}.`
    );
  }
}

async function markReady() {
  const restaurant = actorResponse.restaurants[0];
  const response = await apiRequest(
    'POST',
    `/api/orders/${orderId}/status`,
    {
      token: restaurant.token,
      body: { status: 'READY' },
    }
  );

  if (response.status !== 200) {
    throw new Error(
      `READY transition failed with status ${response.status}.`
    );
  }
}

async function waitForPendingOffer(previousOfferId) {
  let offer;

  await waitForCondition(async () => {
    offer = await prisma.riderOffer.findFirst({
      where: {
        orderId,
        status: 'PENDING',
        ...(previousOfferId
          ? {
              id: {
                not: previousOfferId,
              },
            }
          : {}),
      },
      orderBy: {
        createdAt: 'asc',
      },
      select: {
        id: true,
        orderId: true,
        riderId: true,
        createdAt: true,
        expiresAt: true,
      },
    });

    return Boolean(offer);
  }, 45000, 'pending rider offer');

  return offer;
}

async function countDispatchJobs() {
  const connection = new IORedis(environment.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  const queue = new Queue('tomato-live-rider-dispatch', {
    connection,
  });

  try {
    const jobs = await queue.getJobs([
      'completed',
      'failed',
      'waiting',
      'active',
      'delayed',
      'paused',
      'prioritized',
    ]);

    return jobs.filter(
      (job) =>
        job.name === 'dispatch-order'
        && job.data
        && job.data.orderId === orderId
    ).length;
  } finally {
    await queue.close();
    await connection.quit();
  }
}

async function addDuplicateExpiryJob(offerId) {
  const connection = new IORedis(environment.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  const queue = new Queue('tomato-live-rider-dispatch', {
    connection,
  });

  try {
    await queue.add(
      'expire-offer',
      { offerId },
      {
        jobId: `offer-expiry-${offerId}`,
        delay: 30000,
      }
    );

    const jobs = await queue.getJobs([
      'completed',
      'failed',
      'waiting',
      'active',
      'delayed',
      'paused',
      'prioritized',
    ]);

    return jobs.filter(
      (job) =>
        job.name === 'expire-offer'
        && job.data
        && job.data.offerId === offerId
    ).length;
  } finally {
    await queue.close();
    await connection.quit();
  }
}

async function waitForOfferExpired(offerId) {
  let offer;
  const startedAt = performance.now();

  await waitForCondition(async () => {
    offer = await prisma.riderOffer.findUnique({
      where: { id: offerId },
      select: {
        id: true,
        status: true,
        createdAt: true,
        expiresAt: true,
        updatedAt: true,
      },
    });

    return offer && offer.status === 'EXPIRED';
  }, 40000, 'offer expiration');

  return {
    offer,
    elapsedMs: performance.now() - startedAt,
  };
}

async function acceptOffer(riderId, offerId, token) {
  return apiRequest(
    'POST',
    `/api/riders/${riderId}/offers/${offerId}/accept`,
    {
      token,
    }
  );
}

async function cleanupQueue() {
  const connection = new IORedis(environment.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  const queue = new Queue('tomato-live-rider-dispatch', {
    connection,
  });

  try {
    const jobs = await queue.getJobs([
      'completed',
      'failed',
      'waiting',
      'active',
      'delayed',
      'paused',
      'prioritized',
    ]);

    for (const job of jobs) {
      if (
        job.data
        && (
          job.data.orderId === orderId
          || (firstOffer && job.data.offerId === firstOffer.id)
          || (nextOffer && job.data.offerId === nextOffer.id)
        )
      ) {
        await job.remove();
      }
    }

    queueCleaned = true;
  } finally {
    await queue.close();
    await connection.quit();
  }
}

async function cleanupRedis() {
  const redis = new IORedis(environment.redisUrl);

  try {
    await redis.zrem(
      `${environment.redisKeyPrefix}rider:locations`,
      ...createdRiderIds
    );
    await redis.hdel(
      `${environment.redisKeyPrefix}rider:last-seen`,
      ...createdRiderIds
    );
    redisCleaned = true;
  } finally {
    await redis.quit();
  }
}

async function cleanupDatabase() {
  const riderRecords = await prisma.rider.findMany({
    where: {
      id: {
        in: createdRiderIds,
      },
    },
    select: {
      userId: true,
    },
  });
  const restaurantRecords = await prisma.restaurant.findMany({
    where: {
      id: {
        in: createdRestaurantIds,
      },
    },
    select: {
      ownerId: true,
    },
  });

  await deleteTestOrderIfAvailable(prisma, orderId);
  await prisma.webhookEvent.deleteMany({
    where: {
      eventId: {
        startsWith: runPrefix,
      },
    },
  });
  await prisma.rider.deleteMany({
    where: {
      id: {
        in: createdRiderIds,
      },
    },
  });
  await prisma.restaurant.deleteMany({
    where: {
      id: {
        in: createdRestaurantIds,
      },
    },
  });

  createdUserIds.push(
    ...createdCustomerIds,
    ...riderRecords.map((rider) => rider.userId),
    ...restaurantRecords.map(
      (restaurant) => restaurant.ownerId
    )
  );

  await prisma.user.deleteMany({
    where: {
      id: {
        in: createdUserIds,
      },
    },
  });

  databaseCleaned = true;
}

async function cleanup() {
  if (workerProcess) {
    try {
      await stopProcess(workerProcess);
      workerStopped = true;
    } catch (error) {
      cleanupErrors.push('worker-stop');
    }
  }

  if (apiProcess) {
    try {
      await stopProcess(apiProcess);
      apiStopped = true;
    } catch (error) {
      cleanupErrors.push('api-stop');
    }
  }

  try {
    await cleanupQueue();
  } catch (error) {
    cleanupErrors.push('queue-cleanup');
  }

  try {
    await cleanupRedis();
  } catch (error) {
    cleanupErrors.push('redis-cleanup');
  }

  try {
    await cleanupDatabase();
  } catch (error) {
    cleanupErrors.push('database-cleanup');
  }

  try {
    await disconnectDatabase();
  } catch (error) {
    cleanupErrors.push('database-disconnect');
  }
}

async function main() {
  let passed = false;
  let result;

  try {
    apiProcess = spawnProcess('api', 'src/server.js');
    await waitForApiReady(apiProcess);

    workerProcess = spawnProcess(
      'worker',
      'src/workers/dispatch.worker.js'
    );
    await waitForWorkerReady(workerProcess);

    await createActors();
    await initializeLocations();
    const createdOrder = await createOrder();
    await createPayment(createdOrder.orderId, createdOrder.amount);
    await acceptOrder();
    await markReady();

    firstOffer = await waitForPendingOffer();
    const configuredTtlMs =
      firstOffer.expiresAt.getTime()
      - firstOffer.createdAt.getTime();
    const pendingBefore = await prisma.riderOffer.count({
      where: {
        riderId: firstOffer.riderId,
        status: 'PENDING',
      },
    });
    const dispatchJobsBefore = await countDispatchJobs();
    const duplicateExpiryJobCount =
      await addDuplicateExpiryJob(firstOffer.id);
    const expiryObserved = await waitForOfferExpired(
      firstOffer.id
    );
    const pendingAfter = await prisma.riderOffer.count({
      where: {
        riderId: firstOffer.riderId,
        status: 'PENDING',
      },
    });
    const expiredOfferAcceptance = await acceptOffer(
      firstOffer.riderId,
      firstOffer.id,
      actorResponse.riders.find(
        (rider) => rider.id === firstOffer.riderId
      ).token
    );
    nextOffer = await waitForPendingOffer(firstOffer.id);
    const dispatchJobsAfter = await countDispatchJobs();

    const nextRider = actorResponse.riders.find(
      (rider) => rider.id === nextOffer.riderId
    );
    const nextAcceptance = await acceptOffer(
      nextOffer.riderId,
      nextOffer.id,
      nextRider.token
    );
    const assignedOrder = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        riderId: true,
      },
    });
    const acceptedOffers = await prisma.riderOffer.findMany({
      where: {
        orderId,
        status: 'ACCEPTED',
      },
      select: {
        id: true,
        riderId: true,
      },
    });

    const expiredOfferCannotBeAccepted =
      expiredOfferAcceptance.status !== 200;
    const nextRiderDifferent =
      nextOffer.riderId !== firstOffer.riderId;
    const reservationReleasedExactlyOnce =
      pendingBefore === 1
      && pendingAfter === 0;
    const duplicateDispatchJobs =
      dispatchJobsAfter - dispatchJobsBefore;
    const noDuplicateBusinessEffects =
      acceptedOffers.length === 1
      && acceptedOffers[0].id === nextOffer.id
      && acceptedOffers[0].riderId === nextOffer.riderId
      && assignedOrder.riderId === nextOffer.riderId;

    passed =
      configuredTtlMs >= 29500
      && configuredTtlMs <= 30500
      && expiryObserved.elapsedMs >= 29000
      && duplicateExpiryJobCount === 1
      && expiredOfferCannotBeAccepted
      && reservationReleasedExactlyOnce
      && nextRiderDifferent
      && duplicateDispatchJobs === 1
      && nextAcceptance.status === 200
      && noDuplicateBusinessEffects;

    result = {
      passed,
      configuredTtlMs,
      actualElapsedMs:
        Number(expiryObserved.elapsedMs.toFixed(2)),
      expiredOfferStatus:
        expiryObserved.offer.status,
      expiredOfferAcceptanceStatus:
        expiredOfferAcceptance.status,
      duplicateExpiryJobCount,
      pendingBefore,
      pendingAfter,
      reservationReleasedExactlyOnce,
      firstRiderId: firstOffer.riderId,
      nextRiderId: nextOffer.riderId,
      nextRiderDifferent,
      dispatchJobsBefore,
      dispatchJobsAfter,
      duplicateDispatchJobs,
      nextAcceptanceStatus: nextAcceptance.status,
      noDuplicateBusinessEffects,
      standaloneWorker: {
        ready: workerOutput.includes('Dispatch worker ready.'),
        completedJob:
          workerOutput.includes('Dispatch worker completed.'),
      },
      cleanup: {
        databaseCleaned,
        redisCleaned,
        queueCleaned,
        apiStopped,
        workerStopped,
        errors: cleanupErrors,
      },
    };
  } catch (error) {
    result = {
      passed: false,
      error: error.message,
      cleanup: {
        databaseCleaned,
        redisCleaned,
        queueCleaned,
        apiStopped,
        workerStopped,
        errors: cleanupErrors,
      },
    };
  } finally {
    await cleanup();
  }

  if (result.cleanup) {
    result.cleanup.databaseCleaned = databaseCleaned;
    result.cleanup.redisCleaned = redisCleaned;
    result.cleanup.queueCleaned = queueCleaned;
    result.cleanup.apiStopped = apiStopped;
    result.cleanup.workerStopped = workerStopped;
    result.cleanup.errors = cleanupErrors;
  }

  console.log('OFFER_EXPIRY_TEST_RESULT');
  console.log(JSON.stringify(result, null, 2));

  if (!result.passed || cleanupErrors.length > 0) {
    process.exitCode = 1;
  }
}

main();

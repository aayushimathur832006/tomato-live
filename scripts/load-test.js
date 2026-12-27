const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');
const IORedis = require('ioredis');
const { Queue } = require('bullmq');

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

function parseInteger(value, fallback, minimum) {
  if (value === undefined || value === '') {
    return fallback;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(`Invalid load-test integer: ${value}`);
  }

  return parsed;
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === '') {
    return fallback;
  }

  return value === 'true';
}

const config = {
  mode: process.env.LOAD_MODE || 'benchmark',
  orders: parseInteger(process.env.LOAD_ORDERS, 200, 1),
  riders: parseInteger(process.env.LOAD_RIDERS, 100, 1),
  restaurants: parseInteger(
    process.env.LOAD_RESTAURANTS,
    1,
    1
  ),
  customers: parseInteger(process.env.LOAD_CUSTOMERS, 2, 1),
  riderCapacity: parseInteger(
    process.env.LOAD_RIDER_CAPACITY,
    2,
    1
  ),
  concurrentRequests: parseInteger(
    process.env.LOAD_CONCURRENT_REQUESTS,
    5,
    1
  ),
  locationUpdates: parseInteger(
    process.env.LOAD_LOCATION_UPDATES,
    100,
    1
  ),
  targetDurationMs: parseInteger(
    process.env.LOAD_TARGET_DURATION_MS,
    120000,
    1000
  ),
  apiPort: parseInteger(process.env.LOAD_API_PORT, 3100, 1),
  requestTimeoutMs: parseInteger(
    process.env.LOAD_REQUEST_TIMEOUT_MS,
    15000,
    100
  ),
  offerTimeoutMs: parseInteger(
    process.env.LOAD_OFFER_TIMEOUT_MS,
    45000,
    1000
  ),
  apiReadyTimeoutMs: parseInteger(
    process.env.LOAD_API_READY_TIMEOUT_MS,
    15000,
    100
  ),
  workerReadyTimeoutMs: parseInteger(
    process.env.LOAD_WORKER_READY_TIMEOUT_MS,
    15000,
    100
  ),
  rejectTest: parseBoolean(process.env.LOAD_REJECT_TEST, true),
  expiryTest: parseBoolean(process.env.LOAD_EXPIRY_TEST, true),
  concurrentAcceptTest: parseBoolean(
    process.env.LOAD_CONCURRENT_ACCEPT_TEST,
    true
  ),
  sustainedMaxOrders: parseInteger(
    process.env.LOAD_SUSTAINED_MAX_ORDERS,
    200,
    1
  ),
  sustainedOrderIntervalMs: parseInteger(
    process.env.LOAD_SUSTAINED_ORDER_INTERVAL_MS,
    3000,
    100
  ),
  sustainedLocationIntervalMs: parseInteger(
    process.env.LOAD_SUSTAINED_LOCATION_INTERVAL_MS,
    500,
    100
  ),
  sustainedLocationBatch: parseInteger(
    process.env.LOAD_SUSTAINED_LOCATION_BATCH,
    10,
    1
  ),
};

if (config.mode === 'sustained') {
  config.rejectTest = false;
  config.expiryTest = false;
  config.concurrentAcceptTest = false;
}

if (
  config.mode !== 'benchmark'
  && config.mode !== 'sustained'
) {
  throw new Error(
    'LOAD_MODE must be either "benchmark" or "sustained".'
  );
}

const baseUrl = `http://127.0.0.1:${config.apiPort}`;
const runId = crypto.randomUUID();
const runPrefix = `load-${runId}`;
const near = {
  lat: 23.2599,
  lng: 77.4126,
};

const metrics = {
  requestTimesMs: [],
  totalRequests: 0,
  successfulRequests: 0,
  failedRequests: 0,
  locationTimesMs: [],
  locationSuccessful: 0,
  locationFailed: 0,
  dispatchTimesMs: [],
  successfulAssignments: 0,
  failedOrExpiredOffers: 0,
  locationElapsedMs: 0,
  simulationStartMs: 0,
  simulationEndMs: 0,
  responseCategories: {},
  statusCounts: {},
  non2xxAttempts: [],
};

const createdOrderIds = [];
const createdEventIds = [];
const specialOrderIds = [];
const flowErrors = [];
const cleanupErrors = [];
const createdRiderIds = [];
const createdRestaurantIds = [];
const createdCustomerIds = [];

let apiProcess;
let workerProcess;
let apiOutput = '';
let workerOutput = '';
let actorResponse;
let redisPreflight;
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

function percentile(values, percentileValue) {
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.ceil(percentileValue * sorted.length) - 1;

  return sorted[Math.max(0, index)];
}

function average(values) {
  if (values.length === 0) {
    return 0;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function maximum(values) {
  return values.length === 0 ? 0 : Math.max(...values);
}

function classifyResponse(status, body, error) {
  if (status === 0) {
    if (
      error
      && (
        error.name === 'AbortError'
        || /timed out|timeout/i.test(error.message || '')
      )
    ) {
      return 'infrastructure_timeout';
    }

    return 'infrastructure_failure';
  }

  if (status === 409) {
    return 'expected_concurrency_conflict';
  }

  if (status === 410) {
    return 'expected_expired_offer';
  }

  if (status === 400) {
    return 'expected_validation_failure';
  }

  if (status === 401 || status === 403) {
    return 'expected_authorization_failure';
  }

  if (status === 404) {
    return 'expected_not_found';
  }

  if (status >= 500) {
    const message =
      body && body.error && body.error.message
        ? body.error.message
        : '';

    if (
      status === 503
      || status === 504
      || /temporarily unavailable|connection|timeout/i.test(message)
    ) {
      return 'infrastructure_failure';
    }

    if (
      /transaction|deadlock|write conflict|P2028|P2034|could not serialize|40001|serialization failure/i.test(message)
    ) {
      return 'retryable_database_transaction_failure';
    }

    return 'genuine_application_failure';
  }

  if (status >= 200 && status < 300) {
    return 'success';
  }

  return 'unexpected_http_failure';
}

function recordRequest(
  status,
  durationMs,
  kind,
  method,
  requestPath,
  body,
  error
) {
  metrics.totalRequests += 1;
  metrics.requestTimesMs.push(durationMs);
  metrics.statusCounts[String(status)] =
    (metrics.statusCounts[String(status)] || 0) + 1;

  const category = classifyResponse(status, body, error);
  metrics.responseCategories[category] =
    (metrics.responseCategories[category] || 0) + 1;

  if (status >= 200 && status < 300) {
    metrics.successfulRequests += 1;
  } else {
    metrics.failedRequests += 1;
  }

  if (kind === 'location') {
    metrics.locationTimesMs.push(durationMs);

    if (status >= 200 && status < 300) {
      metrics.locationSuccessful += 1;
    } else {
      metrics.locationFailed += 1;
    }
  }

  if (status < 200 || status >= 300) {
    const message =
      body && body.error && body.error.message
        ? body.error.message
        : error
          ? error.message
          : '';

    metrics.non2xxAttempts.push({
      method,
      path: requestPath,
      status,
      category,
      message,
    });
  }
}

function metricsSummary() {
  const elapsedSeconds =
    (metrics.simulationEndMs - metrics.simulationStartMs) / 1000;
  const locationSeconds = metrics.locationElapsedMs / 1000;

  return {
    totalRequests: metrics.totalRequests,
    successfulRequests: metrics.successfulRequests,
    failedRequests: metrics.failedRequests,
    requestsPerSecond:
      elapsedSeconds > 0
        ? Number((metrics.totalRequests / elapsedSeconds).toFixed(2))
        : 0,
    averageResponseTimeMs:
      Number(average(metrics.requestTimesMs).toFixed(2)),
    p95ResponseTimeMs:
      Number(percentile(metrics.requestTimesMs, 0.95).toFixed(2)),
    maximumResponseTimeMs:
      Number(maximum(metrics.requestTimesMs).toFixed(2)),
    dispatchJobProcessing: {
      count: metrics.dispatchTimesMs.length,
      averageMs:
        Number(average(metrics.dispatchTimesMs).toFixed(2)),
      p95Ms:
        Number(percentile(metrics.dispatchTimesMs, 0.95).toFixed(2)),
      maximumMs:
        Number(maximum(metrics.dispatchTimesMs).toFixed(2)),
    },
    successfulRiderAssignments:
      metrics.successfulAssignments,
    failedOrExpiredOffers:
      metrics.failedOrExpiredOffers,
    locationUpdates: {
      successful: metrics.locationSuccessful,
      failed: metrics.locationFailed,
      throughputPerSecond:
        locationSeconds > 0
          ? Number(
            (metrics.locationSuccessful / locationSeconds).toFixed(2)
          )
          : 0,
    },
    responseClassification: {
      statusCounts: metrics.statusCounts,
      categories: metrics.responseCategories,
      non2xxAttempts: metrics.non2xxAttempts,
    },
    actualDurationMs:
      Number(
        (metrics.simulationEndMs - metrics.simulationStartMs).toFixed(2)
      ),
  };
}

function spawnProcess(label, scriptFile, processEnv) {
  const child = spawn(
    process.execPath,
    [path.resolve(projectRoot, scriptFile)],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        ...processEnv,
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

  child.once('error', (error) => {
    errorOutput += error.message;
  });

  return {
    label,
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
        `API process exited before readiness: ${processHandle.getOutput()}`
      );
    }

    try {
      const response = await fetch(`${baseUrl}/api/health`);
      return response.status === 200;
    } catch (error) {
      return false;
    }
  }, config.apiReadyTimeoutMs, 'API readiness');
}

async function waitForWorkerReady(processHandle) {
  await waitForCondition(() => {
    if (processHandle.child.exitCode !== null) {
      throw new Error(
        `Worker process exited before readiness: ${processHandle.getOutput()}`
      );
    }

    return workerOutput.includes('Dispatch worker ready.');
  }, config.workerReadyTimeoutMs, 'worker readiness');
}

async function stopProcess(processHandle) {
  if (!processHandle || processHandle.child.exitCode !== null) {
    return true;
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

  return true;
}

async function apiRequest(method, requestPath, options = {}) {
  const start = performance.now();
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs || config.requestTimeoutMs
  );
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

  let status = 0;
  let responseBody = null;
  let error;

  try {
    const response = await fetch(`${baseUrl}${requestPath}`, {
      method,
      headers,
      body,
      signal: controller.signal,
    });

    status = response.status;
    const text = await response.text();

    if (text) {
      try {
        responseBody = JSON.parse(text);
      } catch (parseError) {
        responseBody = text;
      }
    }
  } catch (requestError) {
    error = requestError;
  } finally {
    clearTimeout(timeout);
  }

  const durationMs = performance.now() - start;
  recordRequest(
    status,
    durationMs,
    options.metricKind,
    method,
    requestPath,
    responseBody,
    error
  );

  return {
    status,
    body: responseBody,
    error,
  };
}

async function createActors() {
  const response = await apiRequest(
    'POST',
    '/api/eval/actors',
    {
      body: {
        riders: config.riders,
        restaurants: config.restaurants,
        customers: config.customers,
        near,
        rider_capacity: config.riderCapacity,
      },
    }
  );

  if (response.status !== 201) {
    throw new Error(
      `Evaluation actor creation failed with status ${response.status}.`
    );
  }

  if (
    !Array.isArray(response.body.riders)
    || !Array.isArray(response.body.restaurants)
    || !Array.isArray(response.body.customers)
  ) {
    throw new Error('Evaluation actor response structure is invalid.');
  }

  actorResponse = response.body;

  for (const rider of actorResponse.riders) {
    createdRiderIds.push(rider.id);
  }

  for (const restaurant of actorResponse.restaurants) {
    createdRestaurantIds.push(restaurant.id);
  }

  for (const customer of actorResponse.customers) {
    createdCustomerIds.push(customer.id);
  }

  return actorResponse;
}

async function runWithConcurrency(items, concurrency, worker) {
  let nextIndex = 0;
  const results = [];

  async function runner() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;

      if (index >= items.length) {
        return;
      }

      results.push(await worker(items[index], index));
    }
  }

  const runners = [];
  const runnerCount = Math.min(concurrency, items.length);

  for (let index = 0; index < runnerCount; index += 1) {
    runners.push(runner());
  }

  await Promise.all(runners);
  return results;
}

async function updateRiderLocations() {
  const updateCount = Math.min(
    config.locationUpdates,
    actorResponse.riders.length
  );
  const locationStart = performance.now();

  await runWithConcurrency(
    actorResponse.riders.slice(0, updateCount),
    config.concurrentRequests,
    async (rider, index) => {
      const response = await apiRequest(
        'POST',
        `/api/riders/${rider.id}/location`,
        {
          token: rider.token,
          metricKind: 'location',
          body: {
            latitude: near.lat + (index % 10) * 0.0001,
            longitude: near.lng + (index % 10) * 0.0001,
          },
        }
      );

      if (response.status !== 200) {
        flowErrors.push({
          phase: 'location',
          riderId: rider.id,
          status: response.status,
        });
      }
    }
  );

  metrics.locationElapsedMs = performance.now() - locationStart;
}

async function updateLocationBatch(riders, offset) {
  await runWithConcurrency(
    riders,
    config.concurrentRequests,
    async (rider, index) => {
      const response = await apiRequest(
        'POST',
        `/api/riders/${rider.id}/location`,
        {
          token: rider.token,
          metricKind: 'location',
          body: {
            latitude:
              near.lat + ((offset + index) % 10) * 0.0001,
            longitude:
              near.lng + ((offset + index) % 10) * 0.0001,
          },
        }
      );

      if (response.status !== 200) {
        flowErrors.push({
          phase: 'location',
          riderId: rider.id,
          status: response.status,
        });
      }
    }
  );
}

async function runSustainedLocationUpdates(endAt) {
  const locationStart = performance.now();
  let offset = 0;

  while (performance.now() < endAt) {
    const batchSize = Math.min(
      config.sustainedLocationBatch,
      actorResponse.riders.length
    );
    const batch = [];

    for (let index = 0; index < batchSize; index += 1) {
      batch.push(
        actorResponse.riders[
          (offset + index) % actorResponse.riders.length
        ]
      );
    }

    await updateLocationBatch(batch, offset);
    offset += batchSize;

    const remainingMs = endAt - performance.now();

    if (remainingMs > 0) {
      await sleep(
        Math.min(config.sustainedLocationIntervalMs, remainingMs)
      );
    }
  }

  metrics.locationElapsedMs = performance.now() - locationStart;
}

async function runSustainedOrderFlows(endAt) {
  let nextIndex = 0;
  let stopped = false;

  async function runner() {
    while (!stopped && performance.now() < endAt) {
      if (nextIndex >= config.sustainedMaxOrders) {
        stopped = true;
        return;
      }

      const index = nextIndex;
      nextIndex += 1;
      await runOrderFlow(index);

      const remainingMs = endAt - performance.now();

      if (remainingMs > 0) {
        await sleep(
          Math.min(config.sustainedOrderIntervalMs, remainingMs)
        );
      }
    }
  }

  const runners = [];
  const runnerCount = Math.min(
    config.concurrentRequests,
    config.sustainedMaxOrders
  );

  for (let index = 0; index < runnerCount; index += 1) {
    runners.push(runner());
  }

  await Promise.all(runners);
}

async function verifyRedisGeoPreflight() {
  const redis = new IORedis(environment.redisUrl);

  try {
    const geoResults = await redis.georadius(
      `${environment.redisKeyPrefix}rider:locations`,
      near.lng,
      near.lat,
      5,
      'km',
      'WITHDIST',
      'ASC'
    );
    const lastSeenValues = await redis.hmget(
      `${environment.redisKeyPrefix}rider:last-seen`,
      ...createdRiderIds
    );
    const onlineCount = lastSeenValues.filter((value) => {
      const timestamp = Number(value);
      return (
        Number.isFinite(timestamp)
        && Date.now() - timestamp <= 60000
      );
    }).length;

    redisPreflight = {
      geoRiderCount: geoResults.length,
      onlineRiderCount: onlineCount,
      expectedRiderCount: createdRiderIds.length,
    };

    if (
      geoResults.length < createdRiderIds.length
      || onlineCount !== createdRiderIds.length
    ) {
      throw new Error(
        'Redis GEO preflight did not find all created riders online.'
      );
    }
  } finally {
    await redis.quit();
  }
}

async function waitForPendingOffer(orderId, previousOfferId) {
  const startedAt = performance.now();

  while (performance.now() - startedAt < config.offerTimeoutMs) {
    const offer = await prisma.riderOffer.findFirst({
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
        expiresAt: true,
      },
    });

    if (offer) {
      return offer;
    }

    await sleep(100);
  }

  throw new Error(
    `Timed out waiting for pending offer for order ${orderId}.`
  );
}

function signatureFor(rawBody, timestamp) {
  return crypto
    .createHmac('sha256', environment.paymentWebhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
}

async function createPayment(orderId, amount, index) {
  const rawBody = JSON.stringify({
    id: `${runPrefix}-${index}`,
    type: 'payment.succeeded',
    data: {
      order_id: orderId,
      amount,
    },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signatureFor(rawBody, timestamp);

  createdEventIds.push(`${runPrefix}-${index}`);

  let response;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    response = await apiRequest(
      'POST',
      '/api/payments/webhook',
      {
        rawBody,
        headers: {
          'X-Signature': `t=${timestamp},v1=${signature}`,
        },
      }
    );

    if (response.status === 200) {
      break;
    }

    if (
      (response.status !== 500 && response.status !== 409)
      || attempt === 4
    ) {
      break;
    }

    await sleep(100 * (attempt + 1));
  }

  return response;
}

async function acceptOffer(riderId, offerId, riderToken) {
  return apiRequest(
    'POST',
    `/api/riders/${riderId}/offers/${offerId}/accept`,
    {
      token: riderToken,
    }
  );
}

async function acceptOfferWithRetry(riderId, offerId, riderToken) {
  let response;

  for (let attempt = 0; attempt < 10; attempt += 1) {
    response = await acceptOffer(riderId, offerId, riderToken);

    if (response.status === 200) {
      break;
    }

    const category = classifyResponse(
      response.status,
      response.body,
      response.error
    );

    if (
      category !== 'expected_concurrency_conflict'
      && category !== 'retryable_database_transaction_failure'
    ) {
      break;
    }

    if (attempt === 9) {
      break;
    }

    await sleep(100 * (attempt + 1));
  }

  return response;
}

async function runOrderFlow(index) {
  const customer =
    actorResponse.customers[index % actorResponse.customers.length];
  const restaurant =
    actorResponse.restaurants[
      index % actorResponse.restaurants.length
    ];

  try {
    const createBody = {
      restaurantId: restaurant.id,
      deliveryAddress: `Load test delivery ${runId} ${index}`,
      deliveryLatitude: near.lat,
      deliveryLongitude: near.lng,
      deliveryFee: 5,
      items: [{
        itemName: 'Load test item',
        quantity: 1,
        unitPrice: 100,
      }],
    };
    let createResponse;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      createResponse = await apiRequest(
        'POST',
        '/api/orders',
        {
          token: customer.token,
          headers: {
            'Idempotency-Key': `${runPrefix}-${index}`,
          },
          body: createBody,
        }
      );

      if (createResponse.status === 201 || createResponse.status === 200) {
        break;
      }

      if (createResponse.status !== 409 || attempt === 4) {
        break;
      }

      await sleep(100 * (attempt + 1));
    }

    if (createResponse.status !== 201) {
      throw new Error(
        `Order creation failed with status ${createResponse.status}.`
      );
    }

    const orderId = createResponse.body.order.id;
    const amount = Number(createResponse.body.order.total);
    createdOrderIds.push(orderId);

    const paymentResponse = await createPayment(
      orderId,
      amount,
      index
    );

    if (paymentResponse.status !== 200) {
      throw new Error(
        `Payment failed with status ${paymentResponse.status}.`
      );
    }

    let acceptResponse;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      acceptResponse = await apiRequest(
        'POST',
        `/api/orders/${orderId}/status`,
        {
          token: restaurant.token,
          body: { status: 'ACCEPTED' },
        }
      );

      if (acceptResponse.status === 200) {
        break;
      }

      if (acceptResponse.status !== 409 || attempt === 4) {
        break;
      }

      await sleep(100 * (attempt + 1));
    }

    if (acceptResponse.status !== 200) {
      throw new Error(
        `Restaurant acceptance failed with status ${acceptResponse.status}.`
      );
    }

    const readyStart = performance.now();
    let readyResponse;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      readyResponse = await apiRequest(
        'POST',
        `/api/orders/${orderId}/status`,
        {
          token: restaurant.token,
          body: { status: 'READY' },
        }
      );

      if (readyResponse.status === 200) {
        break;
      }

      if (readyResponse.status !== 409 || attempt === 4) {
        break;
      }

      await sleep(100 * (attempt + 1));
    }

    if (readyResponse.status !== 200) {
      throw new Error(
        `READY transition failed with status ${readyResponse.status}.`
      );
    }

    let offer = await waitForPendingOffer(orderId);
    metrics.dispatchTimesMs.push(performance.now() - readyStart);

    if (index === 0 && config.rejectTest) {
      specialOrderIds.push(orderId);
      const rejectStart = performance.now();
      const rejectResponse = await apiRequest(
        'POST',
        `/api/riders/${offer.riderId}/offers/${offer.id}/reject`,
        {
          token: actorResponse.riders.find(
            (rider) => rider.id === offer.riderId
          ).token,
        }
      );

      if (rejectResponse.status !== 200) {
        throw new Error(
          `Offer rejection failed with status ${rejectResponse.status}.`
        );
      }

      metrics.failedOrExpiredOffers += 1;
      offer = await waitForPendingOffer(orderId, offer.id);
      metrics.dispatchTimesMs.push(performance.now() - rejectStart);
    }

    if (index === 1 && config.expiryTest) {
      specialOrderIds.push(orderId);
      const expiryStart = performance.now();
      metrics.failedOrExpiredOffers += 1;
      offer = await waitForPendingOffer(orderId, offer.id);
      metrics.dispatchTimesMs.push(performance.now() - expiryStart);
    }

    const rider = actorResponse.riders.find(
      (item) => item.id === offer.riderId
    );

    if (!rider) {
      throw new Error('Pending offer references an unknown rider.');
    }

    if (index === 2 && config.concurrentAcceptTest) {
      let responses = await Promise.all([
        acceptOffer(offer.riderId, offer.id, rider.token),
        acceptOffer(offer.riderId, offer.id, rider.token),
      ]);
      let successful = responses.filter(
        (response) => response.status === 200
      );
      let failed = responses.filter(
        (response) => response.status !== 200
      );

      if (successful.length === 0 && failed.length === 2) {
        const retryResponse = await acceptOfferWithRetry(
          offer.riderId,
          offer.id,
          rider.token
        );

        if (retryResponse.status !== 200) {
          throw new Error(
            'Concurrent offer acceptance did not assign the order.'
          );
        }

        successful = [retryResponse];
        failed = responses;
      }

      if (successful.length !== 1 || failed.length < 1) {
        throw new Error(
          'Concurrent offer acceptance did not produce one success and one failure.'
        );
      }

      metrics.successfulAssignments += 1;
      metrics.failedOrExpiredOffers += failed.length;
    } else {
      const response = await acceptOfferWithRetry(
        offer.riderId,
        offer.id,
        rider.token
      );

      if (response.status !== 200) {
        throw new Error(
          `Offer acceptance failed with status ${response.status}.`
        );
      }

      metrics.successfulAssignments += 1;
    }
  } catch (error) {
    flowErrors.push({
      phase: 'order',
      index,
      message: error.message,
    });
  }
}

async function runOrderFlows() {
  await runWithConcurrency(
    Array.from({ length: config.orders }, (_, index) => index),
    config.concurrentRequests,
    runOrderFlow
  );
}

async function runSustainedWork() {
  const endAt = performance.now() + config.targetDurationMs;

  await Promise.all([
    runSustainedOrderFlows(endAt),
    runSustainedLocationUpdates(endAt),
  ]);
}

async function runInvariants() {
  const assignedOrders = await prisma.order.findMany({
    where: {
      id: {
        in: createdOrderIds,
      },
      riderId: {
        not: null,
      },
    },
    select: {
      id: true,
      riderId: true,
      rider: {
        select: {
          id: true,
        },
      },
    },
  });

  const acceptedOffers = await prisma.riderOffer.findMany({
    where: {
      orderId: {
        in: createdOrderIds,
      },
      status: 'ACCEPTED',
    },
    select: {
      id: true,
      orderId: true,
      riderId: true,
      expiresAt: true,
      updatedAt: true,
      order: {
        select: {
          id: true,
        },
      },
      rider: {
        select: {
          id: true,
        },
      },
    },
  });

  const idempotencyRecords = await prisma.idempotencyKey.findMany({
    where: {
      orderId: {
        in: createdOrderIds,
      },
    },
    select: {
      orderId: true,
      key: true,
    },
  });

  const riders = await prisma.rider.findMany({
    where: {
      id: {
        in: createdRiderIds,
      },
    },
    select: {
      id: true,
      deliveryCapacity: true,
      orders: {
        where: {
          status: {
            in: ['READY', 'PICKED_UP'],
          },
        },
        select: {
          id: true,
        },
      },
    },
  });

  const acceptedByOrder = new Map();

  for (const offer of acceptedOffers) {
    const existing = acceptedByOrder.get(offer.orderId) || [];
    existing.push(offer);
    acceptedByOrder.set(offer.orderId, existing);
  }

  const assignedOrderIds = new Set(
    assignedOrders.map((order) => order.id)
  );
  const acceptedOrderIds = new Set(
    acceptedOffers.map((offer) => offer.orderId)
  );
  const idempotencyOrderIds = new Set(
    idempotencyRecords.map((record) => record.orderId)
  );
  const invalidReferenceCount = acceptedOffers.filter(
    (offer) => !offer.order || !offer.rider
  ).length;
  const ordersAssignedMoreThanOneRider = Array.from(
    acceptedByOrder.entries()
  ).filter((entry) => entry[1].length > 1).length;
  const assignmentsWithoutAcceptedOffer = assignedOrders.filter(
    (order) => !acceptedOrderIds.has(order.id)
  ).length;
  const acceptedOffersWithoutAssignment = acceptedOffers.filter(
    (offer) => !assignedOrderIds.has(offer.orderId)
  ).length;
  const invalidCapacityCount = riders.filter(
    (rider) => rider.orders.length > rider.deliveryCapacity
  ).length;
  const maxRiderActiveOrders = riders.reduce(
    (maximumValue, rider) =>
      Math.max(maximumValue, rider.orders.length),
    0
  );
  const maxAcceptedOffersPerOrder = Array.from(
    acceptedByOrder.values()
  ).reduce(
    (maximumValue, offers) =>
      Math.max(maximumValue, offers.length),
    0
  );
  const specialOrderAcceptedCounts = specialOrderIds.map((orderId) => ({
    orderId,
    acceptedOffers: acceptedByOrder.get(orderId)?.length || 0,
  }));
  const specialOrderDuplicateCount =
    specialOrderAcceptedCounts.filter(
      (entry) => entry.acceptedOffers > 1
    ).length;
  const assignmentMismatchCount = assignedOrders.filter((order) => {
    const offers = acceptedByOrder.get(order.id) || [];
    return (
      offers.length !== 1
      || offers[0].riderId !== order.riderId
    );
  }).length;
  const expiredOfferAcceptedCount = acceptedOffers.filter(
    (offer) => offer.updatedAt > offer.expiresAt
  ).length;
  const missingIdempotencyCount = createdOrderIds.filter(
    (orderId) => !idempotencyOrderIds.has(orderId)
  ).length;
  const duplicateIdempotencyOrderCount =
    idempotencyRecords.length - idempotencyOrderIds.size;
  const invalidIdempotencyKeyCount = idempotencyRecords.filter(
    (record) => !record.key.startsWith(runPrefix)
  ).length;

  const expectedOrders =
    config.mode === 'benchmark'
      ? config.orders
      : createdOrderIds.length;
  const passed =
    expectedOrders > 0
    && createdOrderIds.length === expectedOrders
    && assignedOrders.length === expectedOrders
    && acceptedOffers.length === expectedOrders
    && metrics.successfulAssignments === expectedOrders
    && assignedOrders.length === metrics.successfulAssignments
    && acceptedOffers.length === metrics.successfulAssignments
    && invalidReferenceCount === 0
    && ordersAssignedMoreThanOneRider === 0
    && assignmentsWithoutAcceptedOffer === 0
    && acceptedOffersWithoutAssignment === 0
    && invalidCapacityCount === 0
    && specialOrderDuplicateCount === 0
    && assignmentMismatchCount === 0
    && expiredOfferAcceptedCount === 0
    && missingIdempotencyCount === 0
    && duplicateIdempotencyOrderCount === 0
    && invalidIdempotencyKeyCount === 0;

  return {
    passed,
    createdOrders: createdOrderIds.length,
    assignedOrders: assignedOrders.length,
    acceptedOffers: acceptedOffers.length,
    successfulAssignments:
      metrics.successfulAssignments,
    invalidReferenceCount,
    ordersAssignedMoreThanOneRider,
    assignmentsWithoutAcceptedOffer,
    acceptedOffersWithoutAssignment,
    invalidCapacityCount,
    maxRiderActiveOrders,
    maxAcceptedOffersPerOrder,
    specialOrderAcceptedCounts,
    assignmentMismatchCount,
    expiredOfferAcceptedCount,
    idempotencyRecordCount: idempotencyRecords.length,
    missingIdempotencyCount,
    duplicateIdempotencyOrderCount,
    invalidIdempotencyKeyCount,
    duplicateReservationReleaseCount:
      specialOrderDuplicateCount,
  };
}

async function cleanupQueue() {
  const offerIds = await prisma.riderOffer.findMany({
    where: {
      orderId: {
        in: createdOrderIds,
      },
    },
    select: {
      id: true,
    },
  });
  const offerIdSet = new Set(
    offerIds.map((offer) => offer.id)
  );
  const orderIdSet = new Set(createdOrderIds);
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
      const matchesOrder =
        job.data && orderIdSet.has(job.data.orderId);
      const matchesOffer =
        job.data && offerIdSet.has(job.data.offerId);

      if (matchesOrder || matchesOffer) {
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

  await prisma.order.deleteMany({
    where: {
      id: {
        in: createdOrderIds,
      },
    },
  });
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

  const userIds = [
    ...createdCustomerIds,
    ...riderRecords.map((rider) => rider.userId),
    ...restaurantRecords.map(
      (restaurant) => restaurant.ownerId
    ),
  ];

  await prisma.user.deleteMany({
    where: {
      id: {
        in: userIds,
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
  let invariants;
  let loadFailed = false;

  try {
    apiProcess = spawnProcess(
      'api',
      'src/server.js',
      {
        NODE_ENV: 'test',
        PORT: String(config.apiPort),
        ENABLE_EVAL_ACTORS: 'true',
      }
    );
    await waitForApiReady(apiProcess);

    workerProcess = spawnProcess(
      'worker',
      'src/workers/dispatch.worker.js',
      {
        NODE_ENV: 'test',
      }
    );
    await waitForWorkerReady(workerProcess);

    await createActors();
    await updateRiderLocations();
    await verifyRedisGeoPreflight();
    metrics.simulationStartMs = performance.now();
    if (config.mode === 'sustained') {
      await runSustainedWork();
    } else {
      await runOrderFlows();
    }
    metrics.simulationEndMs = performance.now();

    invariants = await runInvariants();

    if (
      flowErrors.length > 0
      || !invariants.passed
      || (
        config.mode === 'benchmark'
        && metrics.successfulAssignments !== config.orders
      )
    ) {
      loadFailed = true;
    }
  } catch (error) {
    loadFailed = true;
    flowErrors.push({
      phase: 'simulation',
      message: error.message,
    });
  } finally {
    await cleanup();
  }

  const result = {
    configuration: {
      mode: config.mode,
      orders: config.orders,
      riders: config.riders,
      restaurants: config.restaurants,
      customers: config.customers,
      riderCapacity: config.riderCapacity,
      concurrentRequests: config.concurrentRequests,
      locationUpdates: config.locationUpdates,
      targetDurationMs: config.targetDurationMs,
      near,
      rejectTest: config.rejectTest,
      expiryTest: config.expiryTest,
      concurrentAcceptTest: config.concurrentAcceptTest,
      apiPort: config.apiPort,
      sustainedMaxOrders: config.sustainedMaxOrders,
      sustainedOrderIntervalMs:
        config.sustainedOrderIntervalMs,
      sustainedLocationIntervalMs:
        config.sustainedLocationIntervalMs,
      sustainedLocationBatch:
        config.sustainedLocationBatch,
    },
    metrics: metricsSummary(),
    concurrencySafety: invariants || {
      passed: false,
      error: 'Invariants were not completed.',
    },
    standaloneWorker: {
      verified:
        workerOutput.includes('Dispatch worker ready.')
        && workerOutput.includes('Dispatch worker completed.'),
      ready: workerOutput.includes('Dispatch worker ready.'),
      completedJob:
        workerOutput.includes('Dispatch worker completed.'),
      output: workerOutput
        .split('\n')
        .filter((line) => line.trim())
        .slice(-30),
    },
    redisPreflight,
    cleanup: {
      databaseCleaned,
      redisCleaned,
      queueCleaned,
      apiStopped,
      workerStopped,
      errors: cleanupErrors,
    },
    flowErrors,
    passed:
      !loadFailed
      && cleanupErrors.length === 0
      && invariants
      && invariants.passed,
  };

  console.log('LOAD_TEST_RESULT');
  console.log(JSON.stringify(result, null, 2));

  if (!result.passed) {
    process.exitCode = 1;
  }
}

main();

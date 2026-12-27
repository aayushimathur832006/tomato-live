const path = require('path');
const dotenv = require('dotenv');

const envFilePath = path.resolve(__dirname, '../../.env');
const testEnvFilePath = path.resolve(__dirname, '../../.env.test');
let environmentLoaded = false;

function loadEnvironment() {
  if (environmentLoaded) {
    return;
  }

  if (process.env.NODE_ENV === 'test') {
    const testResult = dotenv.config({
      path: testEnvFilePath,
      override: true,
    });

    if (testResult.error) {
      throw new Error(
        '.env.test is required when NODE_ENV=test.'
      );
    }

    if (
      !testResult.parsed
      || !testResult.parsed.DATABASE_URL
    ) {
      throw new Error(
        'DATABASE_URL is required in .env.test when NODE_ENV=test.'
      );
    }
  } else {
    const result = dotenv.config({
      path: envFilePath,
      override: false,
    });

    if (result.error && result.error.code !== 'ENOENT') {
      throw result.error;
    }
  }

  environmentLoaded = true;
}

function parsePort(value) {
  const port = Number(value);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  return port;
}

function parseGeminiTimeout(value) {
  const timeout = Number(value || 10000);

  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 120000) {
    throw new Error(
      'GEMINI_TIMEOUT_MS must be an integer between 100 and 120000.'
    );
  }

  return timeout;
}

function parsePositiveInteger(value, fallback, name) {
  const parsed = Number(value === undefined ? fallback : value);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }

  return parsed;
}

function getEnvironment() {
  loadEnvironment();

  return {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parsePort(process.env.PORT || 3000),
    appName: process.env.APP_NAME || 'tomato-live',
    corsOrigin: process.env.CORS_ORIGIN || '*',
    databaseUrl: process.env.DATABASE_URL,
    jwtSecret: process.env.JWT_SECRET,
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1h',
    paymentWebhookSecret: process.env.PAYMENT_WEBHOOK_SECRET,
    redisUrl: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
    redisKeyPrefix: process.env.REDIS_KEY_PREFIX || 'tomato-live:',
    redisConnectTimeout: Number(process.env.REDIS_CONNECT_TIMEOUT || 10000),
    redisMaxRetries: Number(process.env.REDIS_MAX_RETRIES || 1),
    geminiApiKey: process.env.GEMINI_API_KEY || null,
    geminiModel:
      process.env.GEMINI_MODEL || 'gemini-2.0-flash',
    geminiTimeoutMs: parseGeminiTimeout(
      process.env.GEMINI_TIMEOUT_MS
    ),
    enableEvalActors:
      process.env.ENABLE_EVAL_ACTORS === 'true',
    rateLimitEnabled:
      process.env.RATE_LIMIT_ENABLED === undefined
        ? process.env.NODE_ENV !== 'test'
        : process.env.RATE_LIMIT_ENABLED === 'true',
    rateLimits: {
      general: {
        max: parsePositiveInteger(
          process.env.RATE_LIMIT_GENERAL_MAX,
          300,
          'RATE_LIMIT_GENERAL_MAX'
        ),
        windowMs: parsePositiveInteger(
          process.env.RATE_LIMIT_GENERAL_WINDOW_MS,
          60000,
          'RATE_LIMIT_GENERAL_WINDOW_MS'
        ),
      },
      auth: {
        max: parsePositiveInteger(
          process.env.RATE_LIMIT_AUTH_MAX,
          10,
          'RATE_LIMIT_AUTH_MAX'
        ),
        windowMs: parsePositiveInteger(
          process.env.RATE_LIMIT_AUTH_WINDOW_MS,
          900000,
          'RATE_LIMIT_AUTH_WINDOW_MS'
        ),
      },
      order: {
        max: parsePositiveInteger(
          process.env.RATE_LIMIT_ORDER_MAX,
          30,
          'RATE_LIMIT_ORDER_MAX'
        ),
        windowMs: parsePositiveInteger(
          process.env.RATE_LIMIT_ORDER_WINDOW_MS,
          60000,
          'RATE_LIMIT_ORDER_WINDOW_MS'
        ),
      },
      location: {
        max: parsePositiveInteger(
          process.env.RATE_LIMIT_LOCATION_MAX,
          120,
          'RATE_LIMIT_LOCATION_MAX'
        ),
        windowMs: parsePositiveInteger(
          process.env.RATE_LIMIT_LOCATION_WINDOW_MS,
          60000,
          'RATE_LIMIT_LOCATION_WINDOW_MS'
        ),
      },
      support: {
        max: parsePositiveInteger(
          process.env.RATE_LIMIT_SUPPORT_MAX,
          20,
          'RATE_LIMIT_SUPPORT_MAX'
        ),
        windowMs: parsePositiveInteger(
          process.env.RATE_LIMIT_SUPPORT_WINDOW_MS,
          60000,
          'RATE_LIMIT_SUPPORT_WINDOW_MS'
        ),
      },
      payment: {
        max: parsePositiveInteger(
          process.env.RATE_LIMIT_PAYMENT_MAX,
          100,
          'RATE_LIMIT_PAYMENT_MAX'
        ),
        windowMs: parsePositiveInteger(
          process.env.RATE_LIMIT_PAYMENT_WINDOW_MS,
          60000,
          'RATE_LIMIT_PAYMENT_WINDOW_MS'
        ),
      },
    },
  };
}

module.exports = {
  getEnvironment,
  loadEnvironment,
};

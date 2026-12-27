const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const TEST_ENV_PATH = path.resolve(__dirname, '../.env.test');
const APPROVED_HOST = '127.0.0.1';
const APPROVED_PORT = '5432';
const APPROVED_DATABASE = 'tomato_live_test';

function safetyError(reason) {
  return new Error(
    `Test database safety validation failed: ${reason}`
  );
}

function validateTestDatabaseUrl(databaseUrl) {
  if (typeof databaseUrl !== 'string' || databaseUrl.length === 0) {
    throw safetyError('DATABASE_URL is missing.');
  }

  let parsed;

  try {
    parsed = new URL(databaseUrl);
  } catch (error) {
    throw safetyError('DATABASE_URL is invalid.');
  }

  if (
    parsed.protocol !== 'postgresql:'
    || parsed.hostname !== APPROVED_HOST
    || parsed.port !== APPROVED_PORT
    || parsed.pathname.slice(1) !== APPROVED_DATABASE
  ) {
    throw safetyError(
      'only 127.0.0.1:5432/tomato_live_test is approved.'
    );
  }

  return true;
}

function loadTestEnvironment(testEnvPath = TEST_ENV_PATH) {
  let parsed;

  try {
    parsed = dotenv.parse(fs.readFileSync(testEnvPath, 'utf8'));
  } catch (error) {
    throw safetyError('.env.test is required and readable.');
  }

  if (!parsed.DATABASE_URL) {
    throw safetyError('.env.test must contain DATABASE_URL.');
  }

  for (const [name, value] of Object.entries(parsed)) {
    process.env[name] = value;
  }

  validateTestDatabaseUrl(process.env.DATABASE_URL);
  return parsed;
}

function runWithTestDatabaseSafety(databaseUrl, operation) {
  validateTestDatabaseUrl(databaseUrl);
  return operation();
}

module.exports = {
  APPROVED_HOST,
  APPROVED_PORT,
  APPROVED_DATABASE,
  validateTestDatabaseUrl,
  loadTestEnvironment,
  runWithTestDatabaseSafety,
};

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-only-secret-change-in-production';

const app = require('../src/app');
const { prisma, disconnectDatabase } = require('../src/config/database');
const authorizeRoles = require('../src/middleware/authorize.middleware');

function request(baseUrl, path, options = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
  });
}

test('authentication APIs and role authorization', async (t) => {
  const server = app.listen(0);

  await new Promise((resolve) => {
    server.once('listening', resolve);
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const email = `auth-test-${Date.now()}-${process.pid}@example.com`;
  let accessToken;

  t.after(async () => {
    await prisma.user.deleteMany({ where: { email } });
    await disconnectDatabase();

    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  });

  await t.test('registers a customer without exposing password data', async () => {
    const response = await request(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Auth Test Customer',
        email,
        password: 'secure-password',
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 201);
    assert.equal(body.user.email, email);
    assert.equal(body.user.role, 'CUSTOMER');
    assert.equal('passwordHash' in body.user, false);
    assert.equal('password' in body.user, false);
    assert.ok(body.accessToken);
    accessToken = body.accessToken;
  });

  await t.test('logs in with valid credentials', async () => {
    const response = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email,
        password: 'secure-password',
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.user.email, email);
    assert.equal('passwordHash' in body.user, false);
    assert.ok(body.accessToken);
  });

  await t.test('rejects invalid credentials', async () => {
    const response = await request(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email,
        password: 'incorrect-password',
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 401);
    assert.equal(body.error.message, 'Invalid email or password.');
  });

  await t.test('returns the authenticated customer from /me', async () => {
    const response = await request(baseUrl, '/api/auth/me', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.user.email, email);
    assert.equal('passwordHash' in body.user, false);
  });

  await t.test('rejects a missing token', async () => {
    const response = await request(baseUrl, '/api/auth/me');
    const body = await response.json();

    assert.equal(response.status, 401);
    assert.equal(body.error.message, 'Authentication token is required.');
  });

  await t.test('rejects an invalid token', async () => {
    const response = await request(baseUrl, '/api/auth/me', {
      headers: { authorization: 'Bearer invalid-token' },
    });
    const body = await response.json();

    assert.equal(response.status, 401);
    assert.equal(body.error.message, 'Invalid or expired access token.');
  });

  await t.test('authorizes restaurant owners through the RESTAURANT alias', () => {
    let nextCalled = false;

    authorizeRoles('RESTAURANT')(
      { user: { role: 'RESTAURANT_OWNER' } },
      {},
      () => {
        nextCalled = true;
      }
    );

    assert.equal(nextCalled, true);
  });

  await t.test('denies a role that is not authorized', () => {
    let receivedError;

    authorizeRoles('ADMIN')(
      { user: { role: 'CUSTOMER' } },
      {},
      (error) => {
        receivedError = error;
      }
    );

    assert.equal(receivedError.statusCode, 403);
  });
});

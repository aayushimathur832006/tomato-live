const test = require('node:test');
const assert = require('node:assert/strict');

const app = require('../src/app');

test('GET /api/health returns a healthy response', async (t) => {
  const server = app.listen(0);

  t.after(() => {
    server.close();
  });

  await new Promise((resolve) => {
    server.once('listening', resolve);
  });

  const address = server.address();
  const response = await fetch(
    `http://127.0.0.1:${address.port}/api/health`
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.service, 'tomato-live');
  assert.ok(body.timestamp);
});

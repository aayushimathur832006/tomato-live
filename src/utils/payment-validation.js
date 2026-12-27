const HttpError = require('./http-error');

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseWebhookPayload(rawBody) {
  if (!Buffer.isBuffer(rawBody)) {
    throw new HttpError(400, 'Webhook body must be raw JSON.');
  }

  let payload;

  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch (error) {
    throw new HttpError(400, 'Webhook body must be valid JSON.');
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    typeof payload.id !== 'string' ||
    payload.id.length < 1 ||
    payload.id.length > 255 ||
    payload.type !== 'payment.succeeded' ||
    !payload.data ||
    typeof payload.data !== 'object' ||
    Array.isArray(payload.data) ||
    typeof payload.data.order_id !== 'string' ||
    !UUID_PATTERN.test(payload.data.order_id) ||
    typeof payload.data.amount !== 'number' ||
    !Number.isFinite(payload.data.amount) ||
    payload.data.amount < 0
  ) {
    throw new HttpError(400, 'Webhook payload is invalid.');
  }

  return {
    eventId: payload.id,
    orderId: payload.data.order_id,
    amount: payload.data.amount,
  };
}

module.exports = {
  parseWebhookPayload,
};

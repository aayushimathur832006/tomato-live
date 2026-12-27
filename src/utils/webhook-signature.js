const crypto = require('crypto');

const HttpError = require('./http-error');

const TIMESTAMP_TOLERANCE_SECONDS = 300;

function parseSignatureHeader(header) {
  if (typeof header !== 'string') {
    throw new HttpError(401, 'Invalid webhook signature.');
  }

  const values = {};

  for (const part of header.split(',')) {
    const match = part.match(/^([a-z][a-z0-9]*)=([0-9a-z]+)$/i);

    if (!match) {
      throw new HttpError(401, 'Invalid webhook signature.');
    }

    values[match[1].toLowerCase()] = match[2];
  }

  if (
    !values.t ||
    !/^\d+$/.test(values.t) ||
    !values.v1 ||
    !/^[0-9a-f]{64}$/i.test(values.v1)
  ) {
    throw new HttpError(401, 'Invalid webhook signature.');
  }

  return {
    timestamp: values.t,
    signature: values.v1.toLowerCase(),
  };
}

function verifyWebhookSignature(rawBody, header, secret) {
  if (!secret) {
    throw new HttpError(500, 'PAYMENT_WEBHOOK_SECRET is not configured.');
  }

  if (!Buffer.isBuffer(rawBody)) {
    throw new HttpError(400, 'Webhook body must be raw JSON.');
  }

  const { timestamp, signature } = parseSignatureHeader(header);
  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor(Date.now() / 1000);

  if (
    !Number.isSafeInteger(timestampSeconds) ||
    Math.abs(nowSeconds - timestampSeconds) > TIMESTAMP_TOLERANCE_SECONDS
  ) {
    throw new HttpError(401, 'Webhook timestamp is expired.');
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody.toString('utf8')}`)
    .digest('hex');

  const expectedBuffer = Buffer.from(expected, 'hex');
  const providedBuffer = Buffer.from(signature, 'hex');

  if (
    expectedBuffer.length !== providedBuffer.length ||
    !crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  ) {
    throw new HttpError(401, 'Invalid webhook signature.');
  }

  return true;
}

module.exports = {
  verifyWebhookSignature,
};

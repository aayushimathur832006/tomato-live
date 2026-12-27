const { getEnvironment } = require('../config/environment');
const paymentService = require('../services/payment.service');
const {
  parseWebhookPayload,
} = require('../utils/payment-validation');
const {
  verifyWebhookSignature,
} = require('../utils/webhook-signature');

async function webhook(request, response, next) {
  try {
    const environment = getEnvironment();

    verifyWebhookSignature(
      request.body,
      request.headers['x-signature'],
      environment.paymentWebhookSecret
    );

    const payload = parseWebhookPayload(request.body);
    const result = await paymentService.processWebhook(payload);

    return response.status(200).json({
      received: true,
      duplicate: result.duplicate,
      eventId: result.eventId,
      orderId: result.orderId,
      status: result.status,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  webhook,
};

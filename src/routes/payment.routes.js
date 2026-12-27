const express = require('express');

const paymentController = require('../controllers/payment.controller');
const { createRateLimiter, ipKey } =
  require('../middleware/rate-limit.middleware');
const { getEnvironment } = require('../config/environment');

const router = express.Router();
const paymentLimit = getEnvironment().rateLimits.payment;
const paymentLimiter = createRateLimiter({
  policy: 'payment-webhook',
  limit: paymentLimit.max,
  windowMs: paymentLimit.windowMs,
  keyGenerator: ipKey,
});

router.post('/webhook', paymentLimiter, paymentController.webhook);

module.exports = router;

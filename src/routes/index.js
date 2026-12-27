const express = require('express');

const healthRoutes = require('./health.routes');
const authRoutes = require('./auth.routes');
const orderRoutes = require('./order.routes');
const paymentRoutes = require('./payment.routes');
const riderRoutes = require('./rider.routes');
const supportRoutes = require('./support.routes');
const evaluationRoutes = require('./evaluation.routes');
const { createRateLimiter, ipKey } =
  require('../middleware/rate-limit.middleware');
const { getEnvironment } = require('../config/environment');

const router = express.Router();
const generalLimit = getEnvironment().rateLimits.general;
const generalLimiter = createRateLimiter({
  policy: 'general',
  limit: generalLimit.max,
  windowMs: generalLimit.windowMs,
  keyGenerator: ipKey,
});

router.use('/health', healthRoutes);
router.use(generalLimiter);
router.use('/auth', authRoutes);
router.use('/orders', orderRoutes);
router.use('/payments', paymentRoutes);
router.use('/riders', riderRoutes);
router.use('/support', supportRoutes);
router.use('/eval', evaluationRoutes);

module.exports = router;

const express = require('express');

const supportController = require('../controllers/support.controller');
const authenticate = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/authorize.middleware');
const { createRateLimiter, userKey } =
  require('../middleware/rate-limit.middleware');
const { getEnvironment } = require('../config/environment');

const router = express.Router();
const supportLimit = getEnvironment().rateLimits.support;
const supportLimiter = createRateLimiter({
  policy: 'support',
  limit: supportLimit.max,
  windowMs: supportLimit.windowMs,
  keyGenerator: userKey,
});

router.post(
  '/ask',
  authenticate,
  authorizeRoles('CUSTOMER'),
  supportLimiter,
  supportController.ask
);

module.exports = router;

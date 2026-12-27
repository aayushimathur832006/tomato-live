const express = require('express');

const authController = require('../controllers/auth.controller');
const authenticate = require('../middleware/auth.middleware');
const { createRateLimiter, ipKey } =
  require('../middleware/rate-limit.middleware');
const { getEnvironment } = require('../config/environment');

const router = express.Router();
const authLimit = getEnvironment().rateLimits.auth;
const authLimiter = createRateLimiter({
  policy: 'auth',
  limit: authLimit.max,
  windowMs: authLimit.windowMs,
  keyGenerator: ipKey,
});

router.post('/register', authLimiter, authController.register);
router.post('/login', authLimiter, authController.login);
router.get('/me', authenticate, authController.me);

module.exports = router;

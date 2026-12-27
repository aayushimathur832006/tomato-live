const express = require('express');

const orderController = require('../controllers/order.controller');
const authenticate = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/authorize.middleware');
const { createRateLimiter, userKey } =
  require('../middleware/rate-limit.middleware');
const { getEnvironment } = require('../config/environment');

const router = express.Router();
const orderLimit = getEnvironment().rateLimits.order;
const orderLimiter = createRateLimiter({
  policy: 'order-create',
  limit: orderLimit.max,
  windowMs: orderLimit.windowMs,
  keyGenerator: userKey,
});

router.post(
  '/',
  authenticate,
  authorizeRoles('CUSTOMER'),
  orderLimiter,
  orderController.create
);

router.get(
  '/:id/track',
  authenticate,
  authorizeRoles('CUSTOMER', 'RESTAURANT_OWNER', 'RIDER', 'ADMIN'),
  orderController.track
);

router.get(
  '/:id',
  authenticate,
  authorizeRoles('CUSTOMER', 'RESTAURANT_OWNER', 'RIDER', 'ADMIN'),
  orderController.getById
);

router.post(
  '/:id/status',
  authenticate,
  authorizeRoles('CUSTOMER', 'RESTAURANT_OWNER', 'RIDER', 'ADMIN'),
  orderController.transitionStatus
);

module.exports = router;

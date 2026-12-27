const express = require('express');

const riderController = require('../controllers/rider.controller');
const riderOfferController = require('../controllers/rider-offer.controller');
const authenticate = require('../middleware/auth.middleware');
const authorizeRoles = require('../middleware/authorize.middleware');
const { createRateLimiter, userKey } =
  require('../middleware/rate-limit.middleware');
const { getEnvironment } = require('../config/environment');

const router = express.Router();
const locationLimit = getEnvironment().rateLimits.location;
const locationLimiter = createRateLimiter({
  policy: 'rider-location',
  limit: locationLimit.max,
  windowMs: locationLimit.windowMs,
  keyGenerator: userKey,
});

router.post(
  '/:id/location',
  authenticate,
  authorizeRoles('RIDER', 'ADMIN'),
  locationLimiter,
  riderController.updateLocation
);

router.get(
  '/:id/offers',
  authenticate,
  authorizeRoles('RIDER', 'ADMIN'),
  riderOfferController.getOffers
);

router.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  authorizeRoles('RIDER', 'ADMIN'),
  riderOfferController.acceptOffer
);

router.post(
  '/:id/offers/:offerId/reject',
  authenticate,
  authorizeRoles('RIDER', 'ADMIN'),
  riderOfferController.rejectOffer
);

module.exports = router;

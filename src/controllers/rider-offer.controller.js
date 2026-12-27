const dispatchService = require('../services/dispatch.service');
const {
  validateUuid,
} = require('../utils/location-validation');

async function getOffers(request, response, next) {
  try {
    const riderId = validateUuid(request.params.id, 'Rider id');
    const offers = await dispatchService.getRiderOffers(
      riderId,
      request.user
    );

    return response.status(200).json({
      offers: offers.map((offer) => ({
        offer_id: offer.id,
        order_id: offer.orderId,
      })),
    });
  } catch (error) {
    return next(error);
  }
}

async function acceptOffer(request, response, next) {
  try {
    const riderId = validateUuid(request.params.id, 'Rider id');
    const offerId = validateUuid(request.params.offerId, 'Offer id');
    const result = await dispatchService.acceptOffer(
      riderId,
      offerId,
      request.user,
      new Date()
    );

    return response.status(200).json({ offer: result });
  } catch (error) {
    return next(error);
  }
}

async function rejectOffer(request, response, next) {
  try {
    const riderId = validateUuid(request.params.id, 'Rider id');
    const offerId = validateUuid(request.params.offerId, 'Offer id');
    const result = await dispatchService.rejectOffer(
      riderId,
      offerId,
      request.user,
      new Date()
    );

    return response.status(200).json({ offer: result });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getOffers,
  acceptOffer,
  rejectOffer,
};

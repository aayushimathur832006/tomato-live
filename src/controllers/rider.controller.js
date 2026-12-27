const riderLocationService = require('../services/rider-location.service');
const {
  validateUuid,
  validateCoordinates,
} = require('../utils/location-validation');

async function updateLocation(request, response, next) {
  try {
    const riderId = validateUuid(request.params.id, 'Rider id');
    const coordinates = validateCoordinates(request.body);
    const location = await riderLocationService.updateRiderLocation(
      riderId,
      coordinates,
      request.user
    );

    return response.status(200).json({ location });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  updateLocation,
};

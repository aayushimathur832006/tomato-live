const HttpError = require('./http-error');

const MAX_ACTOR_COUNT = 100;

function validateActorCount(value, fieldName) {
  if (
    !Number.isInteger(value)
    || value < 1
    || value > MAX_ACTOR_COUNT
  ) {
    throw new HttpError(
      400,
      `${fieldName} must be an integer between 1 and ${MAX_ACTOR_COUNT}.`
    );
  }

  return value;
}

function validateEvalActorsRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }

  const riders = validateActorCount(body.riders, 'riders');
  const restaurants = validateActorCount(
    body.restaurants,
    'restaurants'
  );
  const customers = validateActorCount(body.customers, 'customers');
  const riderCapacity = validateActorCount(
    body.rider_capacity,
    'rider_capacity'
  );

  if (
    !body.near
    || typeof body.near !== 'object'
    || Array.isArray(body.near)
    || typeof body.near.lat !== 'number'
    || !Number.isFinite(body.near.lat)
    || body.near.lat < -90
    || body.near.lat > 90
    || typeof body.near.lng !== 'number'
    || !Number.isFinite(body.near.lng)
    || body.near.lng < -180
    || body.near.lng > 180
  ) {
    throw new HttpError(
      400,
      'near must contain finite lat and lng coordinates.'
    );
  }

  return {
    riders,
    restaurants,
    customers,
    riderCapacity,
    near: {
      latitude: body.near.lat,
      longitude: body.near.lng,
    },
  };
}

module.exports = {
  validateEvalActorsRequest,
};

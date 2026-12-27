const HttpError = require('./http-error');

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateUuid(value, fieldName) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new HttpError(400, `${fieldName} must be a valid UUID.`);
  }

  return value;
}

function validateCoordinates(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }

  if (
    typeof body.latitude !== 'number'
    || !Number.isFinite(body.latitude)
    || body.latitude < -90
    || body.latitude > 90
  ) {
    throw new HttpError(400, 'latitude must be a number between -90 and 90.');
  }

  if (
    typeof body.longitude !== 'number'
    || !Number.isFinite(body.longitude)
    || body.longitude < -180
    || body.longitude > 180
  ) {
    throw new HttpError(
      400,
      'longitude must be a number between -180 and 180.'
    );
  }

  return {
    latitude: body.latitude,
    longitude: body.longitude,
  };
}

function validateRadius(radius, unit) {
  if (
    typeof radius !== 'number'
    || !Number.isFinite(radius)
    || radius <= 0
    || radius > 500
  ) {
    throw new HttpError(400, 'radius must be a number between 0 and 500.');
  }

  if (unit !== 'km' && unit !== 'm') {
    throw new HttpError(400, 'unit must be either "km" or "m".');
  }

  return { radius, unit };
}

module.exports = {
  validateUuid,
  validateCoordinates,
  validateRadius,
};

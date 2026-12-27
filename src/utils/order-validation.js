const HttpError = require('./http-error');

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_MONEY = 9999999999.99;
const ORDER_STATUSES = new Set([
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
]);

function requireObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }

  return value;
}

function validateUuid(value, fieldName) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new HttpError(400, `${fieldName} must be a valid UUID.`);
  }

  return value;
}

function validateMoney(value, fieldName) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpError(400, `${fieldName} must be a valid number.`);
  }

  const cents = Math.round(value * 100);

  if (
    value < 0 ||
    value > MAX_MONEY ||
    Math.abs(value * 100 - cents) > 0.000001
  ) {
    throw new HttpError(400, `${fieldName} must have at most two decimal places.`);
  }

  return cents;
}

function validateCreateOrderInput(body) {
  const input = requireObject(body);
  const restaurantId = validateUuid(input.restaurantId, 'restaurantId');
  const deliveryAddress =
    typeof input.deliveryAddress === 'string'
      ? input.deliveryAddress.trim()
      : '';
  const deliveryFeeCents = validateMoney(input.deliveryFee, 'deliveryFee');
  const deliveryLatitude =
    input.deliveryLatitude === undefined
      ? null
      : input.deliveryLatitude;
  const deliveryLongitude =
    input.deliveryLongitude === undefined
      ? null
      : input.deliveryLongitude;

  if (
    deliveryLatitude !== null
    && (
      typeof deliveryLatitude !== 'number'
      || !Number.isFinite(deliveryLatitude)
      || deliveryLatitude < -90
      || deliveryLatitude > 90
    )
  ) {
    throw new HttpError(
      400,
      'deliveryLatitude must be a number between -90 and 90.'
    );
  }

  if (
    deliveryLongitude !== null
    && (
      typeof deliveryLongitude !== 'number'
      || !Number.isFinite(deliveryLongitude)
      || deliveryLongitude < -180
      || deliveryLongitude > 180
    )
  ) {
    throw new HttpError(
      400,
      'deliveryLongitude must be a number between -180 and 180.'
    );
  }

  if (
    (deliveryLatitude === null) !== (deliveryLongitude === null)
  ) {
    throw new HttpError(
      400,
      'deliveryLatitude and deliveryLongitude must be provided together.'
    );
  }

  if (deliveryAddress.length < 5 || deliveryAddress.length > 500) {
    throw new HttpError(
      400,
      'deliveryAddress must be between 5 and 500 characters.'
    );
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new HttpError(400, 'At least one order item is required.');
  }

  if (input.items.length > 100) {
    throw new HttpError(400, 'An order cannot contain more than 100 items.');
  }

  const items = input.items.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError(400, `Item ${index + 1} must be an object.`);
    }

    const itemName =
      typeof item.itemName === 'string' ? item.itemName.trim() : '';

    if (itemName.length < 1 || itemName.length > 255) {
      throw new HttpError(
        400,
        `Item ${index + 1} itemName must be between 1 and 255 characters.`
      );
    }

    if (
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 100
    ) {
      throw new HttpError(
        400,
        `Item ${index + 1} quantity must be an integer between 1 and 100.`
      );
    }

    const unitPriceCents = validateMoney(
      item.unitPrice,
      `Item ${index + 1} unitPrice`
    );

    if (unitPriceCents <= 0) {
      throw new HttpError(
        400,
        `Item ${index + 1} unitPrice must be greater than zero.`
      );
    }

    return {
      itemName,
      quantity: item.quantity,
      unitPriceCents,
    };
  });

  return {
    restaurantId,
    deliveryAddress,
    deliveryLatitude,
    deliveryLongitude,
    deliveryFeeCents,
    items,
  };
}

function validateStatusInput(body) {
  const input = requireObject(body);

  if (typeof input.status !== 'string' || !ORDER_STATUSES.has(input.status)) {
    throw new HttpError(400, 'A valid order status is required.');
  }

  return input.status;
}

function validateIdempotencyKey(value) {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > 255 ||
    /\s/.test(value)
  ) {
    throw new HttpError(
      400,
      'Idempotency-Key must be between 1 and 255 characters without spaces.'
    );
  }

  return value;
}

module.exports = {
  validateUuid,
  validateCreateOrderInput,
  validateStatusInput,
  validateIdempotencyKey,
};

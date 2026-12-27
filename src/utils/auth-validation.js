const HttpError = require('./http-error');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^\+?[0-9]{7,20}$/;

function requireObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }

  return value;
}

function validateRegisterInput(body) {
  const input = requireObject(body);
  const email = typeof input.email === 'string'
    ? input.email.trim().toLowerCase()
    : '';
  const fullName = typeof input.fullName === 'string'
    ? input.fullName.trim()
    : '';
  const password = typeof input.password === 'string'
    ? input.password
    : '';
  const phone = typeof input.phone === 'string'
    ? input.phone.trim()
    : '';

  if (!EMAIL_PATTERN.test(email) || email.length > 255) {
    throw new HttpError(400, 'A valid email address is required.');
  }

  if (fullName.length < 2 || fullName.length > 255) {
    throw new HttpError(400, 'Full name must be between 2 and 255 characters.');
  }

  if (password.length < 8 || password.length > 72) {
    throw new HttpError(400, 'Password must be between 8 and 72 characters.');
  }

  if (phone && !PHONE_PATTERN.test(phone)) {
    throw new HttpError(400, 'Phone number has an invalid format.');
  }

  return {
    email,
    fullName,
    password,
    phone: phone || null,
  };
}

function validateLoginInput(body) {
  const input = requireObject(body);
  const email = typeof input.email === 'string'
    ? input.email.trim().toLowerCase()
    : '';
  const password = typeof input.password === 'string'
    ? input.password
    : '';

  if (!EMAIL_PATTERN.test(email)) {
    throw new HttpError(400, 'A valid email address is required.');
  }

  if (!password) {
    throw new HttpError(400, 'Password is required.');
  }

  return { email, password };
}

module.exports = {
  validateRegisterInput,
  validateLoginInput,
};

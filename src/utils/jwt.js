const jwt = require('jsonwebtoken');

const { getEnvironment } = require('../config/environment');
const HttpError = require('./http-error');

function getJwtSecret() {
  const secret = getEnvironment().jwtSecret;

  if (!secret) {
    throw new HttpError(500, 'JWT_SECRET is not configured.');
  }

  return secret;
}

function signAccessToken(user) {
  const environment = getEnvironment();

  if (!environment.jwtSecret) {
    throw new HttpError(500, 'JWT_SECRET is not configured.');
  }

  return jwt.sign(
    { role: user.role },
    environment.jwtSecret,
    {
      subject: user.id,
      expiresIn: environment.jwtExpiresIn,
    }
  );
}

function verifyAccessToken(token) {
  try {
    return jwt.verify(token, getJwtSecret());
  } catch (error) {
    throw new HttpError(401, 'Invalid or expired access token.');
  }
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
};

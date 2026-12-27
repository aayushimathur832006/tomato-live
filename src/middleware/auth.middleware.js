const HttpError = require('../utils/http-error');
const { verifyAccessToken } = require('../utils/jwt');

function authenticate(request, response, next) {
  const header = request.headers.authorization;

  if (typeof header !== 'string') {
    return next(new HttpError(401, 'Authentication token is required.'));
  }

  const match = header.match(/^Bearer ([^\s]+)$/i);

  if (!match) {
    return next(new HttpError(401, 'Authentication token is required.'));
  }

  try {
    const payload = verifyAccessToken(match[1]);

    if (!payload.sub || !payload.role) {
      throw new HttpError(401, 'Invalid access token.');
    }

    request.user = {
      id: payload.sub,
      role: payload.role,
    };

    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = authenticate;

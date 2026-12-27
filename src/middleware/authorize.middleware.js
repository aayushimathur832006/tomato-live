const HttpError = require('../utils/http-error');

const ROLE_ALIASES = {
  RESTAURANT: 'RESTAURANT_OWNER',
};

function normalizeRole(role) {
  return ROLE_ALIASES[role] || role;
}

function authorizeRoles(...roles) {
  const allowedRoles = roles.map(normalizeRole);

  return (request, response, next) => {
    const userRole = normalizeRole(request.user && request.user.role);

    if (!allowedRoles.includes(userRole)) {
      return next(new HttpError(403, 'You do not have permission.'));
    }

    return next();
  };
}

module.exports = authorizeRoles;

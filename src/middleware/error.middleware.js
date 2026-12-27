function errorMiddleware(error, request, response, next) {
  if (response.headersSent) {
    return next(error);
  }

  const statusCode = Number.isInteger(error.statusCode)
    ? error.statusCode
    : error instanceof SyntaxError && error.status === 400
      ? 400
      : 500;

  const message =
    statusCode >= 500 && process.env.NODE_ENV === 'production'
      ? 'Internal server error'
      : error.message || 'Internal server error';

  if (statusCode >= 500) {
    console.error(error);
  }

  return response.status(statusCode).json({
    error: {
      message,
    },
  });
}

module.exports = errorMiddleware;

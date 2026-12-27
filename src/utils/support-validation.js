const HttpError = require('./http-error');
const { validateUuid } = require('./order-validation');

function validateSupportRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }

  const orderId = validateUuid(body.orderId, 'orderId');
  const question =
    typeof body.question === 'string' ? body.question.trim() : '';

  if (question.length < 1 || question.length > 500) {
    throw new HttpError(
      400,
      'question must be between 1 and 500 characters.'
    );
  }

  return {
    orderId,
    question,
  };
}

module.exports = {
  validateSupportRequest,
};

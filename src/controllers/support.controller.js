const supportService = require('../services/support.service');
const {
  validateSupportRequest,
} = require('../utils/support-validation');

async function ask(request, response, next) {
  try {
    const input = validateSupportRequest(request.body);
    const result = await supportService.ask(
      input.orderId,
      input.question,
      request.user.id
    );

    return response.status(200).json(result);
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  ask,
};

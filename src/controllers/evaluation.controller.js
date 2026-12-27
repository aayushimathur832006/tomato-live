const evaluationService = require('../services/evaluation.service');
const {
  validateEvalActorsRequest,
} = require('../utils/eval-validation');

async function createActors(request, response, next) {
  try {
    const input = validateEvalActorsRequest(request.body);
    const result = await evaluationService.createActors(input);

    return response.status(201).json(result);
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createActors,
};

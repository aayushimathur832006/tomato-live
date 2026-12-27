const authService = require('../services/auth.service');
const {
  validateRegisterInput,
  validateLoginInput,
} = require('../utils/auth-validation');

async function register(request, response, next) {
  try {
    const input = validateRegisterInput(request.body);
    const result = await authService.register(input);

    return response.status(201).json(result);
  } catch (error) {
    return next(error);
  }
}

async function login(request, response, next) {
  try {
    const input = validateLoginInput(request.body);
    const result = await authService.login(input);

    return response.status(200).json(result);
  } catch (error) {
    return next(error);
  }
}

async function me(request, response, next) {
  try {
    const user = await authService.getMe(request.user.id);

    return response.status(200).json({ user });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  register,
  login,
  me,
};

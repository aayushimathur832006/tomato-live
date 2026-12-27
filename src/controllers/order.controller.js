const orderService = require('../services/order.service');
const trackingService = require('../services/tracking.service');
const {
  validateUuid,
  validateCreateOrderInput,
  validateStatusInput,
  validateIdempotencyKey,
} = require('../utils/order-validation');

async function create(request, response, next) {
  try {
    const input = validateCreateOrderInput(request.body);
    const idempotencyKey = validateIdempotencyKey(
      request.headers['idempotency-key']
    );
    const result = await orderService.createOrder(
      request.user.id,
      input,
      idempotencyKey
    );

    return response.status(result.created ? 201 : 200).json({
      order: result.order,
    });
  } catch (error) {
    return next(error);
  }
}

async function getById(request, response, next) {
  try {
    const orderId = validateUuid(request.params.id, 'Order id');
    const order = await orderService.getOrder(orderId, request.user);

    return response.status(200).json({ order });
  } catch (error) {
    return next(error);
  }
}

async function transitionStatus(request, response, next) {
  try {
    const orderId = validateUuid(request.params.id, 'Order id');
    const status = validateStatusInput(request.body);
    const order = await orderService.transitionOrderStatus(
      orderId,
      status,
      request.user
    );

    return response.status(200).json({ order });
  } catch (error) {
    return next(error);
  }

}

async function track(request, response, next) {
  try {
    const orderId = validateUuid(request.params.id, 'Order id');
    const order = await orderService.getOrder(orderId, request.user);

    await trackingService.openOrderTrackingStream(
      order,
      request,
      response
    );
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  create,
  getById,
  transitionStatus,
  track,
};

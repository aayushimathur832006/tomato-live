const HttpError = require('../utils/http-error');
const supportTools = require('./support-tools.service');
const {
  generateSupportAnswer,
} = require('./support-gemini.service');

function toToolSet(customerId) {
  return {
    get_order_snapshot: (orderId) =>
      supportTools.getOrderSnapshot(orderId, customerId),
    get_assigned_rider_location: (orderId) =>
      supportTools.getAssignedRiderLocation(orderId, customerId),
    calculate_order_eta: (orderId) =>
      supportTools.calculateOrderEta(orderId, customerId),
    get_payment_state: (orderId) =>
      supportTools.getPaymentState(orderId, customerId),
    classify_order_delay: (orderId) =>
      supportTools.classifyOrderDelay(orderId, customerId),
    get_order_timeline: (orderId) =>
      supportTools.getOrderTimeline(orderId, customerId),
  };
}

function buildDeterministicResponse(question, context) {
  const normalized = question.toLowerCase();
  const snapshot = context.snapshot;
  const location = context.location;
  const eta = context.eta;
  const payment = context.payment;
  const delay = context.delay;
  const timeline = context.timeline;
  const confirmedFacts = [
    `Current order status is ${snapshot.status}.`,
    `Restaurant is ${snapshot.restaurantName}.`,
  ];

  if (snapshot.assignedRider) {
    confirmedFacts.push(
      `A rider is assigned and is ${snapshot.assignedRider.isAvailable ? 'available' : 'unavailable'}`
    );
  } else {
    confirmedFacts.push('No rider is assigned.');
  }

  if (delay) {
    confirmedFacts.push(...delay.confirmedFacts);
  }

  let answer;

  if (
    normalized.includes('location')
    || normalized.includes('where')
    || normalized.includes('rider')
  ) {
    answer = location.available
      ? `The rider's latest location is available at latitude ${location.location.latitude} and longitude ${location.location.longitude}, last seen at ${location.location.lastSeenAt}.`
      : `Rider location is unavailable. ${location.reason}`;
  } else if (
    normalized.includes('eta')
    || normalized.includes('arriv')
    || normalized.includes('long')
    || normalized.includes('when')
  ) {
    answer = eta
      ? `The estimated arrival is in ${eta.minutes} minute(s), at ${eta.estimatedArrivalAt}. This is an estimate.`
      : 'An ETA is unavailable because required location information is missing.';
  } else if (
    normalized.includes('delay')
    || normalized.includes('late')
    || normalized.includes('why')
  ) {
    answer = delay?.possibleExplanations.length
      ? `Possible delay explanation: ${delay.possibleExplanations.join(' ')}`
      : 'No supported delay explanation is available from the confirmed order data.';
  } else if (
    normalized.includes('payment')
    || normalized.includes('paid')
  ) {
    answer = payment
      ? `The payment status is ${payment.status}.`
      : 'Payment status is unavailable because no payment record is available.';
  } else if (
    normalized.includes('timeline')
    || normalized.includes('history')
    || normalized.includes('time')
  ) {
    answer = timeline.note;
  } else {
    answer = `The current order status is ${snapshot.status}.`;
  }

  return {
    answer,
    orderStatus: snapshot.status,
    riderLocation: location.available ? location.location : null,
    eta,
    confirmedFacts,
    possibleDelayExplanation:
      delay?.possibleExplanations.length
        ? delay.possibleExplanations.join(' ')
        : null,
    paymentState: payment,
    timeline,
  };
}

function normalizeGeminiResponse(geminiResult, fallback) {
  if (!geminiResult || typeof geminiResult.answer !== 'string') {
    return fallback;
  }

  return {
    ...fallback,
    answer: geminiResult.answer.slice(0, 2000),
  };
}

async function ask(orderId, question, customerId) {
  const tools = toToolSet(customerId);
  const snapshot = await tools.get_order_snapshot(orderId);

  if (!snapshot) {
    throw new HttpError(404, 'Order not found.');
  }

  const [
    location,
    eta,
    payment,
    delay,
    timeline,
  ] = await Promise.all([
    tools.get_assigned_rider_location(orderId),
    tools.calculate_order_eta(orderId),
    tools.get_payment_state(orderId),
    tools.classify_order_delay(orderId),
    tools.get_order_timeline(orderId),
  ]);

  const context = {
    snapshot,
    location,
    eta,
    payment,
    delay,
    timeline,
  };
  const fallback = buildDeterministicResponse(question, context);
  const geminiResult = await generateSupportAnswer(
    question,
    orderId,
    tools
  );

  return normalizeGeminiResponse(geminiResult, fallback);
}

module.exports = {
  ask,
};

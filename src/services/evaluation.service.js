const crypto = require('crypto');

const { prisma } = require('../config/database');
const { getEnvironment } = require('../config/environment');
const HttpError = require('../utils/http-error');
const { signAccessToken } = require('../utils/jwt');
const {
  updateRiderLocation,
} = require('./rider-location.service');

function actorEmail(prefix, id) {
  return `eval-${prefix}-${id}@example.test`;
}

function actorName(prefix, index) {
  return `Evaluation ${prefix} ${index + 1}`;
}

async function createActors(input) {
  const environment = getEnvironment();

  if (!environment.enableEvalActors) {
    throw new HttpError(404, 'Evaluation actors endpoint is disabled.');
  }

  const runId = crypto.randomUUID();
  const created = await prisma.$transaction(async (tx) => {
    const riders = [];
    const restaurants = [];
    const customers = [];

    for (let index = 0; index < input.riders; index += 1) {
      const userId = crypto.randomUUID();
      const user = await tx.user.create({
        data: {
          id: userId,
          email: actorEmail(`rider-${runId}`, index),
          fullName: actorName('Rider', index),
          role: 'RIDER',
        },
      });
      const rider = await tx.rider.create({
        data: {
          userId: user.id,
          vehicleType: 'Evaluation Vehicle',
          isAvailable: true,
          deliveryCapacity: input.riderCapacity,
        },
      });

      riders.push({
        id: rider.id,
        token: signAccessToken(user),
        capacity: rider.deliveryCapacity,
      });
    }

    for (
      let index = 0;
      index < input.restaurants;
      index += 1
    ) {
      const user = await tx.user.create({
        data: {
          email: actorEmail(`restaurant-${runId}`, index),
          fullName: actorName('Restaurant Owner', index),
          role: 'RESTAURANT_OWNER',
        },
      });
      const restaurant = await tx.restaurant.create({
        data: {
          ownerId: user.id,
          name: actorName('Restaurant', index),
          address: `Evaluation address ${index + 1}`,
        },
      });

      restaurants.push({
        id: restaurant.id,
        token: signAccessToken(user),
      });
    }

    for (let index = 0; index < input.customers; index += 1) {
      const user = await tx.user.create({
        data: {
          email: actorEmail(`customer-${runId}`, index),
          fullName: actorName('Customer', index),
          role: 'CUSTOMER',
        },
      });

      customers.push({
        id: user.id,
        token: signAccessToken(user),
      });
    }

    return {
      riders,
      restaurants,
      customers,
    };
  });

  const locationInitializations = created.riders.map((rider) =>
    updateRiderLocation(
      rider.id,
      input.near,
      { role: 'ADMIN' }
    ).catch((error) => {
      if (error && error.statusCode === 503) {
        console.warn(
          'Evaluation rider location was not initialized because Redis is unavailable.'
        );
        return null;
      }

      throw error;
    })
  );

  await Promise.all(locationInitializations);

  return created;
}

module.exports = {
  createActors,
};

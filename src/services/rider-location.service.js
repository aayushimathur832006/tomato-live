const { prisma } = require('../config/database');
const {
  getRedisClient,
  setRedisClient,
  ensureRedisConnected,
} = require('../config/redis');
const { getEnvironment } = require('../config/environment');
const HttpError = require('../utils/http-error');
const {
  publishRiderLocation,
} = require('./tracking-events.service');
const {
  validateCoordinates,
  validateRadius,
} = require('../utils/location-validation');

const OFFLINE_THRESHOLD_MS = 60 * 1000;

function redisKey(name) {
  return `${getEnvironment().redisKeyPrefix}${name}`;
}

function redisError() {
  return new HttpError(503, 'Location service is temporarily unavailable.');
}

async function findRider(riderId) {
  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: {
      id: true,
      userId: true,
      vehicleType: true,
      isAvailable: true,
    },
  });

  if (!rider) {
    throw new HttpError(404, 'Rider not found.');
  }

  return rider;
}

async function updateRiderLocation(riderId, body, user) {
  const coordinates = validateCoordinates(body);
  const rider = await findRider(riderId);

  if (user.role === 'RIDER' && rider.userId !== user.id) {
    throw new HttpError(403, 'You can only update your own location.');
  }

  const timestamp = Date.now();

  try {
    const redis = await ensureRedisConnected();
    await redis
      .multi()
      .geoadd(
        redisKey('rider:locations'),
        coordinates.longitude,
        coordinates.latitude,
        riderId
      )
      .hset(
        redisKey('rider:last-seen'),
        riderId,
        String(timestamp)
      )
      .exec();

    await publishRiderLocation(riderId, {
      latitude: coordinates.latitude,
      longitude: coordinates.longitude,
      lastSeenAt: new Date(timestamp).toISOString(),
    });
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }

    throw redisError();
  }

  return {
    riderId,
    latitude: coordinates.latitude,
    longitude: coordinates.longitude,
    lastSeenAt: new Date(timestamp).toISOString(),
  };
}

async function getRiderLocation(riderId, now = Date.now()) {
  try {
    const redis = await ensureRedisConnected();
    const [positions, lastSeenValue] = await Promise.all([
      redis.geopos(redisKey('rider:locations'), riderId),
      redis.hget(redisKey('rider:last-seen'), riderId),
    ]);

    const position = positions && positions[0];
    const lastSeen = Number(lastSeenValue);

    if (
      !position
      || !Number.isFinite(lastSeen)
      || now - lastSeen > OFFLINE_THRESHOLD_MS
    ) {
      return null;
    }

    return {
      latitude: Number(position[1]),
      longitude: Number(position[0]),
      lastSeenAt: new Date(lastSeen).toISOString(),
    };
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }

    throw redisError();
  }
}

function parseGeoRadiusResult(result) {
  return result.map((entry) => {
    if (Array.isArray(entry)) {
      return {
        riderId: String(entry[0]),
        distance: Number(entry[1]),
      };
    }

    return {
      riderId: String(entry),
      distance: null,
    };
  });
}

async function findNearbyOnlineRiders(options, now = Date.now()) {
  const { radius, unit } = validateRadius(options.radius, options.unit);
  const coordinates = validateCoordinates({
    latitude: options.latitude,
    longitude: options.longitude,
  });

  let geoResults;

  try {
    const redis = await ensureRedisConnected();
    geoResults = await redis.georadius(
      redisKey('rider:locations'),
      coordinates.longitude,
      coordinates.latitude,
      radius,
      unit,
      'WITHDIST',
      'ASC'
    );
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }

    throw redisError();
  }

  const nearby = parseGeoRadiusResult(geoResults);

  if (nearby.length === 0) {
    return [];
  }

  const redis = getRedisClient();
  let lastSeenValues;

  try {
    lastSeenValues = await redis.hmget(
      redisKey('rider:last-seen'),
      ...nearby.map((entry) => entry.riderId)
    );
  } catch (error) {
    throw redisError();
  }

  const onlineRiderIds = nearby
    .filter((entry, index) => {
      const lastSeen = Number(lastSeenValues[index]);

      return (
        Number.isFinite(lastSeen)
        && now - lastSeen <= OFFLINE_THRESHOLD_MS
      );
    })
    .map((entry) => entry.riderId);

  if (onlineRiderIds.length === 0) {
    return [];
  }

  const riders = await prisma.rider.findMany({
    where: {
      id: {
        in: onlineRiderIds,
      },
      isAvailable: true,
    },
    select: {
      id: true,
      userId: true,
      vehicleType: true,
      isAvailable: true,
      deliveryCapacity: true,
    },
  });

  const eligibleRiders = await Promise.all(
    riders.map(async (rider) => {
      const [activeOrders, pendingOffers] = await Promise.all([
        prisma.order.count({
          where: {
            riderId: rider.id,
            status: {
              in: ['READY', 'PICKED_UP'],
            },
          },
        }),
        prisma.riderOffer.count({
          where: {
            riderId: rider.id,
            status: 'PENDING',
            expiresAt: {
              gt: new Date(now),
            },
          },
        }),
      ]);

      return {
        rider,
        hasCapacity:
          activeOrders + pendingOffers < rider.deliveryCapacity,
      };
    })
  );
  const eligibleRiderIds = new Set(
    eligibleRiders
      .filter((entry) => entry.hasCapacity)
      .map((entry) => entry.rider.id)
  );
  const riderMap = new Map(riders.map((rider) => [rider.id, rider]));

  return nearby
    .filter(
      (entry) =>
        onlineRiderIds.includes(entry.riderId)
        && eligibleRiderIds.has(entry.riderId)
    )
    .map((entry) => ({
      ...riderMap.get(entry.riderId),
      distance: entry.distance,
      lastSeenAt: new Date(
        Number(lastSeenValues[nearby.indexOf(entry)])
      ).toISOString(),
    }))
    .filter((rider) => rider.id);
}

async function getRiderOnlineStatus(riderId, now = Date.now()) {
  let lastSeenValue;

  try {
    const redis = await ensureRedisConnected();
    lastSeenValue = await redis.hget(
      redisKey('rider:last-seen'),
      riderId
    );
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }

    throw redisError();
  }

  const lastSeen = Number(lastSeenValue);
  const online =
    Number.isFinite(lastSeen)
    && now - lastSeen <= OFFLINE_THRESHOLD_MS;

  return {
    riderId,
    online,
    lastSeenAt: Number.isFinite(lastSeen)
      ? new Date(lastSeen).toISOString()
      : null,
  };
}

module.exports = {
  OFFLINE_THRESHOLD_MS,
  updateRiderLocation,
  findNearbyOnlineRiders,
  getRiderOnlineStatus,
  getRiderLocation,
  setRedisClient,
};

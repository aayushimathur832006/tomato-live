const bcrypt = require('bcrypt');
const { Prisma } = require('@prisma/client');

const { prisma } = require('../config/database');
const HttpError = require('../utils/http-error');
const { signAccessToken } = require('../utils/jwt');

const BCRYPT_ROUNDS = 12;

function toSafeUser(user) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone,
    role: user.role,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function duplicateUserError(error) {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    return new HttpError(409, 'Email or phone is already registered.');
  }

  return error;
}

async function register(input) {
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);

  try {
    const user = await prisma.user.create({
      data: {
        email: input.email,
        fullName: input.fullName,
        phone: input.phone,
        passwordHash,
        role: 'CUSTOMER',
      },
    });

    return {
      user: toSafeUser(user),
      accessToken: signAccessToken(user),
    };
  } catch (error) {
    throw duplicateUserError(error);
  }
}

async function login(input) {
  const user = await prisma.user.findUnique({
    where: { email: input.email },
  });

  const passwordMatches =
    user && user.passwordHash &&
    await bcrypt.compare(input.password, user.passwordHash);

  if (!passwordMatches) {
    throw new HttpError(401, 'Invalid email or password.');
  }

  return {
    user: toSafeUser(user),
    accessToken: signAccessToken(user),
  };
}

async function getMe(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new HttpError(401, 'Authenticated user no longer exists.');
  }

  return toSafeUser(user);
}

module.exports = {
  register,
  login,
  getMe,
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function deleteTestOrderIfAvailable(prisma, orderId) {
  if (
    typeof orderId !== 'string'
    || !UUID_PATTERN.test(orderId)
  ) {
    return false;
  }

  await prisma.order.deleteMany({
    where: {
      id: {
        in: [orderId],
      },
    },
  });

  return true;
}

module.exports = {
  deleteTestOrderIfAvailable,
};

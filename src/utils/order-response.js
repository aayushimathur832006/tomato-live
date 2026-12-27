function toJson(value) {
  if (value && typeof value.toJSON === 'function') {
    return value.toJSON();
  }

  return value;
}

function serializeOrder(order) {
  return {
    id: order.id,
    customerId: order.customerId,
    restaurantId: order.restaurantId,
    riderId: order.riderId,
    status: order.status,
    deliveryAddress: order.deliveryAddress,
    deliveryLatitude: order.deliveryLatitude,
    deliveryLongitude: order.deliveryLongitude,
    deliveryFee: toJson(order.deliveryFee),
    subtotal: toJson(order.subtotal),
    total: toJson(order.total),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    customer: order.customer
      ? {
          id: order.customer.id,
          email: order.customer.email,
          fullName: order.customer.fullName,
          phone: order.customer.phone,
          role: order.customer.role,
        }
      : undefined,
    restaurant: order.restaurant
      ? {
          id: order.restaurant.id,
          ownerId: order.restaurant.ownerId,
          name: order.restaurant.name,
          address: order.restaurant.address,
          phone: order.restaurant.phone,
        }
      : undefined,
    rider: order.rider
      ? {
          id: order.rider.id,
          userId: order.rider.userId,
          vehicleType: order.rider.vehicleType,
          isAvailable: order.rider.isAvailable,
        }
      : undefined,
    items: order.items
      ? order.items.map((item) => ({
          id: item.id,
          itemName: item.itemName,
          quantity: item.quantity,
          unitPrice: toJson(item.unitPrice),
          lineTotal: toJson(item.lineTotal),
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        }))
      : undefined,
  };
}

module.exports = {
  serializeOrder,
};

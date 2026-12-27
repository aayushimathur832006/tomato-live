const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description:
      'Order dispatch, live tracking, payment, support, and evaluation APIs.',
  },
  servers: [{ url: '/' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['message'],
            properties: {
              message: { type: 'string' },
            },
          },
        },
      },
      RegisterRequest: {
        type: 'object',
        required: ['email', 'fullName', 'password'],
        properties: {
          email: { type: 'string', format: 'email' },
          fullName: { type: 'string' },
          password: { type: 'string', minLength: 8, maxLength: 72 },
          phone: { type: 'string' },
        },
      },
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email' },
          password: { type: 'string' },
        },
      },
      User: {
        type: 'object',
        required: ['id', 'email', 'fullName', 'role'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', format: 'email' },
          fullName: { type: 'string' },
          phone: { type: 'string', nullable: true },
          role: {
            type: 'string',
            enum: ['CUSTOMER', 'RESTAURANT_OWNER', 'RIDER', 'ADMIN'],
          },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      AuthResponse: {
        type: 'object',
        required: ['user', 'accessToken'],
        properties: {
          user: { $ref: '#/components/schemas/User' },
          accessToken: { type: 'string' },
        },
      },
      OrderItemRequest: {
        type: 'object',
        required: ['itemName', 'quantity', 'unitPrice'],
        properties: {
          itemName: { type: 'string' },
          quantity: { type: 'integer', minimum: 1, maximum: 100 },
          unitPrice: { type: 'number', minimum: 0 },
        },
      },
      CreateOrderRequest: {
        type: 'object',
        required: [
          'restaurantId',
          'deliveryAddress',
          'deliveryFee',
          'items',
        ],
        properties: {
          restaurantId: { type: 'string', format: 'uuid' },
          deliveryAddress: { type: 'string' },
          deliveryLatitude: { type: 'number', minimum: -90, maximum: 90 },
          deliveryLongitude: {
            type: 'number',
            minimum: -180,
            maximum: 180,
          },
          deliveryFee: { type: 'number', minimum: 0 },
          items: {
            type: 'array',
            minItems: 1,
            items: { $ref: '#/components/schemas/OrderItemRequest' },
          },
        },
      },
      Order: {
        type: 'object',
        required: ['id', 'status', 'total'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: [
              'PLACED',
              'ACCEPTED',
              'READY',
              'PICKED_UP',
              'DELIVERED',
              'CANCELLED',
            ],
          },
          total: {
            oneOf: [
              { type: 'number' },
              { type: 'string' },
            ],
          },
          customerId: { type: 'string', format: 'uuid' },
          restaurantId: { type: 'string', format: 'uuid' },
          riderId: { type: 'string', format: 'uuid', nullable: true },
          deliveryAddress: { type: 'string' },
          deliveryLatitude: { type: 'number', nullable: true },
          deliveryLongitude: { type: 'number', nullable: true },
          deliveryFee: { type: 'string' },
          subtotal: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          customer: { $ref: '#/components/schemas/User' },
          restaurant: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              ownerId: { type: 'string', format: 'uuid' },
              name: { type: 'string' },
              address: { type: 'string' },
              phone: { type: 'string', nullable: true },
            },
          },
          rider: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              userId: { type: 'string', format: 'uuid' },
              vehicleType: { type: 'string' },
              isAvailable: { type: 'boolean' },
            },
          },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                itemName: { type: 'string' },
                quantity: { type: 'integer' },
                unitPrice: { type: 'string' },
                lineTotal: { type: 'string' },
              },
            },
          },
        },
      },
      OrderResponse: {
        type: 'object',
        required: ['order'],
        properties: {
          order: { $ref: '#/components/schemas/Order' },
        },
      },
      StatusRequest: {
        type: 'object',
        required: ['status'],
        properties: {
          status: {
            type: 'string',
            enum: [
              'PLACED',
              'ACCEPTED',
              'READY',
              'PICKED_UP',
              'DELIVERED',
              'CANCELLED',
            ],
          },
        },
      },
      CoordinatesRequest: {
        type: 'object',
        required: ['latitude', 'longitude'],
        properties: {
          latitude: { type: 'number', minimum: -90, maximum: 90 },
          longitude: { type: 'number', minimum: -180, maximum: 180 },
        },
      },
      LocationResponse: {
        type: 'object',
        required: ['location'],
        properties: {
          location: {
            type: 'object',
            required: ['riderId', 'latitude', 'longitude', 'lastSeenAt'],
            properties: {
              riderId: { type: 'string', format: 'uuid' },
              latitude: { type: 'number' },
              longitude: { type: 'number' },
              lastSeenAt: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
      RiderOffersResponse: {
        type: 'object',
        required: ['offers'],
        properties: {
          offers: {
            type: 'array',
            items: {
              type: 'object',
              required: ['offer_id', 'order_id'],
              properties: {
                offer_id: { type: 'string', format: 'uuid' },
                order_id: { type: 'string', format: 'uuid' },
              },
            },
          },
        },
      },
      OfferActionResponse: {
        type: 'object',
        required: ['offer'],
        properties: {
          offer: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              orderId: { type: 'string', format: 'uuid' },
              riderId: { type: 'string', format: 'uuid' },
              status: {
                type: 'string',
                enum: ['PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED'],
              },
            },
          },
        },
      },
      PaymentWebhookRequest: {
        type: 'object',
        required: ['id', 'type', 'data'],
        properties: {
          id: { type: 'string' },
          type: { type: 'string', enum: ['payment.succeeded'] },
          data: {
            type: 'object',
            required: ['order_id', 'amount'],
            properties: {
              order_id: { type: 'string', format: 'uuid' },
              amount: { type: 'number', minimum: 0 },
            },
          },
        },
      },
      PaymentWebhookResponse: {
        type: 'object',
        required: ['received', 'duplicate', 'eventId', 'orderId', 'status'],
        properties: {
          received: { type: 'boolean' },
          duplicate: { type: 'boolean' },
          eventId: { type: 'string' },
          orderId: { type: 'string', format: 'uuid' },
          status: { type: 'string', enum: ['SUCCEEDED'] },
        },
      },
      SupportRequest: {
        type: 'object',
        required: ['orderId', 'question'],
        properties: {
          orderId: { type: 'string', format: 'uuid' },
          question: { type: 'string', minLength: 1, maxLength: 500 },
        },
      },
      SupportResponse: {
        type: 'object',
        required: [
          'answer',
          'orderStatus',
          'riderLocation',
          'eta',
          'confirmedFacts',
          'possibleDelayExplanation',
        ],
        properties: {
          answer: { type: 'string' },
          orderStatus: { type: 'string' },
          riderLocation: {
            type: 'object',
            nullable: true,
            properties: {
              latitude: { type: 'number' },
              longitude: { type: 'number' },
              lastSeenAt: { type: 'string', format: 'date-time' },
            },
          },
          eta: {
            type: 'object',
            nullable: true,
            properties: {
              minutes: { type: 'integer' },
              estimatedArrivalAt: { type: 'string', format: 'date-time' },
              estimate: { type: 'boolean' },
            },
          },
          confirmedFacts: {
            type: 'array',
            items: { type: 'string' },
          },
          possibleDelayExplanation: {
            type: 'string',
            nullable: true,
          },
          paymentState: {
            type: 'object',
            nullable: true,
          },
          timeline: {
            type: 'object',
            nullable: true,
          },
        },
      },
      EvalActorsRequest: {
        type: 'object',
        required: [
          'riders',
          'restaurants',
          'customers',
          'near',
          'rider_capacity',
        ],
        properties: {
          riders: { type: 'integer', minimum: 1, maximum: 100 },
          restaurants: { type: 'integer', minimum: 1, maximum: 100 },
          customers: { type: 'integer', minimum: 1, maximum: 100 },
          near: {
            type: 'object',
            required: ['lat', 'lng'],
            properties: {
              lat: { type: 'number', minimum: -90, maximum: 90 },
              lng: { type: 'number', minimum: -180, maximum: 180 },
            },
          },
          rider_capacity: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
          },
        },
      },
      EvalActorsResponse: {
        type: 'object',
        required: ['riders', 'restaurants', 'customers'],
        properties: {
          riders: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'token', 'capacity'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                token: { type: 'string' },
                capacity: { type: 'integer' },
              },
            },
          },
          restaurants: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'token'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                token: { type: 'string' },
              },
            },
          },
          customers: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'token'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                token: { type: 'string' },
              },
            },
          },
        },
      },
    },
    responses: {
      BadRequest: {
        description: 'Invalid request.',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
      Unauthorized: {
        description: 'Authentication is required or invalid.',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
      Forbidden: {
        description: 'The authenticated role cannot access this resource.',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
      NotFound: {
        description: 'Resource not found or endpoint disabled.',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
      InternalServerError: {
        description: 'Internal server error.',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
    },
  },
  paths: {
    '/api/auth/register': {
      post: {
        tags: ['Authentication'],
        summary: 'Register a customer',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/RegisterRequest',
              },
            },
          },
        },
        responses: {
          201: {
            description: 'Customer registered.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/AuthResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          409: { $ref: '#/components/responses/BadRequest' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Authentication'],
        summary: 'Log in',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/LoginRequest' },
            },
          },
        },
        responses: {
          200: {
            description: 'Access token returned.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/AuthResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Authentication'],
        summary: 'Get authenticated user',
        security: [{ bearerAuth: [] }],
        responses: {
          200: {
            description: 'Authenticated user.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    user: {
                      $ref: '#/components/schemas/User',
                    },
                  },
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/orders': {
      post: {
        tags: ['Orders'],
        summary: 'Create an order',
        security: [{ bearerAuth: [] }],
        parameters: [{
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          schema: { type: 'string' },
        }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/CreateOrderRequest',
              },
            },
          },
        },
        responses: {
          201: {
            description: 'Order created.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/OrderResponse',
                },
              },
            },
          },
          200: {
            description: 'Existing idempotent order returned.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/OrderResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          409: { $ref: '#/components/responses/BadRequest' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        summary: 'Retrieve an order',
        security: [{ bearerAuth: [] }],
        parameters: [{
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        }],
        responses: {
          200: {
            description: 'Order returned.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/OrderResponse',
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'],
        summary: 'Update an order status',
        security: [{ bearerAuth: [] }],
        parameters: [{
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/StatusRequest' },
            },
          },
        },
        responses: {
          200: {
            description: 'Order status updated.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/OrderResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          409: { $ref: '#/components/responses/BadRequest' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Orders'],
        summary: 'Open an SSE order tracking stream',
        description:
          'Returns text/event-stream events, not an ordinary JSON response.',
        security: [{ bearerAuth: [] }],
        parameters: [{
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        }],
        responses: {
          200: {
            description:
              'SSE stream with snapshot, status, assignment, location, ETA, and error events.',
            content: {
              'text/event-stream': {
                schema: { type: 'string' },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        summary: 'Update rider location',
        security: [{ bearerAuth: [] }],
        parameters: [{
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/CoordinatesRequest',
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Location updated.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/LocationResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'],
        summary: 'Get pending rider offers',
        security: [{ bearerAuth: [] }],
        parameters: [{
          name: 'id',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        }],
        responses: {
          200: {
            description: 'Pending offers.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/RiderOffersResponse',
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'],
        summary: 'Accept a rider offer',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'offerId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          200: {
            description: 'Offer accepted.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/OfferActionResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          409: { $ref: '#/components/responses/BadRequest' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/reject': {
      post: {
        tags: ['Riders'],
        summary: 'Reject a rider offer',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'offerId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          200: {
            description: 'Offer rejected.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/OfferActionResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          409: { $ref: '#/components/responses/BadRequest' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments'],
        summary: 'Process a payment webhook',
        description:
          'The raw JSON body must be signed as <t>.<raw body> using HMAC-SHA256.',
        parameters: [{
          name: 'X-Signature',
          in: 'header',
          required: true,
          description: 'Format: t=<unix seconds>,v1=<hex signature>',
          schema: { type: 'string' },
        }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/PaymentWebhookRequest',
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Webhook processed or duplicate accepted.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/PaymentWebhookResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { $ref: '#/components/responses/NotFound' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/support/ask': {
      post: {
        tags: ['AI Support'],
        summary: 'Ask about an owned order',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/SupportRequest',
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Support answer returned.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/SupportResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { $ref: '#/components/responses/NotFound' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        tags: ['Evaluation'],
        summary: 'Create evaluation actors',
        description:
          'Disabled by default. Enable with ENABLE_EVAL_ACTORS=true.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/EvalActorsRequest',
              },
            },
          },
        },
        responses: {
          201: {
            description: 'Evaluation actors created.',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/EvalActorsResponse',
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          404: { $ref: '#/components/responses/NotFound' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      },
    },
  },
};

module.exports = openApiSpec;

# Tomato Live - Order Dispatch and Live Tracking System

The project now includes the Express foundation, PostgreSQL/Prisma database
setup, and customer authentication with JWT.

## Current features

- Express application and server entry point
- `GET /api/health` health check
- Centralized error handling
- JSON 404 responses
- Environment configuration
- Modular routes, controllers, middleware, and configuration folders
- Automated health-check test
- PostgreSQL connection through Prisma
- Initial database models for users, restaurants, riders, orders, payments,
  rider offers, and webhook events
- Customer registration and login
- bcrypt password hashing
- JWT access tokens
- Authentication and role-based authorization middleware
- Customer order creation with backend-calculated totals
- Persistent idempotency keys and concurrent duplicate protection
- Order detail access rules
- Order status state machine and safe cancellation
- HMAC-SHA256 payment webhook verification
- Duplicate webhook protection through database transactions
- Redis GEO rider location updates
- Nearby online rider search with 60-second offline detection

## Project structure

```text
src/
  config/       Environment configuration
  controllers/  Request/response logic
  middleware/   404 and centralized error handling
  routes/       API route definitions
  utils/        Shared helpers
  services/     Business logic
  app.js        Express application setup
  server.js     Server entry point
prisma/
  schema.prisma Prisma models and PostgreSQL configuration
scripts/
  check-database.js Database connection check
test/           Automated tests
jest/           Jest/Supertest API tests
```

Redis stores temporary rider GEO data and Pub/Sub events. BullMQ uses the same
Redis instance for dispatch and offer-expiry jobs.

## Requirements

- Node.js 18.18 or newer
- npm
- PostgreSQL 12 or newer

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create your local environment file:

   ```bash
   copy .env.example .env
   ```

   On macOS or Linux, use `cp .env.example .env`.

3. Replace the `DATABASE_URL` placeholder in `.env` with your own PostgreSQL
   connection string. Never commit the real URL or credentials.

   Set `JWT_SECRET` to a long random value. Never use the example placeholder
   as a production secret.

4. Validate the schema and generate the Prisma client:

   ```bash
   npm run db:validate
   npm run db:generate
   ```

5. Create and apply the initial migration:

   ```bash
   npm run db:migrate
   ```

   Prisma will create a migration from the schema and apply it to the database
   in `DATABASE_URL`. If migrations already exist, use
   `npm run db:migrate:deploy` to apply them without creating a new migration.

6. Verify the database connection:

   ```bash
   npm run db:check
   ```

7. Start the development server:

   ```bash
   npm run dev
   ```

   Or run without automatic restart:

   ```bash
   npm start
   ```

8. Open the health check:

   ```text
   http://localhost:3000/api/health
   ```

## Available scripts

- `npm start` - start the server
- `npm run dev` - start the server with automatic restart
- `npm test` - run the automated tests
- `npm run test:watch` - run tests in watch mode
- `npm run test:jest` - run the Jest/Supertest suites
- `npm run db:test:migrate` - apply existing migrations to the local test database
- `npm run db:validate` - validate the Prisma schema
- `npm run db:generate` - generate the Prisma client
- `npm run db:check` - connect to PostgreSQL and disconnect
- `npm run db:migrate` - create and apply a development migration
- `npm run db:migrate:deploy` - apply existing migrations
- `npm run db:studio` - open Prisma Studio

## Environment variables

- `NODE_ENV` - `development` or `production`
- `PORT` - server port; defaults to `3000`
- `APP_NAME` - service name shown by the health API
- `CORS_ORIGIN` - allowed CORS origin (currently prepared for later configuration)
- `DATABASE_URL` - PostgreSQL connection string, for example
  `postgresql://USER:PASSWORD@HOST:5432/DATABASE?schema=public`
- `JWT_SECRET` - secret used to sign and verify access tokens
- `JWT_EXPIRES_IN` - access-token lifetime; defaults to `1h`
- `PAYMENT_WEBHOOK_SECRET` - secret used to verify payment webhook HMACs

The current CORS setup allows all origins. This is suitable for the foundation,
but it should be restricted before production.

## Local PostgreSQL test database

Jest uses a separate local PostgreSQL database when `NODE_ENV=test`. The
development Neon `DATABASE_URL` remains unchanged.

Prerequisites:

- PostgreSQL 12 or newer
- A database named `tomato_live_test`
- A database user named `tomato_test_user`

Create the test database and user using your PostgreSQL administration tool.
The test user must be able to create, alter, and drop tables in
`tomato_live_test`.

Create the test environment file:

```bash
copy .env.test.example .env.test
```

On macOS or Linux, use `cp .env.test.example .env.test`.

Replace the `PASSWORD` placeholder in `.env.test` with your local test user's
password. The test URL should use `127.0.0.1`, port `5432`, and database
`tomato_live_test`.

Apply the existing migrations:

```bash
npm run db:test:migrate
```

Run the Jest suite:

```bash
npm run test:jest
```

The test runner sets `NODE_ENV=test`, loads `.env`, then loads `.env.test`.
The test database URL overrides the development URL. If `.env.test` is missing
or does not contain `DATABASE_URL`, Jest stops instead of falling back to Neon.
`.env.test` is ignored by Git.

## Authentication APIs

- `POST /api/auth/register` - create a customer account
- `POST /api/auth/login` - authenticate and receive an access token
- `GET /api/auth/me` - return the authenticated user

Send the access token to protected routes with:

```text
Authorization: Bearer <access-token>
```

Registration accepts `fullName`, `email`, `password`, and optional `phone`.
Passwords are hashed with bcrypt before storage. API responses never include
the password hash.

The Prisma enum uses `RESTAURANT_OWNER`. The authorization middleware accepts
`RESTAURANT` as a convenient alias so API code can use either name.

## Order APIs

- `POST /api/orders` - customer creates an order
- `GET /api/orders/:id` - view an authorized order
- `POST /api/orders/:id/status` - change an order status

Order creation requires an `Idempotency-Key` header. The server validates the
restaurant, item names, quantities, prices, and delivery fee. It calculates
subtotal and total from validated values and does not trust a client total.

The idempotency key is scoped to the authenticated customer. Reusing the same
key with the same request returns the original order. Reusing it with a
different request returns HTTP 409.

The order state machine allows:

- Customer: `PLACED` to `CANCELLED`
- Restaurant owner: `PLACED` to `ACCEPTED`, `ACCEPTED` to `READY`, and
  cancellation from `PLACED` or `ACCEPTED`
- Assigned rider: `READY` to `PICKED_UP`, then `PICKED_UP` to `DELIVERED`
- Admin: authorized forward transitions and cancellation from non-terminal
  states

Status updates use conditional database updates inside transactions so
concurrent requests cannot create invalid transitions.

## Payment webhook

- `POST /api/payments/webhook` - process a signed payment success event

The endpoint expects `X-Signature: t=<unix_seconds>,v1=<hex_signature>`.
The signature is calculated with HMAC-SHA256 over
`<timestamp>.<exact-raw-json-body>`. Timestamp differences greater than five
minutes are rejected.

The webhook payload must contain `id`, `type: "payment.succeeded"`, and
`data.order_id` plus `data.amount`. The amount must exactly match the order
total. Successful events create or update the order's `Payment` record and
record the event in `WebhookEvent` in the same database transaction.

The deployment test secret is `whsec_aiopen_r2_test`. Store the secret in
`PAYMENT_WEBHOOK_SECRET`; do not hardcode it in application code.

## Database models

- **User**: A person or system account. Its role identifies whether it is a
  customer, restaurant owner, rider, or administrator.
- **Restaurant**: A restaurant owned by a user. It can receive many orders.
- **Rider**: A rider profile linked to a user. It can receive offers and be
  assigned to orders.
- **Order**: One customer purchase from one restaurant. It has an order status
  and links to its customer, restaurant, optional rider, items, payment, and
  rider offers.
- **OrderItem**: One food item inside an order, including quantity and exact
  unit price.
- **Payment**: Payment details for one order. Monetary values use PostgreSQL
  `Decimal`, not JavaScript floating-point numbers.
- **RiderOffer**: A rider's offer for an order. A rider can have only one offer
  for the same order.
- **WebhookEvent**: A webhook received from an external provider. The provider
  and event ID are unique together so duplicate webhook deliveries can be
  detected.

The `OrderStatus` enum supports `PLACED`, `ACCEPTED`, `READY`, `PICKED_UP`,
`DELIVERED`, and `CANCELLED`. The schema also uses enums for user roles,
payment statuses, and rider offer statuses.

## Verify the database and migration

1. Put a real PostgreSQL URL in `.env`.
2. Run `npm run db:check`. A success message confirms that Prisma can connect.
3. Run `npm run db:migrate`. Prisma creates and applies the initial migration.
4. Run `npm run db:studio` to inspect the tables and records in a browser.

No migration was created in this workspace because no valid PostgreSQL
connection URL was available. The schema was validated and the Prisma client
was generated without using real credentials.

## Redis setup

Redis stores temporary rider coordinates and last-seen timestamps. PostgreSQL
remains the persistent source for rider and account records.

For Docker-based development:

```bash
docker run --name tomato-live-redis -p 6379:6379 -d redis:7-alpine
```

For Windows with WSL Ubuntu:

```powershell
wsl -d Ubuntu
```

Inside Ubuntu:

```bash
sudo apt-get update
sudo apt-get install redis-server
redis-server --daemonize yes
redis-cli ping
```

`redis-cli ping` should return `PONG`. The Redis server listens on
`127.0.0.1:6379`, which is reachable from Windows for the local setup.

Set the following in `.env`:

```text
REDIS_URL=redis://127.0.0.1:6379
REDIS_KEY_PREFIX=tomato-live:
REDIS_CONNECT_TIMEOUT=10000
REDIS_MAX_RETRIES=1
```

For a managed deployment, set `REDIS_URL` to the provider's Redis URL. A TLS
provider URL normally starts with `rediss://`. Do not commit real Redis
credentials.

Location updates use Redis GEO and a last-seen hash. A rider is considered
offline when no location update has been received for 60 seconds. GPS pings
are not written to PostgreSQL.

## Rider location API

- `POST /api/riders/:id/location` - update a rider's location

The authenticated rider may update only their own rider record. An admin may
update any rider record. The body must contain numeric `latitude` and
`longitude` values.

The reusable `findNearbyOnlineRiders` service accepts a latitude, longitude,
radius, and unit (`km` or `m`). It searches Redis GEO, removes riders whose
last-seen timestamp is older than 60 seconds, then loads rider details from
PostgreSQL.

## Live order tracking with SSE

- `GET /api/orders/:id/track` - open a Server-Sent Events stream

The endpoint requires the same order access rules as `GET /api/orders/:id`.
The customer who placed the order, its restaurant owner, assigned rider, and
an admin can open the stream.

The connection sends an initial `snapshot` event containing the order status,
assigned rider ID, latest rider location, and estimated arrival time. Later
events are:

- `status` - order status changed
- `assignment` - a rider was assigned
- `location` - assigned rider location changed
- `eta` - estimated arrival changed
- `error` - live tracking temporarily unavailable

Example:

```bash
curl -N \
  -H "Authorization: Bearer <access-token>" \
  http://localhost:3000/api/orders/<order-id>/track
```

The stream uses Redis Pub/Sub for updates across multiple API instances.
Rider coordinates still come from the existing Redis GEO location data.
PostgreSQL is used only to load order and account details; GPS pings are not
written to PostgreSQL.

ETA uses the straight-line distance between the assigned rider and delivery
coordinates at an average speed of 30 km/h. If either coordinate or the rider
location is missing, the ETA is `null` rather than a fabricated value.

## Smart rider dispatch

- `GET /api/riders/:id/offers` - list pending offers for a rider
- `POST /api/riders/:id/offers/:offerId/accept` - accept an offer
- `POST /api/riders/:id/offers/:offerId/reject` - reject an offer

When an order reaches `READY`, the HTTP request queues a dispatch job. A
BullMQ worker performs the Redis GEO search and creates a 30-second offer.
The worker retries failed jobs and uses an order-based job ID to prevent
duplicate dispatch.

Start the API and worker in separate terminals:

```bash
npm start
npm run worker:dispatch
```

For development, use `npm run dev` for the API and
`npm run worker:dispatch` for the worker. Both processes require the same
`REDIS_URL` and PostgreSQL `DATABASE_URL`.

To stop the worker safely, press `Ctrl+C` in its terminal. The worker closes
the BullMQ worker, its Redis connection, and the Prisma connection.

Offer expiry and rejection enqueue a new dispatch job. PostgreSQL row locks,
conditional updates, unique offer constraints, and rider capacity checks
prevent one order from being assigned twice or one rider from exceeding
capacity.

## Redis runtime integration tests

The runtime suite uses the real local Redis server and the existing local test
database. It is intentionally opt-in so the normal Jest suite does not require
Redis.

Prerequisites:

- Redis responds to `redis-cli ping`
- The local test database is migrated and available
- `REDIS_URL` is configured in `.env`
- `DATABASE_URL` is configured in `.env.test`

Run the real Redis/BullMQ/Pub/Sub integration suite from PowerShell:

```powershell
$env:REDIS_RUNTIME_TESTS='true'
npm run test:jest -- --runTestsByPath jest/redis-runtime.spec.js
Remove-Item Env:REDIS_RUNTIME_TESTS
```

The suite verifies Redis PING, GEO location and offline filtering, automatic
BullMQ dispatch after READY, rider offer assignment, and actual Redis Pub/Sub
delivery to SSE tracking.

Stop the local Redis server when finished:

```bash
redis-cli shutdown
```

## API rate limiting

API rate limits are stored in Redis so limits are shared across multiple API
instances. Authentication, order creation, rider location updates, AI support,
payment webhooks, and general API requests have separate policies.

Default limits:

- General API: 300 requests per 60 seconds per IP
- Authentication login/register: 10 requests per 15 minutes per IP
- Order creation: 30 requests per 60 seconds per authenticated user
- Rider location updates: 120 requests per 60 seconds per authenticated user
- AI support: 20 requests per 60 seconds per authenticated user
- Payment webhook: 100 requests per 60 seconds per IP

The limiter returns HTTP 429 with `X-RateLimit-Limit`,
`X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `Retry-After` headers.
Health checks and Swagger documentation are intentionally excluded.

Redis failures fail closed: the API returns HTTP 503 with the existing
`{ "error": { "message": ... } }` response shape. This prevents an unavailable
Redis service from silently disabling protection. Worker processes do not pass
through HTTP rate limiting.

Environment variables:

```text
RATE_LIMIT_ENABLED=true
RATE_LIMIT_GENERAL_MAX=300
RATE_LIMIT_GENERAL_WINDOW_MS=60000
RATE_LIMIT_AUTH_MAX=10
RATE_LIMIT_AUTH_WINDOW_MS=900000
RATE_LIMIT_ORDER_MAX=30
RATE_LIMIT_ORDER_WINDOW_MS=60000
RATE_LIMIT_LOCATION_MAX=120
RATE_LIMIT_LOCATION_WINDOW_MS=60000
RATE_LIMIT_SUPPORT_MAX=20
RATE_LIMIT_SUPPORT_WINDOW_MS=60000
RATE_LIMIT_PAYMENT_MAX=100
RATE_LIMIT_PAYMENT_WINDOW_MS=60000
```

`RATE_LIMIT_ENABLED` defaults to true outside test mode. Test mode disables
rate limiting unless the variable is explicitly set to `true`, which keeps
existing unit suites independent from Redis.

## Load and concurrency testing

The load harness is opt-in and uses the local test database and real Redis. It
starts the API and standalone dispatch worker as separate processes.

The default configuration simulates 200 orders, 100 riders, 2 customers,
1 restaurant, and rider capacity 2. It uses concurrent order creation,
location updates, payment webhooks, READY transitions, worker dispatch,
offer acceptance, rejection, expiration, and concurrent acceptance checks.

Run the default simulation:

```bash
npm run test:load
```

Run the sustained 120-second mode:

```bash
npm run test:load:sustained
```

Run the actual 30-second offer expiry integration test:

```bash
npm run test:expiry
```

Run a smaller diagnostic:

```powershell
$env:LOAD_ORDERS='10'
$env:LOAD_RIDERS='10'
$env:LOAD_LOCATION_UPDATES='10'
$env:LOAD_EXPIRY_TEST='true'
npm run test:load
Remove-Item Env:LOAD_ORDERS, Env:LOAD_RIDERS, Env:LOAD_LOCATION_UPDATES, Env:LOAD_EXPIRY_TEST
```

Configurable variables:

- `LOAD_ORDERS` - order count; default `200`
- `LOAD_RIDERS` - rider count; default `100`
- `LOAD_RESTAURANTS` - restaurant count; default `1`
- `LOAD_CUSTOMERS` - customer count; default `2`
- `LOAD_RIDER_CAPACITY` - rider capacity; default `2`
- `LOAD_CONCURRENT_REQUESTS` - request concurrency; default `5`
- `LOAD_LOCATION_UPDATES` - location update count; default `100`
- `LOAD_TARGET_DURATION_MS` - target duration; default `120000`
- `LOAD_MODE` - `benchmark` or `sustained`; default `benchmark`
- `LOAD_SUSTAINED_MAX_ORDERS` - bounded maximum orders in sustained mode;
  default `200`
- `LOAD_SUSTAINED_ORDER_INTERVAL_MS` - pacing interval for each sustained
  order worker; default `3000`
- `LOAD_SUSTAINED_LOCATION_INTERVAL_MS` - pacing interval for sustained
  location batches; default `500`
- `LOAD_SUSTAINED_LOCATION_BATCH` - riders updated per sustained location
  batch; default `10`
- `LOAD_API_PORT` - standalone API port; default `3100`
- `LOAD_OFFER_TIMEOUT_MS` - pending-offer timeout; default `45000`
- `LOAD_REJECT_TEST` - test offer rejection; default `true`
- `LOAD_EXPIRY_TEST` - test offer expiration; default `true`
- `LOAD_CONCURRENT_ACCEPT_TEST` - test concurrent acceptance; default `true`

The harness prints measured request, response-time, dispatch, assignment,
location throughput, and database invariant metrics. It cleans only records
created by the current run and removes only matching queue jobs and rider GEO
keys.

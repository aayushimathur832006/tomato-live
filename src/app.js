const express = require('express');
const cors = require('cors');

const routes = require('./routes');
const docsRoutes = require('./routes/docs.routes');
const { getEnvironment } = require('./config/environment');
const notFoundMiddleware = require('./middleware/not-found.middleware');
const errorMiddleware = require('./middleware/error.middleware');

const app = express();
const environment = getEnvironment();

app.use(cors({ origin: environment.corsOrigin }));
app.use(
  '/api/payments/webhook',
  express.raw({
    type: 'application/json',
    limit: '100kb',
  })
);
app.use(express.json());

app.use('/api', routes);
app.use('/docs', docsRoutes);

app.use(notFoundMiddleware);
app.use(errorMiddleware);

module.exports = app;

const express = require('express');
const swaggerUi = require('swagger-ui-express');

const openApiSpec = require('../config/openapi');

const router = express.Router();

router.get('/', swaggerUi.setup(openApiSpec));
router.use('/', swaggerUi.serve);

module.exports = router;

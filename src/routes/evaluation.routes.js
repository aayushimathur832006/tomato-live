const express = require('express');

const evaluationController = require('../controllers/evaluation.controller');

const router = express.Router();

router.post('/actors', evaluationController.createActors);

module.exports = router;

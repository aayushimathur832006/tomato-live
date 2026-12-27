const app = require('./app');
const { getEnvironment } = require('./config/environment');
const { closeDispatchQueue } = require('./config/queue');
const { disconnectDatabase } = require('./config/database');
const { disconnectRedis } = require('./config/redis');

const environment = getEnvironment();

const server = app.listen(environment.port, () => {
  console.log(
    `${environment.appName} is running on http://localhost:${environment.port}`
  );
});

async function shutdown(signal) {
  console.log(`${signal} received. Closing the server.`);

  server.close(async (error) => {
    if (error) {
      console.error('Failed to close the server.', error);
      process.exitCode = 1;
      return;
    }

    try {
      await Promise.all([
        closeDispatchQueue(),
        disconnectDatabase(),
        disconnectRedis(),
      ]);
      console.log('Server closed.');
    } catch (queueError) {
      console.error('Failed to close the dispatch queue.', queueError);
      process.exitCode = 1;
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

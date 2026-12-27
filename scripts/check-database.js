const {
  connectDatabase,
  disconnectDatabase,
} = require('../src/config/database');

async function checkDatabase() {
  try {
    await connectDatabase();
    console.log('Database connection successful.');
  } catch (error) {
    console.error('Database connection failed.');
    if (error && error.errorCode) {
      console.error(`Prisma error code: ${error.errorCode}`);
    }
    process.exitCode = 1;
  } finally {
    await disconnectDatabase();
  }
}

checkDatabase();

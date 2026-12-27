const path = require('path');
const { spawnSync } = require('child_process');

process.env.NODE_ENV = 'test';

const {
  loadTestEnvironment,
  runWithTestDatabaseSafety,
} = require('./test-database-safety');

loadTestEnvironment();

const prismaCli = require.resolve('prisma/build/index.js');
const projectRoot = path.resolve(__dirname, '..');
const args = process.argv.slice(2);

if (args.length === 0) {
  console.error('A Prisma command is required.');
  process.exitCode = 1;
} else {
  const result = runWithTestDatabaseSafety(
    process.env.DATABASE_URL,
    () => spawnSync(
      process.execPath,
      [prismaCli, ...args],
      {
        cwd: projectRoot,
        env: process.env,
        stdio: 'inherit',
      }
    )
  );

  if (result.error) {
    console.error('Failed to start Prisma.', result.error);
    process.exitCode = 1;
  } else {
    process.exitCode = result.status === null ? 1 : result.status;
  }
}

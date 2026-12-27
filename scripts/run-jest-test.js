const path = require('path');
const { spawnSync } = require('child_process');

process.env.NODE_ENV = 'test';

const {
  loadTestEnvironment,
  runWithTestDatabaseSafety,
} = require('./test-database-safety');

loadTestEnvironment();

const jestCli = require.resolve('jest/bin/jest');
const projectRoot = path.resolve(__dirname, '..');
const result = runWithTestDatabaseSafety(
  process.env.DATABASE_URL,
  () => spawnSync(
    process.execPath,
    [
      jestCli,
      '--runInBand',
      '--testMatch=**/jest/*.spec.js',
      ...process.argv.slice(2),
    ],
    {
      cwd: projectRoot,
      env: process.env,
      stdio: 'inherit',
    }
  )
);

if (result.error) {
  console.error('Failed to start Jest.', result.error);
  process.exitCode = 1;
} else {
  process.exitCode = result.status === null ? 1 : result.status;
}

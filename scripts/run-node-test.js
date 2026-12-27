const path = require('path');
const { spawnSync } = require('child_process');

process.env.NODE_ENV = 'test';

const {
  loadTestEnvironment,
  runWithTestDatabaseSafety,
} = require('./test-database-safety');

loadTestEnvironment();

const projectRoot = path.resolve(__dirname, '..');
const testFiles = [
  'test/health.test.js',
  'test/auth.test.js',
];
const args = process.argv.slice(2);

const result = runWithTestDatabaseSafety(
  process.env.DATABASE_URL,
  () => spawnSync(
    process.execPath,
    [
      '--test',
      ...args,
      ...testFiles,
    ],
    {
      cwd: projectRoot,
      env: process.env,
      stdio: 'inherit',
    }
  )
);

if (result.error) {
  console.error('Failed to start Node tests.', result.error);
  process.exitCode = 1;
} else {
  process.exitCode = result.status === null ? 1 : result.status;
}

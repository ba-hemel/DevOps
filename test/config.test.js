'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { readEnv, LOG_LEVELS } = require('../src/config');
const pkg = require('../package.json');

test('defaults are used when no environment is set', () => {
  const config = readEnv({});

  assert.equal(config.port, 3000);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.logLevel, 'info');
  assert.equal(config.environment, 'development');
  assert.equal(config.version, pkg.version);
  assert.equal(config.service, pkg.name);
  assert.equal(config.shutdownTimeoutMs, 10000);
  assert.ok(Object.isFrozen(config), 'config must be immutable once built');
});

test('every documented variable is read from the environment', () => {
  const config = readEnv({
    PORT: '8080',
    HOST: '127.0.0.1',
    LOG_LEVEL: 'debug',
    ENVIRONMENT: 'production',
    APP_VERSION: '2.3.4',
    SERVICE_NAME: 'my-service',
    SHUTDOWN_TIMEOUT_MS: '5000',
    NODE_ENV: 'production',
  });

  assert.equal(config.port, 8080);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.logLevel, 'debug');
  assert.equal(config.environment, 'production');
  assert.equal(config.version, '2.3.4');
  assert.equal(config.service, 'my-service');
  assert.equal(config.shutdownTimeoutMs, 5000);
  assert.equal(config.nodeEnv, 'production');
});

test('LOG_LEVEL is case-insensitive', () => {
  assert.equal(readEnv({ LOG_LEVEL: 'WARN' }).logLevel, 'warn');
});

test('NODE_ENV is the fallback for ENVIRONMENT', () => {
  assert.equal(readEnv({ NODE_ENV: 'stage' }).environment, 'stage');
  assert.equal(readEnv({ NODE_ENV: 'stage', ENVIRONMENT: 'beta' }).environment, 'beta');
});

test('an invalid PORT fails fast with a clear message', () => {
  for (const bad of ['abc', '0', '-1', '70000', '80.5']) {
    assert.throws(
      () => readEnv({ PORT: bad }),
      (err) => err.name === 'ConfigError' && /PORT must be an integer/.test(err.message),
      `PORT=${bad} should be rejected`,
    );
  }
});

test('an invalid LOG_LEVEL fails fast and lists the valid options', () => {
  assert.throws(
    () => readEnv({ LOG_LEVEL: 'verbose' }),
    (err) => err.name === 'ConfigError' && err.message.includes(LOG_LEVELS.join('|')),
  );
});

test('an invalid SHUTDOWN_TIMEOUT_MS is rejected', () => {
  assert.throws(() => readEnv({ SHUTDOWN_TIMEOUT_MS: '-5' }), /SHUTDOWN_TIMEOUT_MS/);
});

test('all problems are reported at once, not one per restart', () => {
  assert.throws(
    () => readEnv({ PORT: 'nope', LOG_LEVEL: 'loud' }),
    (err) => {
      assert.equal(err.details.length, 2);
      assert.match(err.message, /PORT/);
      assert.match(err.message, /LOG_LEVEL/);
      return true;
    },
  );
});

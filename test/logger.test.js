'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createLogger } = require('../src/logger');
const { memoryStream } = require('./helpers');

function loggerWith(level = 'trace') {
  const stream = memoryStream();
  return {
    stream,
    logger: createLogger({
      level,
      service: 'test-service',
      version: '1.2.3',
      environment: 'test',
      stream,
    }),
  };
}

test('every line is a single JSON object with the standard fields', () => {
  const { stream, logger } = loggerWith();
  logger.info('hello');
  logger.warn('careful');
  logger.error('broke');

  const records = stream.records();
  assert.equal(records.length, 3);
  for (const record of records) {
    assert.deepEqual(
      ['level', 'time', 'msg', 'service', 'version', 'environment', 'pid'].every((k) => k in record),
      true,
      `missing a standard field: ${JSON.stringify(record)}`,
    );
    assert.equal(record.service, 'test-service');
    assert.equal(record.version, '1.2.3');
    assert.equal(record.environment, 'test');
    assert.ok(!Number.isNaN(Date.parse(record.time)));
  }
  assert.deepEqual(records.map((r) => r.level), ['info', 'warn', 'error']);
});

test('structured fields are preserved on the record', () => {
  const { stream, logger } = loggerWith();
  logger.info('request completed', { method: 'GET', status: 200, duration_ms: 3.5 });

  const [record] = stream.records();
  assert.equal(record.msg, 'request completed');
  assert.equal(record.method, 'GET');
  assert.equal(record.status, 200);
  assert.equal(record.duration_ms, 3.5);
});

test('LOG_LEVEL filters out lower-severity records', () => {
  const { stream, logger } = loggerWith('warn');
  logger.debug('nope');
  logger.info('nope');
  logger.warn('yes');
  logger.error('yes');

  assert.deepEqual(stream.records().map((r) => r.level), ['warn', 'error']);
});

test('silent level suppresses all output', () => {
  const { stream, logger } = loggerWith('silent');
  logger.fatal('nothing');
  assert.equal(stream.lines.length, 0);
});

test('errors are serialised into name/message/stack', () => {
  const { stream, logger } = loggerWith();
  logger.error('boom', { error: new Error('kaboom') });

  const [record] = stream.records();
  assert.equal(record.error.name, 'Error');
  assert.equal(record.error.message, 'kaboom');
  assert.match(record.error.stack, /kaboom/);
});

test('credential-looking fields are redacted', () => {
  const { stream, logger } = loggerWith();
  logger.info('auth attempt', {
    user: 'alice',
    password: 'hunter2',
    authorization: 'Bearer abc',
    nested: { apiKey: 'secret', token: 'xyz' },
  });

  const [record] = stream.records();
  assert.equal(record.user, 'alice');
  assert.equal(record.password, '[redacted]');
  assert.equal(record.authorization, '[redacted]');
  assert.equal(record.nested.apiKey, '[redacted]');
  assert.equal(record.nested.token, '[redacted]');
});

test('circular structures cannot crash the logger', () => {
  const { stream, logger } = loggerWith();
  const cyclic = { name: 'loop' };
  cyclic.self = cyclic;

  assert.doesNotThrow(() => logger.info('cyclic', { cyclic }));
  assert.equal(stream.records()[0].msg, 'cyclic');
});

test('the access-log middleware emits one record per request', async (t) => {
  const { startTestServer } = require('./helpers');
  const srv = await startTestServer({ env: { LOG_LEVEL: 'info' } });
  t.after(() => srv.close());

  await srv.get('/');
  await srv.get('/missing');

  // res.on('finish') fires after the response is flushed; give it a tick.
  await new Promise((r) => setTimeout(r, 50));

  const messages = srv.stream.records().filter((r) => /^request /.test(r.msg));
  assert.ok(messages.length >= 2, `expected access log lines, got ${JSON.stringify(messages)}`);

  const ok200 = messages.find((r) => r.status === 200);
  assert.equal(ok200.path, '/');
  assert.equal(ok200.method, 'GET');
  assert.equal(typeof ok200.duration_ms, 'number');

  const rejected = messages.find((r) => r.status === 404);
  assert.equal(rejected.level, 'warn', '4xx must be logged at warn');
});

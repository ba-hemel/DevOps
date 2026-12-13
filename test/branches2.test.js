'use strict';

/** Remaining uncovered branches: getConfig() caching, 5xx access logs. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { getConfig } = require('../src/config');
const { createLogger } = require('../src/logger');
const { memoryStream } = require('./helpers');

function fakeReq(statusCode, path = '/x') {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  const req = {
    method: 'GET',
    originalUrl: path,
    ip: '10.0.0.1',
    get: () => 'test-agent',
  };
  return { req, res };
}

test('getConfig() reads process.env once and caches the result', () => {
  const first = getConfig();
  const second = getConfig();

  assert.equal(first, second, 'the same frozen object must be returned');
  assert.ok(Object.isFrozen(first));
  assert.equal(typeof first.port, 'number');
});

test('a 5xx response is access-logged at error level', () => {
  const stream = memoryStream();
  const logger = createLogger({ level: 'debug', service: 's', version: '1', environment: 't', stream });

  const { req, res } = fakeReq(500, '/explode');
  logger.middleware()(req, res, () => {});
  res.emit('finish');

  const [record] = stream.records();
  assert.equal(record.level, 'error');
  assert.equal(record.msg, 'request failed');
  assert.equal(record.status, 500);
  assert.equal(record.path, '/explode');
});

test('the query string is stripped from the logged path', () => {
  const stream = memoryStream();
  const logger = createLogger({ level: 'debug', service: 's', version: '1', environment: 't', stream });

  const { req, res } = fakeReq(200, '/search?q=secret');
  logger.middleware()(req, res, () => {});
  res.emit('finish');

  assert.equal(stream.records()[0].path, '/search');
});

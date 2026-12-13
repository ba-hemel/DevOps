'use strict';

/** Coverage for the exported error handler (500 path) in app.js. */

const test = require('node:test');
const assert = require('node:assert/strict');

const { errorHandler, routeLabel } = require('../src/app');
const { createLogger } = require('../src/logger');
const { memoryStream } = require('./helpers');

function fakeRes() {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

test('the error handler logs and returns a generic 500', () => {
  const stream = memoryStream();
  const logger = createLogger({ level: 'debug', service: 's', version: '1', environment: 't', stream });
  const handler = errorHandler(logger);

  const res = fakeRes();
  handler(new Error('kaboom'), { originalUrl: '/boom' }, res, () => {});

  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: 'Internal Server Error' });

  // The stack is logged server-side, never returned to the client.
  const record = stream.records().find((r) => r.msg === 'unhandled request error');
  assert.ok(record);
  assert.equal(record.path, '/boom');
  assert.equal(record.error.message, 'kaboom');
});

test('routeLabel uses the matched route pattern, not the raw URL', () => {
  assert.equal(routeLabel({ route: { path: '/' }, baseUrl: '' }), '/');
  assert.equal(routeLabel({ route: { path: '/health' }, baseUrl: '' }), '/health');
  assert.equal(routeLabel({ route: { path: '/items' }, baseUrl: '/v1' }), '/v1/items');
  assert.equal(routeLabel({ path: '/anything' }), '<unmatched>');
});

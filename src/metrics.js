'use strict';

/**
 * Prometheus metrics registry: HTTP request counter, error counter and a
 * latency histogram, plus default Node.js process/runtime metrics.
 */

const client = require('prom-client');

function createMetrics({ service, version }) {
  const registry = new client.Registry();

  registry.setDefaultLabels({ service, version });

  // CPU, memory, event-loop lag, GC, active handles...
  client.collectDefaultMetrics({ register: registry });

  const requestsTotal = new client.Counter({
    name: 'http_requests_total',
    help: 'Total number of HTTP requests received.',
    labelNames: ['method', 'route', 'status_code'],
    registers: [registry],
  });

  const errorsTotal = new client.Counter({
    name: 'http_errors_total',
    help: 'Total number of HTTP responses with status >= 400.',
    labelNames: ['method', 'route', 'status_code'],
    registers: [registry],
  });

  const requestDuration = new client.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request latency in seconds.',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  const buildInfo = new client.Gauge({
    name: 'app_build_info',
    help: 'Always 1; carries the running version and environment as labels.',
    labelNames: ['version', 'environment'],
    registers: [registry],
  });

  return { registry, requestsTotal, errorsTotal, requestDuration, buildInfo };
}

module.exports = { createMetrics };

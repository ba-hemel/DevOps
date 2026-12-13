'use strict';

/**
 * Express application factory. Pure: takes config + logger + metrics and
 * returns an app with no side effects, so tests can build one per case.
 */

const express = require('express');

/**
 * Matched route pattern, never the raw URL: an unmatched path (scanner
 * traffic, typos) collapses into one label so label cardinality stays bounded.
 */
function routeLabel(req) {
  if (!req.route) return '<unmatched>';
  return (req.baseUrl || '') + (req.route.path || '') || '/';
}

function createApp({ config, logger, metrics, readinessCheck = null }) {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use(logger.middleware());

  const { registry, requestsTotal, errorsTotal, requestDuration, buildInfo } = metrics;
  buildInfo.set({ version: config.version, environment: config.environment }, 1);

  // Instrument every request except the scrape itself, otherwise Prometheus
  // polling inflates your own request rate and error ratio.
  app.use((req, res, next) => {
    if (req.path === '/metrics') return next();

    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const labels = {
        method: req.method,
        route: routeLabel(req),
        status_code: String(res.statusCode),
      };
      requestsTotal.inc(labels);
      requestDuration.observe(labels, seconds);
      if (res.statusCode >= 400) errorsTotal.inc(labels);
    });
    next();
  });

  app.get('/', (req, res) => {
    res.json({
      message: 'Hello from DevOps Task!',
      status: 'running',
      version: config.version,
    });
  });

  /**
   * Liveness + readiness in one endpoint: 200 when the process can serve,
   * 503 when a dependency check fails. Kubernetes uses the same path for both
   * probes unless the deep check grows expensive enough to split them.
   */
  app.get('/health', async (req, res) => {
    const payload = {
      status: 'ok',
      uptime_seconds: Number(process.uptime().toFixed(3)),
      version: config.version,
      environment: config.environment,
      timestamp: new Date().toISOString(),
      checks: { process: 'ok' },
    };

    try {
      if (readinessCheck) payload.checks.dependencies = await readinessCheck();
      res.status(200).json(payload);
    } catch (err) {
      payload.status = 'error';
      payload.checks.dependencies = `failed: ${err.message}`;
      logger.error('readiness check failed', { error: err });
      res.status(503).json(payload);
    }
  });

  app.get('/metrics', async (req, res) => {
    try {
      res.set('Content-Type', registry.contentType);
      res.end(await registry.metrics());
    } catch (err) {
      logger.error('metrics collection failed', { error: err });
      res.status(500).type('text/plain').send('# metrics unavailable\n');
    }
  });

  app.use((req, res) => {
    res.status(404).json({ error: 'Not Found', path: req.originalUrl });
  });

  app.use(errorHandler(logger));

  return app;
}

/**
 * Terminal error handler. Exported (rather than inlined) so it can be unit
 * tested directly: a 500 from a failing route is hard to trigger through a
 * healthy app, but easy to assert on with a fake req/res.
 */
function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    logger.error('unhandled request error', { error: err, path: req.originalUrl });
    res.status(500).json({ error: 'Internal Server Error' });
  };
}

module.exports = { createApp, routeLabel, errorHandler };

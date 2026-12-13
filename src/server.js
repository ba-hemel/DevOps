'use strict';

/**
 * Process entrypoint: config from env -> logger -> metrics -> app -> listen.
 * Every lifecycle event is a structured JSON line on stdout; SIGTERM/SIGINT
 * trigger a graceful drain.
 */

const { readEnv, getConfig } = require('./config');
const { createLogger } = require('./logger');
const { createMetrics } = require('./metrics');
const { createApp } = require('./app');
const { createShutdownHandler } = require('./shutdown');

const EX_CONFIG = 78;

function failFast(err) {
  // Logging is not configured yet, but the failure must still be
  // machine-readable rather than a bare stack trace.
  process.stderr.write(
    JSON.stringify({
      level: 'fatal',
      time: new Date().toISOString(),
      msg: 'invalid configuration',
      errors: err.details || [err.message],
    }) + '\n',
  );
  process.exit(EX_CONFIG);
}

function main(env = process.env) {
  let config;
  try {
    config = readEnv(env);
  } catch (err) {
    failFast(err);
    return null;
  }

  const logger = createLogger({
    level: config.logLevel,
    service: config.service,
    version: config.version,
    environment: config.environment,
  });

  const metrics = createMetrics({ service: config.service, version: config.version });
  const app = createApp({ config, logger, metrics });

  const server = app.listen(config.port, config.host, () => {
    logger.info('server listening', {
      host: config.host,
      port: config.port,
      log_level: config.logLevel,
      node_version: process.version,
    });
  });

  server.on('error', (err) => {
    logger.fatal('server error', { error: err });
    process.exit(1);
  });

  const { shutdown } = createShutdownHandler({
    server,
    logger,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
  });

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled promise rejection', { error: reason });
  });
  process.on('uncaughtException', (err) => {
    logger.fatal('uncaught exception, exiting', { error: err });
    process.exit(1);
  });

  return { app, server, logger, config, shutdown };
}

if (require.main === module) {
  main();
}

module.exports = { main, failFast, EX_CONFIG, getConfig };

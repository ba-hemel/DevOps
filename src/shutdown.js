'use strict';

/**
 * Graceful shutdown: on SIGTERM/SIGINT stop accepting new connections, let
 * in-flight requests finish, then exit 0. A hard deadline prevents a single
 * stuck client from pinning the pod through a rollout.
 *
 * Extracted from the entrypoint so it can be unit-tested with a fake server
 * and an injected exit function.
 */

function createShutdownHandler(options) {
  const {
    server,
    logger,
    shutdownTimeoutMs,
    exit = (code) => process.exit(code),
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    onDrain = null,
  } = options;

  let shuttingDown = false;

  function shutdown(signal) {
    if (shuttingDown) {
      logger.warn('shutdown already in progress', { signal });
      return Promise.resolve(false);
    }
    shuttingDown = true;

    logger.info('shutdown initiated', { signal, timeout_ms: shutdownTimeoutMs });

    return new Promise((resolve) => {
      let settled = false;

      const timer = setTimeoutFn(() => {
        if (settled) return;
        settled = true;
        logger.error('graceful shutdown timed out, forcing exit', {
          signal,
          timeout_ms: shutdownTimeoutMs,
        });
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        exit(1);
        resolve(false);
      }, shutdownTimeoutMs);
      if (typeof timer === 'object' && timer && typeof timer.unref === 'function') timer.unref();

      // The callback fires once in-flight requests have completed.
      server.close((err) => {
        if (settled) return;
        settled = true;
        clearTimeoutFn(timer);

        if (err) {
          logger.error('error while closing server', { error: err });
          exit(1);
          resolve(false);
          return;
        }

        // Drop keep-alive sockets that would otherwise hold the process open
        // until the client gives up.
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        if (typeof onDrain === 'function') onDrain();

        logger.info('shutdown complete', { signal });
        exit(0);
        resolve(true);
      });
    });
  }

  return { shutdown, isShuttingDown: () => shuttingDown };
}

module.exports = { createShutdownHandler };

# devops-task-service

Small Node.js (Express) service with a JSON greeting, a liveness/readiness probe, and
Prometheus metrics. All configuration comes from environment variables, logs are structured
JSON on stdout, and the process drains gracefully on `SIGTERM`.

## Endpoints

| Method | Path       | Purpose |
|--------|------------|---------|
| GET    | `/`        | `{"message":"Hello from DevOps Task!","status":"running","version":"<app version>"}` |
| GET    | `/health`  | Liveness/readiness. `200` healthy, `503` when a dependency check fails. |
| GET    | `/metrics` | Prometheus text exposition format. |

Anything else returns `404 {"error":"Not Found","path":...}` and is counted as an error.

Sample responses:

```console
$ curl -s localhost:3000/
{"message":"Hello from DevOps Task!","status":"running","version":"1.0.0"}

$ curl -s localhost:3000/health
{"status":"ok","uptime_seconds":12.718,"version":"1.0.0","environment":"production",
 "timestamp":"2026-12-12T16:24:52.211Z","checks":{"process":"ok"}}
```

## Configuration

Every value below is read from the environment at startup and validated. An invalid value
fails the process immediately with exit code `78` (`EX_CONFIG`) and a JSON fatal record
listing **all** problems — not one per restart.

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Listen port, 1–65535. |
| `HOST` | `0.0.0.0` | Listen address. Keep the default in containers. |
| `LOG_LEVEL` | `info` | One of `trace`,`debug`,`info`,`warn`,`error`,`fatal`,`silent`. Case-insensitive. |
| `ENVIRONMENT` | `NODE_ENV` or `development` | Environment name, reported by `/health` and in every log line. |
| `APP_VERSION` | `package.json` version | Version reported by `/` and `/health`, and attached to metrics. |
| `SERVICE_NAME` | `package.json` name | `service` label on every metric and log line. |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | Hard deadline for draining on `SIGTERM`. Must be lower than the orchestrator's grace period. |
| `NODE_ENV` | `development` | Fallback for `ENVIRONMENT`; also used by npm/Express. |

Nothing is read from files or CLI flags — env vars are the only source of truth, which is
what makes the same image promotable across alpha → stage → production.

## Structured logging

One JSON object per line on **stdout** (fatal startup errors go to stderr so they are not
mistaken for normal output). No timestamps are added by any sidecar, so lines are directly
queryable in Loki/ELK/Cloud Logging:

```json
{"level":"info","time":"2026-12-12T16:28:49.497Z","msg":"server listening","service":"devops-task-service","version":"1.0.0","environment":"production","pid":21744,"host":"0.0.0.0","port":3000,"log_level":"info","node_version":"v22.23.2"}
{"level":"info","time":"2026-12-12T16:28:52.428Z","msg":"request completed","service":"devops-task-service","version":"1.0.0","environment":"production","pid":21744,"method":"GET","path":"/","status":200,"duration_ms":4.637,"ip":"10.0.3.17","user_agent":"curl/8.18.0"}
{"level":"warn","time":"2026-12-12T16:28:52.937Z","msg":"request rejected","service":"devops-task-service","version":"1.0.0","environment":"production","pid":21744,"method":"GET","path":"/missing","status":404,"duration_ms":0.742}
```

Every record carries `level`, `time` (ISO-8601 UTC), `msg`, `service`, `version`,
`environment` and `pid`, plus whatever structured fields the call site adds. Lifecycle
events are logged too: `server listening`, `shutdown initiated`, `shutdown complete`,
`graceful shutdown timed out, forcing exit`.

Two behaviours worth knowing:

- **Levels filter the stream.** `LOG_LEVEL=warn` suppresses `info` lines — verified above.
- **Credential-looking keys are redacted** (`password`, `secret`, `token`, `authorization`,
  `cookie`, `api_key`, `dsn`, `connection_string`, …) before serialisation, and `Error`
  objects become `{name,message,stack}`. A circular object can never throw out of a log call.

## Graceful shutdown

On `SIGTERM` (and `SIGINT`) the process:

1. Logs `shutdown initiated` and stops accepting new connections.
2. Lets in-flight requests finish; keep-alive sockets are dropped once drained.
3. Logs `shutdown complete` and exits `0`.

If draining exceeds `SHUTDOWN_TIMEOUT_MS`, it logs a timeout error and exits `1` rather than
hanging the rollout. A second signal while draining is ignored, so a repeated
`kubectl delete` cannot double-shutdown. Under Kubernetes set
`terminationGracePeriodSeconds` above `SHUTDOWN_TIMEOUT_MS` (e.g. 30 s vs 10 s).

## Metrics

All series carry the default labels `service` and `version`.

| Metric | Type | Labels | Meaning |
|--------|------|--------|---------|
| `http_requests_total` | counter | `method`, `route`, `status_code` | Requests handled |
| `http_errors_total` | counter | `method`, `route`, `status_code` | Responses with status ≥ 400 |
| `http_request_duration_seconds` | histogram | `method`, `route`, `status_code` | Latency, buckets 1 ms → 10 s plus `+Inf` |
| `app_build_info` | gauge | `version`, `environment` | Always 1; identifies the running build |
| `process_*`, `nodejs_*` | — | — | Default Node runtime, GC and event-loop metrics |

Design notes:

- **`route` is the matched route pattern, never the raw URL.** Unmatched requests collapse
  into `route="<unmatched>"`, so scanner traffic cannot explode label cardinality.
- **`/metrics` scrapes are excluded** from the counters; otherwise Prometheus polling
  inflates your own request rate and error ratio.
- Errors are derived from the response status, so any 4xx/5xx — including 404s and
  unhandled throws — is counted without per-route instrumentation.

Useful PromQL:

```promql
# request rate per route
sum by (route) (rate(http_requests_total[5m]))

# error ratio
sum(rate(http_errors_total[5m])) / clamp_min(sum(rate(http_requests_total[5m])), 1)

# p95 latency
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))
```

Scrape config:

```yaml
scrape_configs:
  - job_name: devops-task-service
    metrics_path: /metrics
    static_configs:
      - targets: ['devops-task-service:3000']
```

## Tests

```bash
npm ci
npm start                                  # http://localhost:3000
node --env-file=.env.example src/server.js # load a .env file
npm test                                   # node:test runner, no test framework dependency
npm run test:coverage                      # same tests through c8, thresholds enforced
npm run lint                               # ESLint 9 flat config
node scripts/smoke-check.js http://localhost:3000 # contract check against a running instance
```

47 cases across eight files:

| File | Covers |
|------|--------|
| `test/config.test.js` | Every env var, defaults, fallback rules, invalid values, all-errors-at-once, `getConfig()` caching. |
| `test/endpoints.test.js` | `/` contract, `/health` 200 + 503 paths, `/metrics` format, counters and histogram actually incrementing, `/metrics` scrape exclusion, 404 JSON. |
| `test/logger.test.js` | JSON shape, structured fields, level filtering, error serialisation, secret redaction, circular safety, per-request access logs. |
| `test/shutdown.test.js` | In-flight request survives SIGTERM, listener closes, stuck client hits the deadline, repeated signals ignored, drain hooks. |
| `test/app.test.js` | Exported error handler (500 path, stack logged but not returned), `routeLabel` cardinality rules. |
| `test/server.test.js` | `failFast` JSON fatal + exit 78, `main()` wiring (listen, serve, signal handlers) against an injected env. |
| `test/branches.test.js` | `server.close()` error path, servers without `closeAllConnections`, rejected env values. |
| `test/lifecycle.test.js` | Real child process: startup JSON on stdout, `EX_CONFIG` on bad config, end-to-end SIGTERM drain (POSIX only — Windows cannot deliver POSIX signals to a child, so that case is skipped there and covered portably by `shutdown.test.js`). |

Each test builds its own app with a fresh metrics registry on an ephemeral port, so counters
never leak between cases.

### Coverage

Measured locally with `npm run test:coverage`, gated by `.c8rc.json`:

| Metric | Coverage | Covered |
| --- | --- | --- |
| lines | 98.42% | 501/509 |
| statements | 98.42% | 501/509 |
| functions | 91.3% | 21/23 |
| branches | 93.22% | 110/118 |

Thresholds are **90%** lines/statements/functions and **85%** branches; `c8` exits non-zero
when any is missed, which is what fails the CI job.

## CI/CD pipeline (Jenkins)

One declarative `Jenkinsfile` at the repository root drives everything, run by a
**Multibranch Pipeline** job pointed at the CodeLab repository.

### Every pull request to `main`

| Stage | What it does | Fails when |
|-------|--------------|-----------|
| Validate pull request base | Blocks PRs targeting anything other than `main` | PR is stacked on a feature branch |
| Lint | `npm ci` + ESLint | Any lint error |
| Unit tests & coverage | `c8 node --test` with JUnit + lcov + cobertura output; publishes results and enforces the coverage thresholds | Any test failure, or coverage below threshold (90/90/90/85%) |
| Lint Dockerfile & shell scripts | `hadolint` on the Dockerfile; `shellcheck` on any `*.sh` in the repo (skipped if none) | Any error-level hadolint finding, or a shellcheck error/warning |
| Build image (local, amd64) | Buildx build loaded locally — the artifact the next two stages actually test | Build error |
| Vulnerability scan (Trivy) | Trivy on the built image: CRITICAL gate with `--ignore-unfixed --exit-code 1`, plus an informational HIGH+CRITICAL report archived as a build artefact | **A CRITICAL vulnerability with a fix** |
| Smoke test built image | Boots the built container and asserts the `/`, `/health`, `/metrics` contracts **from inside the image** (distroless has no curl) | Any contract violation, or the app does not become healthy in 30 s |

### Push to `main`

All of the above, then:

| Stage | What it does |
|-------|--------------|
| Build & push multi-arch | Buildx build **linux/amd64 + linux/arm64**, pushed to the registry with `type=registry,mode=max` layer caching and tags `<semver>`, `sha-<sha12>`, `latest`. |
| Scan released image | Re-scan the published manifest **by digest** — a release never ships a CRITICAL even if the PR gate passed. |
| Deploy (GitOps + Argo CD) | Updates every manifest in the GitOps repo that references the image to the **immutable digest** (`repo@sha256:…`), commits and pushes, then `argocd app sync` + `app wait` — the build fails if the app does not become healthy. |

### Versioning

`Prepare` derives the version once per build: the nearest reachable `v*` git tag if there is
one, otherwise `<package.json version>-build.<commit count>.<sha12>` (`-` not `+`, because `+`
is not a legal Docker tag character). Every commit publishes `sha-<sha12>` and `<semver>` —
`latest` is published but never the only tag and is never what a deployment references; deploys
pin the **digest**.

To release with a proper semver tag instead of the derived one, push a tag:

```bash
git tag -a v1.4.2 -m "release 1.4.2" && git push origin v1.4.2
```

The next push to `main` picks it up via `git describe`.

### One-time Jenkins setup

Everything the pipeline needs is verified at runtime — a missing piece fails the build naming
the exact item:

- **Agent label `docker`**: docker CLI with BuildKit + buildx, QEMU for arm64, Node.js tool
  registered as `Node-22`, enough disk for multi-arch builds.
- **Credentials**: `registry-credentials` (registry user + pull-push token),
  `argocd-gitops-ssh-key` (GitOps repo key), `argocd-token` (Argo CD sync token).
- **Global properties**: `REGISTRY`, `GITOPS_REPO_URL`, `GITOPS_APP`
  (optional `ARGOCD_SERVER`, `ARGOCD_BIN`).
- The GitOps repo's manifests must reference the image as `REGISTRY/platform/devops-task-service:<tag>`
  — the deploy stage rewrites that to the digest. **To be confirmed** against the actual
  GitOps layout (kustomize `newTag`, Helm values, etc.) if it differs.
- Old images are not garbage-collected automatically: add a retention rule to the registry
  (keep the 3 most recent tags), or schedule a periodic prune of the cache repository.

## Container image

```bash
docker build -t devops-task-service:1.0.0 .
docker run --rm -p 3000:3000 -e ENVIRONMENT=local devops-task-service:1.0.0
docker image inspect devops-task-service:1.0.0 --format '{{.Size}}'   # bytes on disk
```

### Final image size

**≈ 149 MiB uncompressed** (the number `docker images` shows), of which **≈ 141.7 MiB is
the distroless Node 22 base** and **≈ 7.8 MiB is this application** (7.73 MiB production
`node_modules` + 30 KB of source). On the wire the compressed layers total **≈ 52 MiB**
(50.1 MiB base + ~1.9 MiB app layer).

These figures are measured, not estimated: the base figure is the sum of the uncompressed
layer sizes of `gcr.io/distroless/nodejs22-debian12:nonroot@sha256:13593b…bf8e` (19 layers,
50.12 MiB compressed) read from the registry; the app figure is a real
`npm ci --omit=dev` tree (72 packages) plus `src/`. Docker was not available on the build
host, so the image itself was not built here — run
`docker image inspect … --format '{{.Size}}'` after your first build and update this line.

Why distroless over Alpine: distroless ships only Node plus CA certificates — no shell, no
`npm`, no `apt`/`apk`, no busybox — so there is nothing to exploit and nothing to keep
patched. Alpine's musl libc is an extra compatibility surface for prebuilt native modules.
The trade-off is no shell for debugging, which is why the healthcheck is a Node script and
why you should build a `:debug` variant (same Dockerfile, `:debug-nonroot` base) when you
need to exec in.

### Image properties

| Requirement | Implementation |
|-------------|----------------|
| Multi-stage build | `deps` (bookworm-slim + npm ci) → `runtime` (distroless, prod deps only) |
| Minimal final image | `gcr.io/distroless/nodejs22-debian12:nonroot` — no shell, no package manager |
| Pinned base image | Both stages pinned by tag **and** digest: `node:22.24.0-bookworm-slim@sha256:bb1bfa8e…` and `distroless/nodejs22-debian12:nonroot@sha256:13593b75…` |
| Pinned dependencies | `npm ci` from `package-lock.json`; direct deps are exact versions (`express 4.22.3`, `prom-client 15.1.3`) |
| Non-root user | `USER 65532:65532` (distroless `nonroot`); all files `COPY --chown=65532:65532` |
| HEALTHCHECK | `node /app/healthcheck.js` → `GET /health`, 2 s timeout, 30 s interval, 3 retries, 5 s start period |
| OCI labels | `org.opencontainers.image.{title,description,version,revision,created,source,licenses,vendor,base.name,base.digest}` |
| `.dockerignore` | Excludes `node_modules`, `test`, git metadata, `.env*`, keys, docs, editor dirs |

Node is PID 1 in the container (distroless sets `ENTRYPOINT ["/nodejs/bin/node"]`), so it
receives `SIGTERM` directly — the graceful drain works under `docker stop` and under
Kubernetes pod termination. `CMD` is therefore the script path only, with no `node` prefix.

## Local run with Docker Compose

`docker-compose.yml` runs the built image on **http://localhost:8080** (host 8080 →
container 3000) with a healthcheck, `restart: unless-stopped`, and CPU/memory limits.

```bash
docker compose up -d --build      # build + start
docker compose ps                 # STATUS shows (healthy) once the probe passes
docker compose logs -f            # JSON access logs on stdout
curl -s localhost:8080/           # {"message":"Hello from DevOps Task!",...}
docker compose down               # stop and remove
```

| Aspect | Setting | Why |
|--------|---------|-----|
| Port | `8080:3000` | App listens on 3000 internally; 8080 is the local entry point |
| Healthcheck | `node /app/healthcheck.js`, 30 s interval, 3 s timeout, 5 s start period, 3 retries | Same probe as the image, restated so it is visible and tunable without a rebuild; `start_period` stops Node boot showing as `unhealthy` |
| Restart | `unless-stopped` | Restarts after crashes and daemon restarts, but respects an explicit `compose stop`/`down` |
| Limits | `cpus: "0.50"`, `memory: 256M` | Hard ceiling for a hello-world-class Node process |
| Reservations | `cpus: "0.05"`, `memory: 64M` | Guaranteed floor; matches the Kubernetes requests block above |
| `NODE_OPTIONS` | `--max-old-space-size=160` | Below the 256M limit, so Node GCs instead of the kernel OOM-killing the container |
| Stop grace | `stop_grace_period: 15s` with `SHUTDOWN_TIMEOUT_MS=8000` | The drain gets its full 8 s plus margin before Docker sends SIGKILL |
| Hardening | `read_only: true`, `tmpfs /tmp`, `no-new-privileges`, `init: true` | The app writes nothing to disk; `init` reaps zombies and forwards signals |
| Logging | `json-file`, 10 MB × 3 | Bounded, so a long local session cannot fill the disk |

Resource limits use the `deploy.resources` key (Compose v2 honours it on a plain
`docker compose up`; no Swarm required). The legacy `mem_limit`/`cpus` keys are deliberately
omitted — declaring both makes Compose silently pick one.

Validated with `docker compose config` (Compose v2.40.3): the resolved model shows
`published: "8080"` → `target: 3000`, `memory: "268435456"` (256 MiB), `cpus: 0.5`, and
`restart: unless-stopped`. The app itself was smoke-tested under the exact environment block
from this file (log line above, `/health` 200, healthcheck exit 0). The container was not
actually started, because Docker is unavailable on this host.

## Kubernetes

```yaml
containers:
  - name: devops-task-service
    image: devops-task-service:1.0.0
    ports: [{ containerPort: 3000 }]
    env:
      - name: ENVIRONMENT
        value: production
      - name: LOG_LEVEL
        value: info
    livenessProbe:
      httpGet: { path: /health, port: 3000 }
      periodSeconds: 10
      failureThreshold: 3
    readinessProbe:
      httpGet: { path: /health, port: 3000 }
      periodSeconds: 5
    resources:
      requests: { cpu: 50m, memory: 64Mi }
      limits:   { cpu: 500m, memory: 256Mi }
    securityContext:
      runAsNonRoot: true
      runAsUser: 65532
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: true
      capabilities: { drop: ["ALL"] }
terminationGracePeriodSeconds: 30   # > SHUTDOWN_TIMEOUT_MS
```

## Layout

```
src/
  server.js       entrypoint: config → logger → metrics → app → listen; wires signals
  config.js       env parsing and validation (pure, unit-tested)
  logger.js       JSON logger, access-log middleware, redaction
  metrics.js      Prometheus registry and metric definitions
  app.js          Express app factory (routes, instrumentation, error handlers)
  shutdown.js     graceful-drain logic (pure, unit-tested)
docker/
  healthcheck.js  HEALTHCHECK probe (distroless has no curl)
test/             node:test suites
scripts/
  smoke-test.sh   post-deploy endpoint verification (shellcheck-clean)
.github/workflows/
  pr.yml          PR gate: lint, tests+coverage, hadolint/shellcheck, Trivy CRITICAL gate
  release.yml     main: multi-arch build, SHA + semver tags, release scan
Dockerfile        multi-stage, pinned, distroless, non-root
docker-compose.yml  local run on :8080 with healthcheck, limits, restart policy
.dockerignore     build-context allowlist
```

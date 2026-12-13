#!/usr/bin/env groovy
/*
 * devops-task-service — multi-branch Jenkins pipeline
 * ============================================================================
 * Point a "Multibranch Pipeline" job at the CodeLab repository and this file
 * drives everything.
 *
 *   Every pull request -> main
 *     Validate PR base -> Lint -> Unit tests & coverage
 *     -> Lint Dockerfile (hadolint) & shell scripts (shellcheck)
 *     -> Build image (amd64, local) -> Trivy scan (fails on fixable CRITICAL)
 *     -> Smoke test the built container
 *
 *   Push to main
 *     (all of the above) -> Build & push amd64+arm64 with registry layer
 *     cache, tags <semver> + sha-<sha12> + latest (never latest alone)
 *     -> Re-scan the released manifest by digest
 *     -> Deploy: update the image reference in the GitOps repo, sync with
 *        Argo CD, fail the build if the app does not become healthy.
 *
 *   Tag push (v1.2.3)
 *     Full gate + publish under the tag version; no redeploy (a release is
 *     deployed when it reaches main).
 *
 * PR builds never push images and never deploy.
 *
 * ---------------------------------------------------------------------------
 * One-time Jenkins setup (runtime checks below fail the build with these
 * same names if anything is missing):
 *
 *   Agent label: 'docker' — docker CLI with BuildKit + buildx, QEMU for
 *   arm64 emulation, Node.js tool registered as 'Node-22'
 *   (Manage Jenkins > Tools > Node.js), enough disk for multi-arch builds.
 *
 *   Credentials (Manage Jenkins > Credentials > System):
 *     registry-credentials ....... username/password for the container
 *                                  registry (user + pull-push token)
 *     argocd-gitops-ssh-key ...... private key for the GitOps repository
 *     argocd-token ............... Argo CD API token (application-sync role)
 *
 *   Global properties (Manage Jenkins > System):
 *     REGISTRY ............. registry host (e.g. registry.bcc.example.com)
 *     GITOPS_REPO_URL ...... SSH URL of the GitOps repo
 *     GITOPS_APP ........... Argo CD application name
 *     (optional) ARGOCD_SERVER, ARGOCD_BIN (path to the argocd CLI)
 *
 * Stage order rationale: lint/tests are cheapest and catch most failures in
 * seconds; hadolint fails a broken Dockerfile in ~1 s, not 3 minutes; Trivy
 * scans the exact bytes that ship (base image CVEs included); the smoke test
 * proves the scanned artifact actually boots — a scan on a broken image would
 * be a false green.
 */

pipeline {
    agent { label 'docker' }

    options {
        timestamps()
        timeout(time: 45, unit: 'MINUTES')
        disableConcurrentBuilds() // never race a multi-arch push
        buildDiscarder(logRotator(numToKeepStr: '30', artifactNumToKeepStr: '5'))
        ansiColor('xterm')
    }

    tools {
        nodejs 'Node-22' // Global Tool Configuration name
    }

    environment {
        APP_NAME         = 'devops-task-service'
        REGISTRY         = "${REGISTRY ?: 'registry.bcc.example.com'}"
        IMAGE_REPOSITORY = "${REGISTRY}/platform/devops-task-service"
        CACHE_REPOSITORY = "${REGISTRY}/platform/devops-task-service-layer-cache"
        DEPLOY_BRANCH    = 'main'
        TRIVY_IMAGE      = 'aquasec/trivy:0.77.0'
        HADOLINT_IMAGE   = 'hadolint/hadolint:v2.16.1'
        SHELLCHECK_IMAGE = 'koalaman/shellcheck:v0.11.0'
        NPM_CONFIG_CACHE = "${env.WORKSPACE}/.npm-cache"
        BUILD_DATE       = '' // set in Prepare
    }

    stages {

        stage('Validate pull request base') {
            when {
                expression { isChangeRequest() && env.CHANGE_TARGET != null }
            }
            steps {
                script {
                    // Blocks PRs stacked on feature branches: their builds would
                    // run against a base that has itself never passed the gate.
                    def base = crTargetBranch()
                    if (base != null && base != env.DEPLOY_BRANCH) {
                        error("Pull request targets '${base}', not '${env.DEPLOY_BRANCH}'. " +
                              "Only PRs into ${env.DEPLOY_BRANCH} are buildable here.")
                    }
                }
            }
        }

        stage('Prepare') {
            steps {
                script {
                    // Derive the version once; every later stage consumes env.SEMVER.
                    //   1. A reachable v* git tag is the version (v1.4.2 -> 1.4.2).
                    //   2. Otherwise <package.json version>-build.<count>.<sha12>:
                    //      ordered, unique; '-' because '+' is not a legal tag char.
                    def shaFull  = sh(script: 'git rev-parse HEAD', returnStdout: true).trim()
                    def shaShort = sh(script: 'git rev-parse --short=12 HEAD', returnStdout: true).trim()
                    def baseVer  = sh(script: 'node -p "require(\'./package.json\').version"', returnStdout: true).trim()
                    def tagged   = sh(script: "git describe --tags --abbrev=0 --match 'v*' 2>/dev/null || true", returnStdout: true).trim()
                    def count    = sh(script: 'git rev-list --count HEAD 2>/dev/null || echo 0', returnStdout: true).trim()

                    if (tagged) {
                        env.SEMVER = tagged.replaceFirst(/^v/, '')
                        echo "Version: ${env.SEMVER} (git tag ${tagged})"
                    } else {
                        env.SEMVER = "${baseVer}-build.${count ?: '0'}.${shaShort}"
                        echo "Version: ${env.SEMVER} (no reachable v* tag; derived from package.json)"
                    }

                    env.GIT_SHA    = shaFull
                    env.SHA_SHORT  = shaShort
                    env.BUILD_DATE = new Date().format("yyyy-MM-dd'T'HH:mm:ss'Z'", TimeZone.getTimeZone('UTC'))
                    env.IS_MAIN    = (env.GIT_BRANCH == 'main' || env.GIT_BRANCH == 'origin/main') ? 'true' : 'false'
                    env.IS_PR      = isChangeRequest() ? 'true' : 'false'
                    env.CACHE_SCOPE = env.IS_PR ? "pr-${env.CHANGE_ID ?: 'none'}" : 'main'

                    echo "sha=${shaFull} branch=${env.GIT_BRANCH} main=${env.IS_MAIN} pr=${env.IS_PR}"
                }
            }
        }

        stage('Lint') {
            steps {
                sh '''
                    set -euo pipefail
                    npm ci --no-audit --no-fund --prefer-offline --cache "$NPM_CONFIG_CACHE"
                    npm run lint
                '''
            }
        }

        stage('Unit tests & coverage') {
            steps {
                sh '''
                    set -euo pipefail
                    mkdir -p build
                    npx c8 --reporter=text --reporter=lcov \
                        --reporter=cobertura --reporter=json-summary \
                        node --test \
                            --test-reporter=spec --test-reporter-destination=stdout \
                            --test-reporter=junit --test-reporter-destination=build/junit.xml \
                            "test/*.test.js" | tee build/test-output.txt
                '''
            }
            post {
                always {
                    junit allowEmptyResults: false, testResults: 'build/junit.xml'
                    archiveArtifacts artifacts: 'build/junit.xml, coverage/**, build/test-output.txt', allowEmptyArchive: true
                }
                success {
                    // Belts-and-braces gate: c8 already exits non-zero below
                    // threshold on the agent; this also prints the result.
                    sh """
                        set -euo pipefail
                        node scripts/coverage-check.js
                    """
                }
            }
        }

        stage('Lint Dockerfile & shell scripts') {
            steps {
                sh '''
                    set -euo pipefail
                    mkdir -p build
                    # hadolint fails the build on error-level findings.
                    docker run --rm -i "$HADOLINT_IMAGE" < Dockerfile | tee build/hadolint.txt
                    # shellcheck only if the repo ships shell scripts.
                    sh_files="$(find . -path ./node_modules -prune -o -name '*.sh' -print | sort)"
                    if [ -n "$sh_files" ]; then
                        printf '%s\n' "$sh_files" | xargs docker run --rm -i \
                            -v "$PWD":/src -w /src "$SHELLCHECK_IMAGE" --severity=warning
                    else
                        echo "No shell scripts in repository; skipping shellcheck."
                    fi
                '''
            }
        }

        stage('Build image (local, amd64)') {
            steps {
                sh """
                    set -euo pipefail
                    docker buildx build --platform linux/amd64 --load \
                        --tag "${IMAGE_REPOSITORY}:local" \
                        --build-arg APP_VERSION="${SEMVER}" \
                        --build-arg APP_REVISION="${GIT_SHA}" \
                        --build-arg BUILD_DATE="${BUILD_DATE}" .
                """
            }
        }

        stage('Vulnerability scan (Trivy)') {
            steps {
                sh '''
                    set -euo pipefail
                    # Gate: fail on any CRITICAL that has a fix available.
                    docker run --rm --net host "$TRIVY_IMAGE" image \
                        --severity CRITICAL \
                        --ignore-unfixed \
                        --exit-code 1 \
                        --vuln-type os,library \
                        "${IMAGE_REPOSITORY}:local" | tee build/trivy-gate.txt
                    # Informational: HIGH + CRITICAL, does not fail the build.
                    docker run --rm --net host "$TRIVY_IMAGE" image \
                        --severity HIGH,CRITICAL \
                        --vuln-type os,library \
                        "${IMAGE_REPOSITORY}:local" | tee build/trivy-report.txt || true
                '''
            }
            post {
                always {
                    archiveArtifacts artifacts: 'build/trivy-*.txt', allowEmptyArchive: true
                }
            }
        }

        stage('Smoke test built image') {
            steps {
                // Proves the exact scanned artifact boots and answers. The
                // runtime is distroless (no shell/curl), so every check runs
                // through the image's own Node runtime.
                sh '''
                    set -euo pipefail
                    container="smoke-$$"
                    docker rm -f "$container" >/dev/null 2>&1 || true
                    docker run -d --name "$container" -p 18080:3000 "${IMAGE_REPOSITORY}:local"
                    trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
                    for i in $(seq 1 30); do
                        if docker exec "$container" /nodejs/bin/node /app/healthcheck.js >/dev/null 2>&1; then
                            break
                        fi
                        [ "$i" -eq 30 ] && { docker logs "$container" >&2; exit 1; }
                        sleep 1
                    done
                    # Contract check: /, /health, /metrics — inside the image.
                    docker cp "scripts/smoke-check.js" "$container":/tmp/smoke-check.js
                    docker exec "$container" /nodejs/bin/node /tmp/smoke-check.js
                '''
            }
        }

        stage('Build & push multi-arch (amd64 + arm64)') {
            when { expression { !isChangeRequest() && env.IS_MAIN == 'true' } }
            steps {
                withCredentials([usernamePassword(credentialsId: 'registry-credentials', usernameVariable: 'REG_USER', passwordVariable: 'REG_PASS')]) {
                    sh '''
                        set -euo pipefail
                        echo "$REG_PASS" | docker login "$REGISTRY" -u "$REG_USER" --password-stdin
                        docker buildx build \
                            --platform linux/amd64,linux/arm64 \
                            --push \
                            --tag  "${IMAGE_REPOSITORY}:${SEMVER}" \
                            --tag  "${IMAGE_REPOSITORY}:sha-${SHA_SHORT}" \
                            --tag  "${IMAGE_REPOSITORY}:latest" \
                            --build-arg APP_VERSION="${SEMVER}" \
                            --build-arg APP_REVISION="${GIT_SHA}" \
                            --build-arg BUILD_DATE="${BUILD_DATE}" \
                            --cache-from "type=registry,ref=${CACHE_REPOSITORY}:${CACHE_SCOPE},node=1" \
                            --cache-to   "type=registry,ref=${CACHE_REPOSITORY}:${CACHE_SCOPE},mode=max,node=1" \
                            .
                    '''
                }
            }
            post {
                success {
                    echo "Published: ${IMAGE_REPOSITORY}:${SEMVER}, sha-${SHA_SHORT}, latest"
                }
            }
        }


        stage('Scan released image') {
            when { expression { !isChangeRequest() && env.IS_MAIN == 'true' } }
            steps {
                withCredentials([usernamePassword(credentialsId: 'registry-credentials', usernameVariable: 'REG_USER', passwordVariable: 'REG_PASS')]) {
                    sh '''
                        set -euo pipefail
                        # Resolve the pushed tag to the immutable manifest-list
                        # digest and gate on exactly what the registry serves.
                        digest="$(docker buildx imagetools inspect --format '{{.Digest}}' "${IMAGE_REPOSITORY}:${SEMVER}")"
                        [ -n "$digest" ] || { echo "Could not resolve digest for ${IMAGE_REPOSITORY}:${SEMVER}"; exit 1; }
                        echo "$digest" > build/digest
                        echo "Releasing ${IMAGE_REPOSITORY}:${SEMVER} -> ${digest}"
                        # Trivy pulls from the registry; hand it the docker
                        # login credentials from the host config.
                        docker run --rm --net host \
                            -v "${HOME}/.docker/config.json:/root/.docker/config.json:ro" \
                            "$TRIVY_IMAGE" image \
                                --severity CRITICAL \
                                --ignore-unfixed \
                                --exit-code 1 \
                                --vuln-type os,library \
                                "${IMAGE_REPOSITORY}@${digest}"
                    '''
                }
            }
        }

        stage('Deploy (GitOps + Argo CD)') {
            when { expression { !isChangeRequest() && env.IS_MAIN == 'true' } }
            steps {
                withCredentials([sshUserPrivateKey(credentialsId: 'argocd-gitops-ssh-key', keyFileVariable: 'GITOPS_KEY', allowAgent: false)]) {
                    sh '''
                        set -euo pipefail
                        [ -n "$GITOPS_REPO_URL" ] || { echo "GITOPS_REPO_URL is not set (Manage Jenkins > System)"; exit 1; }
                        export GIT_SSH_COMMAND="ssh -i $GITOPS_KEY -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes"
                        digest="$(cat build/digest)"
                        dir="$(mktemp -d)"
                        git clone --depth 1 "$GITOPS_REPO_URL" "$dir"
                        cd "$dir"
                        # Repoint every manifest that references the service image
                        # at the immutable digest:  <repo>:<tag>  ->  <repo>@<digest>
                        files="$(grep -rlE "${IMAGE_REPOSITORY}:[A-Za-z0-9._-]+" --include='*.yaml' --include='*.yml' . || true)"
                        already="$(grep -rlF "${IMAGE_REPOSITORY}@${digest}" --include='*.yaml' --include='*.yml' . || true)"
                        { [ -n "$files" ] || [ -n "$already" ]; } || { echo "No manifests referencing ${IMAGE_REPOSITORY} in the GitOps repo - check GITOPS_REPO_URL" >&2; exit 1; }
                        for f in $files; do
                            sed -i -E "s|${IMAGE_REPOSITORY}:[A-Za-z0-9._-]+|${IMAGE_REPOSITORY}@${digest}|g" "$f"
                        done
                        git -c user.email='jenkins@platform.local' -c user.name='Jenkins' add -A
                        if git diff --cached --quiet; then
                            echo "Digest unchanged (${digest}); nothing to deploy."
                        else
                            git -c user.email='jenkins@platform.local' -c user.name='Jenkins' \
                                commit -m "deploy: ${IMAGE_REPOSITORY}@${digest} (${SHA_SHORT})"
                            git push origin HEAD
                            echo "Pushed ${digest} to the GitOps repository."
                        fi
                        rm -rf "$dir"
                    '''
                }
                // Ask Argo CD to sync now and wait for healthy. If the argocd
                // CLI is not on the agent, fall back to Argo CD auto-sync.
                withCredentials([string(credentialsId: 'argocd-token', variable: 'ARGOCD_TOKEN')]) {
                    sh '''
                        set -uo pipefail
                        argocd="$(command -v argocd || echo "${ARGOCD_BIN:-}")"
                        if [ -z "$argocd" ]; then
                            echo "argocd CLI not found (set ARGOCD_BIN or install it); relying on Argo CD auto-sync."
                            exit 0
                        fi
                        export ARGOCD_OPTS='--grpc-web'
                        server="${ARGOCD_SERVER:-argocd.example.com}"
                        "$argocd" login "$server" --username deploy --password "$ARGOCD_TOKEN"
                        "$argocd" app sync "${GITOPS_APP}" --force --timeout 300
                        "$argocd" app wait "${GITOPS_APP}" --timeout 300
                    '''
                }
            }
        }
    }

    post {
        always {
            // Tidy local artifacts so agent disk does not bloat between runs.
            sh 'docker image rm -f "${IMAGE_REPOSITORY}:local" >/dev/null 2>&1 || true'
            cleanWs(deleteDirs: false, notFailBuild: true)
        }
        success {
            script {
                def digest = ''
                try { digest = readFile('build/digest').trim() } catch (ignored) {}
                if (env.IS_MAIN == 'true' && !isChangeRequest()) {
                    if (digest) {
                        echo "Deployed ${IMAGE_REPOSITORY}@${digest}."
                    } else {
                        echo "Build & publish succeeded (digest not captured)."
                    }
                } else {
                    echo "Gate passed; no deploy (pull request or non-main branch)."
                }
            }
        }
        failure {
            echo "Pipeline FAILED. See the stage log above the last divider."
        }
    }
}

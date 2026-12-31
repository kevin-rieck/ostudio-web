# OPC UA Studio Web — Phase 2 and 3 handoff

**Start here:** get [PR #91](https://github.com/kevin-rieck/ostudio-web/pull/91) reviewed and integrated before bringing in [#7](https://github.com/kevin-rieck/ostudio-web/issues/7). At handoff, #91 was open, `main` was `af72a99`, and the tested release commit was `6972818`. Recheck remote state before branching. Do not start from the original frontend checkout: it contains local edits that were preserved separately.

Read [CONTEXT.md](../../CONTEXT.md), the [implementation plan](0001-standalone-web-version.md) (slices 9, 12–15), [web safety invariants](../spec/web-safety-invariants.md), [controller ADR](../adr/0003-single-controller-web-runtime.md), and [certificate pinning ADR](../adr/0004-opc-ua-server-certificate-pinning.md). GitHub issues are the acceptance checklists, not this summary.

## Phase 1 baseline — keep reproducible

- Tag `v0.1.0-alpha.1`, branch `release/read-only-alpha`, local worktree `C:/Users/Motoko/development/ostudio-alpha`. [Release CI](https://github.com/kevin-rieck/ostudio-web/actions/runs/52991403042) published `ghcr.io/kevin-rieck/ostudio-web:0.1.0-alpha.1` for Linux AMD64 and ARM64. The registry allowed anonymous manifest access. **Never retag this read-only artifact with mutation-capable code.**
- Multi-platform manifest: `sha256:b4d1ffdb3b85bdff0696973fe8f4bd52901a0423691aac77d35a14453ff3cce4`. [Deployment guide](../deployment.md), [Compose](../../compose.yaml), [Caddyfile](../../Caddyfile). Single replica; loopback publication by default. Alpha is for isolated evaluation only.
- Evidence: 258 CI tests passed. Local Chromium and Firefox passed 26 tests including the live demo server. Both native CI images passed container smoke and Compose HTTPS checks. The published AMD64 image was pulled and smoke-tested again. ARM64 was tested before publication, not independently pulled afterward.
- Adapter write/call primitives and contract definitions do **not** mean the web workflows are implemented. The alpha exposes no OPC UA write or Method Call routes. Controller lease recovery is not Troubleshooting Session recovery. Packaging did not close #10–12.
- Known gaps: two moderate npm audit findings involving `glob` through `@fastify/static`; reassess against the current lockfile rather than forcing a breaking downgrade. No signed release, verified SBOM/provenance, or full clean-machine qualification yet.

## Phase 2 — feature-complete beta

### First integration

The existing worktree `C:/Users/Motoko/development/ostudio-web-issue-7` was clean on `feature/issue-7-safe-write` at `bf57348`, based on `6f21d92`. That commit is a candidate, **not validated against the alpha**. Review its diff and any newer work before integrating. After #91 merges, from a clean checkout:

```sh
git fetch origin --prune --tags
gh pr view 91 --json state,mergeCommit
git log --oneline origin/main..origin/feature/issue-7-safe-write
git show --stat bf57348
git worktree add -b phase2/safe-write ../ostudio-phase2 origin/main
```

If `bf57348` is still the sole outstanding feature commit, cherry-pick it in the new worktree. Otherwise reconcile the current branch with its owner first. Preserve typed Session Trends, controller/session synchronization, accessible node names, and mounted certificate handling. Review conflicts in `packages/application`, `apps/server`, `apps/client`, and `packages/node-opcua-adapter`. Regenerate contracts from `api/openapi.yaml` with `npm run contract:generate`; do not hand-merge generated output. Keep the desktop runtime separate.

### Work and exit gates

1. **[#7 — Variable Node Write](https://github.com/kevin-rieck/ostudio-web/issues/7).** Require deliberate confirmation to disable Read-Only Mode, then separate prepare/confirm actions. No Enter-key execution, observer access, stale controller execution, or automatic retries. Revalidate target, type, and normalized scalar value, including exact 64-bit boundaries. Show retained, rejected, mismatch, and unknown outcomes. Never log inputs or read-back values.
2. **Shared safety gate for #7 and #8.** Bind one-time challenges to the authenticated session, operation, target, and controller/connection/safety generations. Consume before execution. Serialize against safety transitions. Test duplicate and concurrent confirmation, takeover, expiry, reconnect, cancellation, and late completion. Retain up to 1,000 used IDs per authenticated session; reject further preparation rather than evicting IDs. Unknown outcomes restore Read-Only Mode and require inspection. A lost response must not trigger another execution.
3. **[#8 — Method Nodes](https://github.com/kevin-rieck/ostudio-web/issues/8), after #7.** Open ordered metadata from browse and search in Read-Only Mode. Re-read executability and argument metadata at preparation. Show unsupported arguments without enabling submission. Reuse the same safety gate for Method Calls; return bounded ordered outputs and StatusCode without logging values.
4. **[#9 — Troubleshooting Session recovery](https://github.com/kevin-rieck/ostudio-web/issues/9), parallel design, coordinated integration.** On loss stop subscriptions, mark Live Values stale, restore Read-Only Mode, and retain selection, Watchlist, and Session Trend. No automatic reconnect. Require explicit recovery, matching identity/pin, and password re-entry where applicable. Warn for SecurityPolicy None. Clear context for a different server. Test teardown and delayed completions.
5. **Beta decision.** Demonstrate these workflows through application, adapter, HTTP, React, and both browser suites. Run applicable conformance fixtures and record gaps against #11. Use a disposable test server for mutations, never the read-only live demo or production equipment. Treat [#61](https://github.com/kevin-rieck/ostudio-web/issues/61) comparison features as separate scope unless explicitly added.

Suggested milestones: `0.2.0-alpha.1` for safe writes and `0.3.0-beta.1` for the combined workflows. These are proposals, not publication instructions. Before distributing either, decide tester access explicitly and update the alpha-only workflow and deployment references below.

## Phase 3 — production qualification

Follow the tracker order **#8 + #9 → #10 → #11 → #12**. Record evidence on each issue; do not infer completion from an image build.

1. **[#10 — Container hardening](https://github.com/kevin-rieck/ostudio-web/issues/10).** Extend `scripts/smoke-container.sh` and `.mjs` for ephemeral mode, certificate restrictions, secret and mutation-value redaction, and shutdown during active work. Confirm fixed non-root identity, read-only root, no ownership repair, restricted `/data` and `/certs`, private health responses, bounded 15-second shutdown and ≥20-second Compose grace on both architectures. Inspect runtime layers and browser assets for secrets and build-only material.
2. **[#11 — Independent conformance](https://github.com/kevin-rieck/ostudio-web/issues/11).** Map versioned fixtures to each applicable target. Verify desktop checks in its own repository. Drive real web HTTP, authentication, snapshots/SSE, and React with an injected OPC UA fake. Cover expiry, observer takeover, stale leases, resynchronization, origin rejection, version mismatch, layout limits, redaction, and all Phase 2 outcomes. Document supported browsers and keep live tests opt-in.
3. **[#12 — Signed releases](https://github.com/kevin-rieck/ostudio-web/issues/12).** Replace hard-coded `v0.1.0-alpha.1` triggers, publish conditions, build arguments, image tags, and Compose references in `.github/workflows/ci.yml`, `compose.yaml`, README and operator docs. Keep native image tests and publish the exact tested artifacts. Gate critical vulnerabilities; document expiring high-severity exceptions. Produce SBOM, provenance, scans and keyless signatures. Verify the registry digest and signature from a clean machine. Reserve `latest` for stable releases only.
4. **Release candidate walkthrough.** On a clean host, validate TLS and proxy trust, authentication, outbound restrictions, legacy import without passwords, backup and restore, connection, persistence across replacement, credential and certificate rotation, recovery, upgrade and rollback. Record exact commands, platform, image digest, and results. Do not promote `1.0.0` until the walkthrough and all issue gates pass.

## Repeatable checks

Use Node `24.15.0` and npm `11.13.0` unless the pins change. Integration tests currently run under `npm test`; the older plan's separate `test:integration` script does not exist. Use an unused port 8080. Live tests require the configured Windows demo workstation and clear the **ephemeral test server's** Saved Connections.

```sh
npm ci
npm run format:check
npm run lint
npm run contract:check
npm run typecheck
npm test
npm run build
npm exec --no -- playwright install chromium firefox
npm run test:e2e
# Opt-in on the designated workstation only (Bash):
OSTUDIO_LIVE_TEST=1 npm run test:e2e -- live-server-screens
```

For an isolated container check, build and test a local tag, not a registry tag:

```sh
docker build --build-arg VERSION=local -t ostudio:local .
bash scripts/smoke-container.sh ostudio:local
```

For rootless Podman use `podman build --format docker` and `CONTAINER_ENGINE=podman` with the verified rootless connection. The smoke script mounts the repository's test fixture; run it from the checkout. Use deterministic race tests and replayable generated cases where applicable. Mutation-test changed tests in disposable copies. Report failures, survivors and skipped checks. Commit and sync focused milestones on feature branches; keep release tags immutable.

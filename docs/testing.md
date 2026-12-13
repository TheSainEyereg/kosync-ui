# KoSync contract tests

Requires Node.js 24.12+, pnpm 10.27, and Docker with Compose. The first run also
requires Git, curl, and internet access to build the pinned original server.

```sh
pnpm test
pnpm test:reference
pnpm test --testNamePattern="earlier positions"
```

`pnpm test` type-checks the TypeScript tests, starts the original server and KoSync
UI with separate disposable Redis instances, and runs the same HTTP scenarios
against both. `test:reference` substitutes another original server for KoSync UI;
a successful reference run does not establish application compatibility.

## Setup and cleanup

The reference image is prepared automatically when absent. Its tag and label use
a fingerprint of `reference.json` and `reference.Dockerfile`; subsequent runs reuse
it without downloading upstream again. Changing either file prepares a new image.
The candidate uses the main Dockerfile. Cold image/dependency caches require network
access; existing Docker build layers are reused.

The reference recipe pins Gin and uses verified OpenResty/Penlight downloads.
It is derived from the upstream Dockerfile (AGPL-3.0), with build-only adaptations;
controllers, routes, Redis code, and the original Gin patch are unchanged.
Other apt/LuaRocks dependencies remain floating, so the build is not fully reproducible.
Pinned revisions and archive hashes are in `tests/contract/reference.json`; original
behavior is described in [koreader-sync-server.md](koreader-sync-server.md).

Each run gets a unique Compose project and random localhost ports, without host data
mounts. Each implementation uses DB 1; registration-disabled instances use DB 2.
An original-server reader also connects to the candidate Redis for reverse compatibility.
The tests flush only these disposable databases. Production Compose and external
server/Redis URLs are not used.

Reference readiness requires its health response; candidate readiness allows missing
API routes so they fail in Jest. Cleanup runs after success, failures, and SIGINT/SIGTERM,
removing containers, volumes, networks, and the per-run candidate image. SIGKILL or
daemon failure can leave resources identified by the printed `kosync-contract-…`
project name. The reference image and build cache are retained.

## Assertions and coverage

The 58 cases cover registration/disabled registration, authentication failures,
account lifecycle, version negotiation, progress reads/writes, repeated and earlier
positions, user isolation, optional metadata, fixtures, and concurrent operations.
Original-server writes are read by the candidate, and candidate writes are read by
an original server. These checks cover logical Redis data, not RDB/AOF file portability.

Status, relevant headers, parsed JSON, and upstream Redis keys/types/fields are compared.
JSON ordering is ignored; malformed JSON remains distinct from valid JSON. Transport
headers such as Date, Server, and Content-Length are excluded. Write timestamps are
validated against the PUT request window; GET and Redis timestamps must match their
corresponding writes exactly. Only those captured timestamps are normalized; seeded
values remain exact. Race winners are checked independently, since scheduling differs.

These are finite compatibility checks, not exhaustive fuzzing or a proof of all race
interleavings. Web sessions/UI, metadata persistence extensions, TLS, and Redis outages
are outside this suite. Tests use Jest with native TypeScript stripping and a separate
strict `tsc` check; no application stubs or extra TypeScript runtime are needed.

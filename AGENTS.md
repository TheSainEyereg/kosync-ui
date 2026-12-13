# Repository Guidelines

## Project Overview and Scope

KoSync UI is a self-hosted KOReader progress sync server with a web interface.

Keep one SvelteKit application using TypeScript, ESM, pnpm, adapter-node,
node-redis (`redis`), plain CSS, ESLint with ESLint Stylistic, Jest, Docker, and Compose.
Do not add a separate backend, monorepo, ORM, UI framework, book storage, covers,
OPDS, reading analytics, social features, or a plugin system unless requested.
Avoid unnecessary dependencies, abstractions, layers, and empty scaffolding.

## Repository Map and Documentation

- Put pages, server loads, form actions, and HTTP endpoints in `src/routes/`.
- Read `docs/koreader-sync-server.md` when working on protocol, storage, or metadata:
  it describes upstream behavior, Redis layout, KOReader metadata, and inspected SHAs.
- Use `src/lib/components/` for reusable UI, `src/lib/server/` for
  Redis/auth/sessions/metadata, and `src/lib/server/kosync/` for upstream operations.
  Keep route handlers small; create directories only when needed by implementation.
- Standalone utilities belong in `scripts/*.mjs` when needed: ESM, `node:` imports,
  top-level await where useful, run with `node scripts/<name>.mjs`. Do not add a
  separate TypeScript runtime solely to execute helper scripts.

Keep only durable instructions and stable project constraints here; update them when
project-wide rules or established architectural decisions change, not with feature progress.
Never record implementation status, missing features, TODOs, bugs, temporary limitations,
changelogs, or session notes here. Discover commands/dependencies from `package.json`,
enabled features from framework config, deployment details from Docker/Compose, and
existing paths from the tree. Tests define executable behavioral requirements.
Keep research, architecture decisions, compatibility evidence, and test procedures in
relevant docs; do not create files merely to relocate unnecessary information.
Update existing docs for changed behavior; avoid unnecessary README rewrites and
placeholder docs. No new root Markdown files unless requested. Add scoped AGENTS.md
files only for genuinely distinct subsystem instructions. Preserve unrelated edits;
commit or push only when requested.

## Language and Code Style

Write repository-authored text in English; preserve third-party and protocol-defined strings.
Read `eslint.config.js` before code edits; it defines formatting/lint policy. Use repository
fix/check scripts. Do not weaken rules, add unnecessary suppressions, or change config
just to pass checks; change lint policy only when the task calls for it.
Do not combine unrelated operations merely to satisfy formatting rules.
Prefer arrow helpers where semantics fit; retain regular functions for generators,
overloads, or dynamic `this`. Validate and narrow external data at boundaries.
Prefer installed framework/Node capabilities before dependencies. Comments should
explain non-obvious reasons, constraints, or compatibility decisions, not restate code.

## Commands and Verification

Run from the root; `package.json` defines available commands. Use pnpm for dependency
changes and never edit `pnpm-lock.yaml` manually.

Run relevant lint, type, build, and test commands defined in `package.json`;
inspect the diff and report failed/unavailable checks. Skip
unrelated or expensive checks for trivial changes; docs-only edits need no app build.

## Svelte and SvelteKit

Use stable APIs and configuration supported by installed versions; no major upgrades
or experimental APIs just for syntax.
New Svelte 5 components use `<script lang="ts">`. Use generated framework types,
`$props`, `$state`, `$derived`, event attributes/callback props, and snippets/`{@render}`
where applicable; do not introduce them mechanically where they serve no purpose.
Use `$effect` only for side effects; avoid legacy `$:`, `export let`, event directives,
`createEventDispatcher`, slots, and deprecated `$app/stores` (use `$app/state`).
Use SvelteKit routing, server loads, and form actions; secrets, authentication, and
Redis access belong in server-only modules.

Follow https://svelte.dev/docs/ai/instructions for Svelte API work when MCP is available:
start with `list-sections`, inspect descriptions/use cases, and retrieve all relevant
sections with `get-documentation` before implementation. For written Svelte code,
run `svelte-autofixer` until clean before delivery. Use `playground-link` only after
confirmation, never for project-file code. Skip doc retrieval for unrelated edits.
If MCP is unavailable, say so, consult official docs as needed, and continue; do not claim tool use.

## Upstream Compatibility

Compatibility is required. Before protocol or storage changes, read the documented
upstream behavior in `docs/koreader-sync-server.md`. Reinspect upstream source when
evidence is insufficient, outdated, or affected by the change; do not repeat verified
research without a concrete reason or rely solely on upstream README examples.
Preserve HTTP methods/paths/headers/payloads, authentication, statuses/bodies, Redis
key names/types/serialization, update semantics, and upstream atomicity/concurrency
guarantees. Accept repeated updates and earlier positions; do not keep only maxima.
Existing upstream data must work without mandatory migration, and our upstream-format
writes must remain readable by the original server. Store extra metadata and web
sessions separately without interfering with upstream enumeration or account deletion.
Avoid blocking Redis operations such as `KEYS` in normal application request paths.
Verify metadata transmission against actual KOReader source. Record inspected SHAs
and known limitations in relevant existing docs; distinguish evidence, assumptions,
and custom extensions. Do not claim compatibility without verification.

## Testing

Use Jest for server-side tests. Prioritize black-box differential HTTP contract tests
against a pinned original server, isolated Redis instances, and equivalent synthetic seeds.
Compare statuses, relevant headers, and bodies; normalize only documented nondeterminism.
Cover account lifecycle/auth failures, progress reads/writes (repeats and earlier positions),
and user isolation.
Verify upstream fixtures without migration and reverse reads of our writes by the
original server. Use disposable local services and synthetic credentials; separate web-only
extensions from upstream contracts. Record reference SHAs, procedures, and results in docs.

## Security, UI, and Deployment

Separate protocol authentication from web sessions; web security must not silently
change the upstream contract. Use HttpOnly session cookies, explicit SameSite, and
Secure for HTTPS. Enforce authorization/ownership server-side. No credentials/tokens in client data,
browser storage, logs, or commits; any `.env.example` must contain placeholders only.
Do not access live servers or real user data without explicit authorization. Never
publish Redis persistence files, credentials, or personal reading data.

Use semantic HTML, labelled controls, keyboard access, and responsive layouts.
Handle empty results, missing metadata, and failures; fall back to document identifiers,
never titles guessed from hashes.

Keep separate application/Redis Compose services, persistent Redis storage, and no
published Redis port by default. Keep deployment files and usage docs consistent with behavior.

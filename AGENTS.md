# AGENTS.md

## Overview & Stack
Personal site, blog, and portfolio for `christran.io` built with Astro 7 (`@astrojs/mdx`, `@astrojs/rss`, `@astrojs/sitemap`, `@astrojs/cloudflare` v15), TypeScript 6 (strict), and Sentry (`@sentry/astro` + `@sentry/cloudflare`).
Deployed to Cloudflare Workers via the `cf` CLI (`cloudflare.config.ts`, worker name `website`, `nodejs_compat`, `compatibilityDate: 2026-10-01`). Requires Node `>=22.22.0` (CI runs Node 26).

## Commands
Root scripts (`package.json`):
- `npm run dev` — Start local Astro dev server (`astro dev`).
- `npm run typecheck` — Generate Astro types and type-check (`astro sync && tsc --noEmit`).
- `npm run lint` — ESLint across the repo (`eslint .`; ignores `dist/`, `.astro/`, `.cloudflare/`, `node_modules/`, `public/`, `tools/`, `graphify-out/`, `.system_generated/`, `worker-configuration.d.ts`).
- `npm run test` / `npm run test:watch` — Run Vitest unit/static tests in Node (`vitest run` / `vitest`).
- `npm run build` — Production build (`astro build`).
- `npm run preview` — Preview the built site locally (`astro preview`).
- `npm run sync` — Regenerate Astro content/route types (`astro sync`).
- `npm run check` — Full pre-deploy check (`astro build && tsc --noEmit && cf deploy --dry-run`).
- `npm run deploy` — Deploy prebuilt output (`cf deploy --prebuilt`).

Standalone tool (`tools/blog-generator/package.json`):
- `npm --prefix tools/blog-generator run start` — Run Express 5 blog idea/draft server (`server.js`).
- `npm --prefix tools/blog-generator run test-apis` / `send-ideas` — Run helper scripts under `tools/blog-generator/scripts/`.

CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test`, and `npm run build` on PRs to `main` touching non-`tools/**` paths. `.github/workflows/codeql.yml` runs JS/TS CodeQL (ignoring `tools/**`).

## Codebase Map
- `cloudflare.config.ts` — Cloudflare Worker config, domains, assets (`404-page`), custom entrypoint, and bindings (`CF_VERSION_METADATA`, `SENTRY_ENVIRONMENT`, KV `SESSION`, D1 `DB`, secret `HOMELAB_HEARTBEAT_SECRET`).
- `astro.config.mjs` — Astro integrations, KaTeX math (`remark-math` + `rehype-katex`), client Sentry, inline stylesheets, and Cloudflare adapter (`prerenderEnvironment: "node"`).
- `sentry.server.config.ts` / `sentry.client.config.ts` — Server Worker entrypoint (`Sentry.withSentry`) and client Sentry init; `src/env.d.ts` types `PUBLIC_SENTRY_DSN`.
- `migrations/` — Idempotent Cloudflare D1 SQL migrations (`0001_blog_reactions.sql`, `0002_homelab_telemetry.sql`).
- `public/` — Static assets, `_headers`, `_redirects`, `.assetsignore`, `robots.txt`, `llms.txt`, `auth.md`, and `.well-known/` discovery files.
- `tests/` — Vitest suites (`tests/**/*.test.ts`, configured in `vitest.config.ts`).
- `tools/blog-generator/` — Standalone Express 5 utility (separate `package.json`, excluded from ESLint/CI/CodeQL).
- `graphify-out/` — Static graph JSON read at build time by `src/pages/graph-data.json.ts` for `/explore` (not an agent workflow).
- `worker-configuration.d.ts` — Generated Wrangler runtime types (`wrangler types`); ESLint-ignored.
- `src/actions/index.ts` — Astro Actions (`terminalPing`, `terminalWhoamiNet`, `terminalDns`, `reactToPost`).
- `src/content.config.ts` & `src/content/` — Astro content collections (`blog/`, `portfolio/`) and Zod schemas (`src/content/schemas.ts`).
- `src/consts.ts` — Global site metadata (`SITE_TITLE`, `SITE_DESCRIPTION`).
- `src/components/` — Shared Astro UI, `Terminal.astro`, `HomelabStatusIsland.astro`, plus `blog/` (`PostReactionsIsland.astro`), `home/` (`BentoGrid.astro`, `EdgeTelemetryIsland.astro`, `FeaturedShowcase.astro`, `SyntinelPulseIsland.astro`), and `interactive/` widgets.
- `src/layouts/` — `BlogPost.astro` and `PortfolioPost.astro` page layouts.
- `src/lib/` — Domain logic, Zod validators, and helpers (`cf-env.ts`, `blog-reactions.ts`, `homelab-telemetry.ts`, `edge-telemetry.ts`, `syntinel-status.ts`, `terminal-net.ts`, `sentry-privacy.ts`, `home-helpers.ts`, `explore-helpers.ts`, `scroll-nav.ts`, `view-transitions.ts`, `sitemap-redirects.mjs`).
- `src/pages/` — Static routes, RSS (`rss.xml.js`), JSON endpoints (`search-index.json.ts`, `graph-data.json.ts`), `blog/`, `portfolio/`, and non-prerendered Worker routes under `api/`.
- `src/scripts/` — Client-side search logic (`search.ts`, `search-utils.ts`).
- `src/styles/` — Global and feature CSS (`global.css`, `blog-reactions.css`, `edge-telemetry.css`, `homelab-status.css`, `syntinel-pulse.css`).
- `src/assets/img/` — Optimized images imported by Astro/MDX.

## Key Boundaries & Data Flow
- **Cloudflare bindings (`src/lib/cf-env.ts`)**: `getWorkerEnv()` dynamically imports `cloudflare:workers` so `astro build` (`prerenderEnvironment: "node"`) and Vitest Node tests work cleanly without a Workers runtime.
- **API routes (`prerender = false`)**:
  - `POST /api/reactions` (`src/pages/api/reactions.ts`) — JSON or form fallback for blog reactions; writes to D1 (`blog_reactions`, `blog_reaction_limits`).
  - `POST /api/homelab/heartbeat` (`src/pages/api/homelab/heartbeat.ts`) — Bearer-auth (`HOMELAB_HEARTBEAT_SECRET`) ingest upserting the `latest` row in D1 `homelab_telemetry`.
  - `GET /api/homelab/status` (`src/pages/api/homelab/status.ts`) — Reads sanitized snapshot from D1 with public caching (`max-age=60`).
- **Astro Actions & server islands (`server:defer`)**: `src/actions/index.ts` handles terminal probes (in-memory per-isolate rate limiter, no KV writes) and form-based `reactToPost`. Deferred islands are `PostReactionsIsland.astro` (`src/pages/blog/[...slug].astro`), `SyntinelPulseIsland.astro` and `EdgeTelemetryIsland.astro` (`src/components/home/BentoGrid.astro`), and `HomelabStatusIsland.astro` (`src/content/portfolio/homelab.mdx`).
- **Sentry split & privacy**: `@sentry/astro` enables client only in `astro.config.mjs`; server Sentry wraps the Worker handler in `sentry.server.config.ts` (reads optional `env.SENTRY_DSN`). Both reuse `src/lib/sentry-privacy.ts` (`RESTRICTIVE_DATA_COLLECTION` and event/breadcrumb/span scrubbers).
- **Sitemap & redirects**: `astro.config.mjs` parses `public/_redirects` via `src/lib/sitemap-redirects.mjs` to register redirect paths in the generated sitemap.
- **Content schemas**: Add/edit collection frontmatter fields in `src/content/schemas.ts`, imported by `src/content.config.ts`.

## Conventions & Guardrails
- **CodeScene**: After changing code, run `code_health_review` on the changed files. If Code Health drops, fix the issues, run the review again, and use `code_health_score` to confirm the result. Before finishing, run `pre_commit_code_health_safeguard` and only stop when it passes.
- **Line endings**: Use LF (`\n`) only; no CRLF.
- **D1 over KV**: Persistent writes (`blog_reactions`, `homelab_telemetry`) and rate limits stay on D1 or in-memory isolate limits rather than Workers KV. Keep D1 migrations in `migrations/*.sql` idempotent (`IF NOT EXISTS`); `.gitignore` ignores other `*.sql` files.
- **Do not edit manually**: `worker-configuration.d.ts` (generated by `wrangler types`), `.astro/`, `.cloudflare/`, and `dist/`.
- **Verification**: Run `npm run lint`, `npm run typecheck`, `npm run test`, and `npm run build` before opening a PR for non-`tools/**` changes.
- **TypeScript / ESLint**: Do not introduce unused lint warnings; keep `src/lib/` pure/node-testable so Vitest runs without the Workers runtime.

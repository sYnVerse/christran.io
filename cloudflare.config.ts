import { execSync } from "node:child_process";
import { bindings, defineConfig } from "cf/config";

function readGitCommitSha(): string {
  try {
    return execSync("git rev-parse HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

const sentryRelease =
  process.env.SENTRY_RELEASE?.trim() ||
  process.env.GITHUB_SHA?.trim() ||
  process.env.WORKERS_CI_COMMIT_SHA?.trim() ||
  readGitCommitSha();

export default defineConfig({
  worker: {
    name: "website",
    compatibilityDate: "2026-10-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./sentry.server.config.ts",
    workersDev: false,
    previewUrls: true,
    domains: ["christran.io", "www.christran.io"],
    assets: {
      notFoundHandling: "404-page",
    },
    env: {
      CF_VERSION_METADATA: bindings.versionMetadata(),
      SENTRY_ENVIRONMENT: bindings.text("production"),
      ...(sentryRelease ? { SENTRY_RELEASE: bindings.text(sentryRelease) } : {}),
      SESSION: bindings.kv({ id: "397d9c376cb94bff8e14c260cf11d9fa" }),
      // Shared D1 database (Free tier: 100k row writes/day, 5M row reads/day)
      // reused by blog reactions (#95) and homelab cluster telemetry (#109).
      DB: bindings.d1({ id: "1036c8cb-5763-48d0-ab9a-d4447001c79f" }),
      // Secret Bearer token for authenticated POST /api/homelab/heartbeat ingest (#109).
      HOMELAB_HEARTBEAT_SECRET: bindings.secret(),
    },
    observability: {
      enabled: true,
    },
  },
});

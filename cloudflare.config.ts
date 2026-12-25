import { bindings, defineConfig } from "cf/config";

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
    },
    observability: {
      enabled: true,
    },
  },
});

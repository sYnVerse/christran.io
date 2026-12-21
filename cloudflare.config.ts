import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "website",
    compatibilityDate: "2026-10-01",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    previewUrls: true,
    domains: ["christran.io", "www.christran.io"],
    assets: {
      notFoundHandling: "404-page",
    },
    observability: {
      enabled: true,
    },
  },
});

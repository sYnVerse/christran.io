// @ts-check
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { unified } from "@astrojs/markdown-remark";
import fs from "node:fs";
import { parseRedirectUrls } from "./src/lib/sitemap-redirects.mjs";

import cloudflare from "@astrojs/cloudflare";
import sentry from "@sentry/astro";

const siteUrl = "https://christran.io";
const hasSentryAuthToken = Boolean(process.env.SENTRY_AUTH_TOKEN);

// Read and parse public/_redirects to add to sitemap
/** @type {string[]} */
let redirectUrls = [];
try {
  const redirectsPath = new URL("./public/_redirects", import.meta.url);
  const fileContent = fs.readFileSync(redirectsPath, "utf-8");
  redirectUrls = parseRedirectUrls(fileContent, siteUrl);
} catch (error) {
  console.error("Failed to read public/_redirects", error);
}

// https://astro.build/config
export default defineConfig({
  site: siteUrl,
  integrations: [
    mdx(),
    sitemap({
      customPages: redirectUrls,
    }),
    sentry({
      // Server-side Sentry is wired directly via the custom Worker entrypoint
      // (sentry.server.config.ts in cloudflare.config.ts) to avoid double-wrapping
      // or circular page-ssr imports.
      enabled: {
        client: true,
        server: false,
      },
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT ?? "christran-io",
      authToken: process.env.SENTRY_AUTH_TOKEN,
      sourcemaps: hasSentryAuthToken
        ? { delete: true }
        : { upload: false, injectDebugIds: false },
      release: hasSentryAuthToken ? undefined : { create: false, finalize: false },
      bundleSizeOptimizations: {
        excludeDebugStatements: true,
        excludeTracing: { client: true, server: false },
        excludeReplayShadowDom: true,
        excludeReplayIframe: true,
        excludeReplayWorker: true,
      },
      silent: !hasSentryAuthToken,
      telemetry: false,
    }),
  ],
  markdown: {
    processor: unified({
      remarkPlugins: [remarkMath],
      rehypePlugins: [rehypeKatex],
    }),
  },
  build: {
    inlineStylesheets: "auto",
  },
  adapter: cloudflare({
    prerenderEnvironment: "node",
  }),
});

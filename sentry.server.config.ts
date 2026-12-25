import * as Sentry from "@sentry/cloudflare";
import handler from "@astrojs/cloudflare/entrypoints/server";
import {
  RESTRICTIVE_DATA_COLLECTION,
  scrubBreadcrumb,
  scrubEvent,
  scrubSpan,
} from "./src/lib/sentry-privacy";

type SentryEnv = Env & {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  CF_VERSION_METADATA?: WorkerVersionMetadata;
};

export default Sentry.withSentry<SentryEnv>(
  (env) => ({
    dsn: env.SENTRY_DSN,
    enabled: Boolean(env.SENTRY_DSN),
    environment: env.SENTRY_ENVIRONMENT,
    release: env.CF_VERSION_METADATA?.id,
    tracesSampleRate: env.SENTRY_ENVIRONMENT === "development" ? 1.0 : 0.1,
    // Keep frameContextLines at its default (5).
    dataCollection: RESTRICTIVE_DATA_COLLECTION,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
    beforeSendSpan: (span) => scrubSpan(span),
  }),
  handler,
);

import * as Sentry from "@sentry/cloudflare";
import handler from "@astrojs/cloudflare/entrypoints/server";
import {
  RESTRICTIVE_DATA_COLLECTION,
  createServerTracesSampler,
  resolveSentryRelease,
  scrubBreadcrumb,
  scrubEvent,
  scrubSpan,
} from "./src/lib/sentry-privacy";

declare const __SENTRY_RELEASE__: string | undefined;

type SentryEnv = Env & {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  SENTRY_RELEASE?: string;
  CF_VERSION_METADATA?: WorkerVersionMetadata;
};

const BUILD_SENTRY_RELEASE =
  typeof __SENTRY_RELEASE__ === "string" ? __SENTRY_RELEASE__ : undefined;

export default Sentry.withSentry<SentryEnv>(
  (env) => {
    const environment = env.SENTRY_ENVIRONMENT || "production";
    const release = resolveSentryRelease(
      env.SENTRY_RELEASE,
      BUILD_SENTRY_RELEASE,
      env.CF_VERSION_METADATA?.id,
    );

    return {
      dsn: env.SENTRY_DSN,
      enabled: Boolean(env.SENTRY_DSN),
      environment,
      ...(release ? { release } : {}),
      tracesSampler: createServerTracesSampler(environment),
      // Keep frameContextLines at its default (5).
      dataCollection: RESTRICTIVE_DATA_COLLECTION,
      beforeSend: (event) => scrubEvent(event),
      beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
      beforeSendSpan: (span) => scrubSpan(span),
    };
  },
  handler,
);

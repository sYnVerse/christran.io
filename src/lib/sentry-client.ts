import { captureException, init } from "@sentry/astro";
import {
  RESTRICTIVE_DATA_COLLECTION,
  scrubBreadcrumb,
  scrubEvent,
} from "./sentry-privacy";

declare const __SENTRY_RELEASE__: string | undefined;

export function initSentryClient(dsn: string, environment: string): void {
  const release =
    typeof __SENTRY_RELEASE__ === "string" && __SENTRY_RELEASE__.trim().length > 0
      ? __SENTRY_RELEASE__.trim()
      : undefined;

  init({
    dsn,
    enabled: Boolean(dsn),
    environment,
    ...(release ? { release } : {}),
    // Keep frameContextLines at its default (5).
    dataCollection: RESTRICTIVE_DATA_COLLECTION,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
  });
}

export { captureException };

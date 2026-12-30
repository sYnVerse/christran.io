import { captureException, init } from "@sentry/astro";
import {
  RESTRICTIVE_DATA_COLLECTION,
  scrubBreadcrumb,
  scrubEvent,
} from "./sentry-privacy";

export function initSentryClient(dsn: string, environment: string): void {
  init({
    dsn,
    enabled: Boolean(dsn),
    environment,
    // Keep frameContextLines at its default (5).
    dataCollection: RESTRICTIVE_DATA_COLLECTION,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
  });
}

export { captureException };

const dsn = import.meta.env.PUBLIC_SENTRY_DSN;
const MAX_EARLY_ERRORS = 20;

interface EarlyErrorBuffer {
  errors: unknown[];
  cleanup: () => void;
}

function extractEarlyError(event: ErrorEvent | PromiseRejectionEvent): unknown {
  if ("reason" in event) return event.reason;
  if (event.error !== undefined && event.error !== null) return event.error;
  return new Error(event.message || "Unhandled window error");
}

function createEarlyErrorBuffer(): EarlyErrorBuffer {
  const errors: unknown[] = [];

  const record = (event: ErrorEvent | PromiseRejectionEvent): void => {
    if (errors.length >= MAX_EARLY_ERRORS) return;
    errors.push(extractEarlyError(event));
  };

  window.addEventListener("error", record);
  window.addEventListener("unhandledrejection", record);

  return {
    errors,
    cleanup: () => {
      window.removeEventListener("error", record);
      window.removeEventListener("unhandledrejection", record);
    },
  };
}

async function loadAndInitSentry(
  sentryDsn: string,
  buffer: EarlyErrorBuffer,
): Promise<void> {
  try {
    const { initSentryClient, captureException } = await import(
      "./src/lib/sentry-client"
    );

    initSentryClient(sentryDsn, import.meta.env.MODE);

    buffer.cleanup();
    for (const err of buffer.errors.splice(0)) {
      captureException(err);
    }
  } catch {
    buffer.cleanup();
    buffer.errors.length = 0;
  }
}

function scheduleSentryInit(sentryDsn: string, buffer: EarlyErrorBuffer): void {
  const start = () => {
    void loadAndInitSentry(sentryDsn, buffer);
  };

  const runWhenIdle = () => {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(start, { timeout: 3000 });
    } else {
      window.setTimeout(start, 1500);
    }
  };

  if (document.readyState === "complete") {
    runWhenIdle();
  } else {
    window.addEventListener("load", runWhenIdle, { once: true });
  }
}

if (dsn && typeof window !== "undefined") {
  const earlyBuffer = createEarlyErrorBuffer();
  scheduleSentryInit(dsn, earlyBuffer);
}

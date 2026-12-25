import type { Breadcrumb, ErrorEvent, StreamedSpanJSON } from "@sentry/core";

export const RESTRICTIVE_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

const SENSITIVE_DATA_KEY =
  /^(?:headers?|request_headers|response_headers|cookies?|set-cookie|body|request_body|response_body|data|query|query_string|params|fragment|authorization|auth|token|secret|password|passwd|api[_-]?key|private[_-]?key|session|credentials?)$/i;

const SENSITIVE_SPAN_ATTR_KEY =
  /^(?:url\.query|url\.fragment|http\.query|http\.fragment|http\.cookie|http\.referer|referer|referrer|http\.client_ip|client\.address|network\.peer\.address|user\.|enduser\.|http\.request\.header\.|http\.response\.header\.|http\.headers\.|http\.request\.body|http\.response\.body|http\.request\.cookies|http\.response\.cookies|graphql\.|gen_ai\.|mcp\.|db\.query\.parameter|db\.statement\.parameters|messaging\.message\.body)|(?:authorization|cookie|token|secret|password|api[_.-]?key|private[_.-]?key)/i;

const URL_DATA_KEY =
  /^(?:url|from|to|location|referer|referrer|http\.url|http\.target|url\.full|navigation\.to|navigation\.from)$/i;

export function stripUrlQueryAndHash(raw: string): string {
  if (!raw || (!raw.includes("?") && !raw.includes("#"))) {
    return raw;
  }

  try {
    const parsed = new URL(raw);
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return raw.replace(/[?#].*$/, "");
  }
}

function scrubDataRecord(record: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (SENSITIVE_DATA_KEY.test(key)) {
      continue;
    }
    if (typeof value === "string" && URL_DATA_KEY.test(key)) {
      cleaned[key] = stripUrlQueryAndHash(value);
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  if (breadcrumb.data && typeof breadcrumb.data === "object") {
    breadcrumb.data = scrubDataRecord(breadcrumb.data);
  }
  return breadcrumb;
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  delete event.user;

  if (event.request) {
    delete event.request.headers;
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    delete event.request.env;
    if (typeof event.request.url === "string") {
      event.request.url = stripUrlQueryAndHash(event.request.url);
    }
  }

  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs.map((crumb) => scrubBreadcrumb(crumb));
  }

  return event;
}

export function scrubSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  if (typeof span.name === "string") {
    span.name = stripUrlQueryAndHash(span.name);
  }

  if (span.attributes && typeof span.attributes === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(span.attributes)) {
      if (SENSITIVE_SPAN_ATTR_KEY.test(key)) {
        continue;
      }
      if (typeof value === "string" && URL_DATA_KEY.test(key)) {
        cleaned[key] = stripUrlQueryAndHash(value);
        continue;
      }
      cleaned[key] = value;
    }
    span.attributes = cleaned;
  }

  return span;
}

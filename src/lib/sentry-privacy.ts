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
  if (!raw) return raw;
  if (!/[?#]/.test(raw)) return raw;

  try {
    const parsed = new URL(raw);
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return raw.replace(/[?#].*$/, "");
  }
}

function scrubRecord(record: Record<string, unknown>): Record<string, unknown> {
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

function scrubRequest(request: NonNullable<ErrorEvent["request"]>): void {
  delete request.headers;
  delete request.cookies;
  delete request.data;
  delete request.query_string;
  delete request.env;
  if (typeof request.url === "string") {
    request.url = stripUrlQueryAndHash(request.url);
  }
}

function scrubContexts(
  contexts: NonNullable<ErrorEvent["contexts"]>,
): NonNullable<ErrorEvent["contexts"]> {
  const cleaned: NonNullable<ErrorEvent["contexts"]> = {};
  for (const [name, value] of Object.entries(contexts)) {
    if (SENSITIVE_DATA_KEY.test(name)) {
      continue;
    }
    if (value && typeof value === "object") {
      cleaned[name] = scrubRecord(value);
    }
  }
  return cleaned;
}

function scrubTags(
  tags: NonNullable<ErrorEvent["tags"]>,
): NonNullable<ErrorEvent["tags"]> {
  const cleaned: NonNullable<ErrorEvent["tags"]> = {};
  for (const [key, value] of Object.entries(tags)) {
    if (SENSITIVE_DATA_KEY.test(key)) {
      continue;
    }
    cleaned[key] =
      typeof value === "string" && URL_DATA_KEY.test(key)
        ? stripUrlQueryAndHash(value)
        : value;
  }
  return cleaned;
}

export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  if (breadcrumb.data && typeof breadcrumb.data === "object") {
    breadcrumb.data = scrubRecord(breadcrumb.data);
  }
  return breadcrumb;
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  delete event.user;
  delete event.extra;

  if (event.request) {
    scrubRequest(event.request);
  }

  if (event.contexts && typeof event.contexts === "object") {
    event.contexts = scrubContexts(event.contexts);
  }

  if (event.tags && typeof event.tags === "object") {
    event.tags = scrubTags(event.tags);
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

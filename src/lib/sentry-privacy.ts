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

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object") return false;
  return value !== null;
}

function isUrlString(key: string, value: unknown): value is string {
  if (typeof value !== "string") return false;
  return URL_DATA_KEY.test(key);
}

function scrubStringField(value: string | undefined): string | undefined {
  return typeof value === "string" ? stripUrlQueryAndHash(value) : value;
}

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

function scrubRecordEntry(
  key: string,
  value: unknown,
  sensitivePattern: RegExp,
): [string, unknown] | null {
  if (sensitivePattern.test(key)) return null;
  const cleaned = isUrlString(key, value) ? stripUrlQueryAndHash(value) : value;
  return [key, cleaned];
}

function scrubEntries(
  record: Record<string, unknown>,
  sensitivePattern: RegExp,
): Record<string, unknown> {
  const entries = Object.entries(record)
    .map(([key, value]) => scrubRecordEntry(key, value, sensitivePattern))
    .filter((entry): entry is [string, unknown] => entry !== null);
  return Object.fromEntries(entries);
}

function scrubRecord(record: Record<string, unknown>): Record<string, unknown> {
  return scrubEntries(record, SENSITIVE_DATA_KEY);
}

function scrubRequest(request: ErrorEvent["request"]): void {
  if (!request) return;
  delete request.headers;
  delete request.cookies;
  delete request.data;
  delete request.query_string;
  delete request.env;
  request.url = scrubStringField(request.url);
}

function scrubContextEntry(
  name: string,
  value: unknown,
): [string, Record<string, unknown>] | null {
  if (SENSITIVE_DATA_KEY.test(name)) return null;
  if (!isRecord(value)) return null;
  return [name, scrubRecord(value)];
}

function scrubContexts(
  contexts: NonNullable<ErrorEvent["contexts"]>,
): NonNullable<ErrorEvent["contexts"]> {
  const entries = Object.entries(contexts)
    .map(([name, value]) => scrubContextEntry(name, value))
    .filter((entry): entry is [string, Record<string, unknown>] => entry !== null);
  return Object.fromEntries(entries);
}

function scrubTags(
  tags: NonNullable<ErrorEvent["tags"]>,
): NonNullable<ErrorEvent["tags"]> {
  return scrubRecord(tags) as NonNullable<ErrorEvent["tags"]>;
}

export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  if (isRecord(breadcrumb.data)) {
    breadcrumb.data = scrubRecord(breadcrumb.data);
  }
  return breadcrumb;
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  delete event.user;
  delete event.extra;
  scrubRequest(event.request);

  if (isRecord(event.contexts)) {
    event.contexts = scrubContexts(event.contexts);
  }
  if (isRecord(event.tags)) {
    event.tags = scrubTags(event.tags);
  }
  event.breadcrumbs = event.breadcrumbs?.map(scrubBreadcrumb);

  return event;
}

export function scrubSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  span.name = scrubStringField(span.name) ?? span.name;
  if (isRecord(span.attributes)) {
    span.attributes = scrubEntries(span.attributes, SENSITIVE_SPAN_ATTR_KEY);
  }
  return span;
}

const SCANNER_PROBE_PATTERNS: RegExp[] = [
  /^\/\.env(?:$|[/.])/i,
  /^\/\.git(?:$|\/)/i,
  /^\/wp-admin(?:$|\/)/i,
  /^\/wp-login(?:\.php)?(?:$|\/)/i,
  /^\/xmlrpc\.php$/i,
  /^\/config\.json$/i,
  /^\/appsettings\.json$/i,
  /\.php$/i,
  /\.aspx?$/i,
];

export interface ServerTraceSamplingContext {
  name?: string;
  attributes?: Record<string, unknown>;
  normalizedRequest?: { url?: string };
}

function extractPathname(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (raw.startsWith("/")) {
    return stripUrlQueryAndHash(raw);
  }
  try {
    return new URL(raw).pathname;
  } catch {
    return null;
  }
}

function extractPathFromName(name: unknown): string | null {
  if (typeof name !== "string" || name.length === 0) return null;
  const trimmed = name.trim();
  const spaceIndex = trimmed.indexOf(" ");
  const candidate = spaceIndex === -1 ? trimmed : trimmed.slice(spaceIndex + 1);
  return extractPathname(candidate);
}

function resolveSamplingPathname(context: ServerTraceSamplingContext): string | null {
  const attrs = context.attributes;
  const candidates = [
    extractPathname(context.normalizedRequest?.url),
    extractPathname(attrs?.["url.path"]),
    extractPathname(attrs?.["http.target"]),
    extractPathname(attrs?.["url.full"]),
    extractPathFromName(context.name),
  ];
  return candidates.find((path) => path !== null) ?? null;
}

export function isScannerProbePath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const clean = stripUrlQueryAndHash(pathname);
  return SCANNER_PROBE_PATTERNS.some((pattern) => pattern.test(clean));
}

export function createServerTracesSampler(environment: string) {
  const baseRate = environment === "development" ? 1.0 : 0.1;
  return (context: ServerTraceSamplingContext): number => {
    const pathname = resolveSamplingPathname(context);
    return isScannerProbePath(pathname) ? 0 : baseRate;
  };
}

export function resolveSentryRelease(
  envRelease: string | undefined,
  buildRelease: string | undefined,
  cfVersionId: string | undefined,
): string | undefined {
  return envRelease?.trim() || buildRelease?.trim() || cfVersionId?.trim() || undefined;
}

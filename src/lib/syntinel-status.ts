import { parseSyntinelOutages, type SyntinelOutageEntry, type SyntinelSummary } from './home-helpers';

export const SYNTINEL_API_URL = 'https://syntinel.christran.io/api/outages';
export const SYNTINEL_CACHE_KEY_URL = 'https://christran.io/__edge-cache/syntinel-outages';
export const DEFAULT_CACHE_TTL_SECONDS = 45;
export const DEFAULT_STALE_TTL_SECONDS = 600;
export const DEFAULT_TIMEOUT_MS = 6000;

const SYNVERSE_SERVICE_PATTERN = /(?:^|[^a-z0-9])(syntinel|synx|synapse|syntools|christran)(?:$|[^a-z0-9])/i;
const CLOUDFLARE_PATTERN = /(?:^|[^a-z0-9])cloudflare(?:$|[^a-z0-9])/i;
const SEVERE_STATUSES = new Set(['down', 'outage', 'major', 'critical']);
const OPERATIONAL_STATUSES = new Set(['up', 'operational', 'ok']);
const inFlightRefreshes = new Map<string, Promise<void>>();

export interface CacheLike {
	match(request: Request | string): Promise<Response | undefined>;
	put(request: Request | string, response: Response): Promise<void>;
}

export interface SyntinelStatusSnapshot {
	state: 'healthy' | 'advisories' | 'degraded' | 'unavailable';
	badgeLabel: 'Live Feed' | `${number} Advisory` | `${number} Advisories` | 'Degraded' | 'Static Snapshot';
	stackHealthy: boolean | null;
	cached: boolean;
	totalServices: number | null;
	operationalCount: number | null;
	activeIncidents: number | null;
	avgLatencyMs: number | null;
	statusNote: string;
	fetchedAt: string;
}

export interface FetchSyntinelOptions {
	url?: string;
	timeoutMs?: number;
	cacheTtlSeconds?: number;
	cache?: CacheLike | null;
	fetchImpl?: typeof fetch;
	waitUntil?: (promise: Promise<unknown>) => void;
	now?: () => number;
}

interface SnapshotBuildInput {
	payload: unknown;
	latencyMs: number | null;
	cached: boolean;
	fetchedAt: string;
}

interface SnapshotFormatContext {
	summary: SyntinelSummary;
	cached: boolean;
	effectiveLatency: number | null;
	suffix: string;
	fetchedAt: string;
}

interface CacheReadInput {
	cache: CacheLike | null;
	request: Request;
	fallbackFetchedAt: string;
	nowMs: number;
	cacheTtlSeconds: number;
}

interface CacheWriteInput {
	cache: CacheLike;
	request: Request;
	payload: unknown;
	rttMs: number;
	fetchedAt: string;
	maxAgeSeconds: number;
	waitUntil?: (promise: Promise<unknown>) => void;
}

interface CachedSnapshotResult {
	snapshot: SyntinelStatusSnapshot;
	isFresh: boolean;
}

interface ParsedFetchedAt {
	ms: number | null;
	iso: string;
}

type OriginFetchResult =
	| { ok: true; snapshot: SyntinelStatusSnapshot }
	| { ok: false; reason: string };

interface OriginFetchInput {
	url: string;
	timeoutMs: number;
	fetchImpl: typeof fetch;
	cache: CacheLike | null;
	cacheRequest: Request;
	cacheMaxAgeSeconds: number;
	fetchedAt: string;
	now: () => number;
	waitUntil?: (promise: Promise<unknown>) => void;
}

function resolveDefaultCache(): CacheLike | null {
	try {
		const globalCaches = (globalThis as { caches?: { default?: CacheLike } }).caches;
		return globalCaches?.default ?? null;
	} catch {
		return null;
	}
}

function isImpactedStatus(status: unknown): status is string {
	if (typeof status !== 'string') return false;
	const normalized = status.toLowerCase().trim();
	return normalized.length > 0 && !OPERATIONAL_STATUSES.has(normalized);
}

function isSevereStatus(status: unknown): boolean {
	if (typeof status !== 'string') return false;
	return SEVERE_STATUSES.has(status.toLowerCase().trim());
}

function entryHaystack(entry: SyntinelOutageEntry): string {
	return [entry.id, entry.service, entry.title]
		.filter((val): val is string => typeof val === 'string' && val.trim().length > 0)
		.join(' ');
}

function entryDisplayTitle(entry: SyntinelOutageEntry): string {
	if (typeof entry.title === 'string' && entry.title.trim()) {
		return entry.title.trim();
	}
	return entry.service?.trim() ?? '';
}

function isCoreStackImpact(entry: SyntinelOutageEntry): boolean {
	const haystack = entryHaystack(entry);
	if (!haystack) return false;

	// Any non-operational status on a sYnVerse-owned service is a core stack impact.
	if (SYNVERSE_SERVICE_PATTERN.test(haystack)) {
		return true;
	}

	// Cloudflare's global Statuspage frequently reports minor/degraded for WARP or regional
	// PoP maintenance while Workers HTTP serving remains healthy; only escalate severe outages.
	return CLOUDFLARE_PATTERN.test(haystack) && isSevereStatus(entry.status);
}

function findImpactedCoreEntries(payload: unknown): SyntinelOutageEntry[] {
	if (!Array.isArray(payload)) return [];
	return payload.filter((raw): raw is SyntinelOutageEntry => {
		if (!raw || typeof raw !== 'object') return false;
		const entry = raw as SyntinelOutageEntry;
		return isImpactedStatus(entry.status) && isCoreStackImpact(entry);
	});
}

function buildDegradedSnapshot(
	ctx: SnapshotFormatContext,
	impactedCore: SyntinelOutageEntry[],
): SyntinelStatusSnapshot {
	const coreTitles = impactedCore.map(entryDisplayTitle).filter(Boolean);
	const top = (coreTitles.length > 0 ? coreTitles : ctx.summary.incidentTitles).slice(0, 2).join(', ');
	const otherCount = Math.max(0, ctx.summary.activeIncidents - impactedCore.length);
	const otherSuffix = otherCount > 0 ? ` (+${otherCount} global)` : '';

	return {
		state: 'degraded',
		badgeLabel: 'Degraded',
		stackHealthy: false,
		cached: ctx.cached,
		totalServices: ctx.summary.totalServices,
		operationalCount: ctx.summary.operationalCount,
		activeIncidents: ctx.summary.activeIncidents,
		avgLatencyMs: ctx.effectiveLatency,
		statusNote: `Core stack impact: ${top || 'hosting service'}${otherSuffix}${ctx.suffix}`,
		fetchedAt: ctx.fetchedAt,
	};
}

function buildAdvisoriesSnapshot(ctx: SnapshotFormatContext): SyntinelStatusSnapshot {
	const count = ctx.summary.activeIncidents;
	const top = ctx.summary.incidentTitles.slice(0, 2).join(', ');
	const advisoryWord = count === 1 ? 'advisory' : 'advisories';

	return {
		state: 'advisories',
		badgeLabel: count === 1 ? '1 Advisory' : `${count} Advisories`,
		stackHealthy: true,
		cached: ctx.cached,
		totalServices: ctx.summary.totalServices,
		operationalCount: ctx.summary.operationalCount,
		activeIncidents: count,
		avgLatencyMs: ctx.effectiveLatency,
		statusNote: `sYnVerse stack operational · ${count} global ${advisoryWord} tracked${top ? ` (${top})` : ''}${ctx.suffix}`,
		fetchedAt: ctx.fetchedAt,
	};
}

function buildHealthySnapshot(ctx: SnapshotFormatContext): SyntinelStatusSnapshot {
	return {
		state: 'healthy',
		badgeLabel: 'Live Feed',
		stackHealthy: true,
		cached: ctx.cached,
		totalServices: ctx.summary.totalServices,
		operationalCount: ctx.summary.operationalCount,
		activeIncidents: 0,
		avgLatencyMs: ctx.effectiveLatency,
		statusNote: `All ${ctx.summary.totalServices} tracked global providers operational${ctx.suffix}`,
		fetchedAt: ctx.fetchedAt,
	};
}

function buildSnapshotFromPayload(input: SnapshotBuildInput): SyntinelStatusSnapshot | null {
	const summary = parseSyntinelOutages(input.payload);
	if (!summary) return null;

	const effectiveLatency = summary.avgLatencyMs ?? input.latencyMs;
	const latencySuffix = effectiveLatency !== null ? ` · ${effectiveLatency} ms` : '';
	const cacheSuffix = input.cached ? ' (edge cached)' : '';
	const ctx: SnapshotFormatContext = {
		summary,
		cached: input.cached,
		effectiveLatency,
		suffix: `${latencySuffix}${cacheSuffix}`,
		fetchedAt: input.fetchedAt,
	};

	if (summary.activeIncidents === 0) {
		return buildHealthySnapshot(ctx);
	}

	const impactedCore = findImpactedCoreEntries(input.payload);
	if (impactedCore.length > 0) {
		return buildDegradedSnapshot(ctx, impactedCore);
	}

	return buildAdvisoriesSnapshot(ctx);
}

function buildUnavailableSnapshot(reason: string, fetchedAt: string): SyntinelStatusSnapshot {
	return {
		state: 'unavailable',
		badgeLabel: 'Static Snapshot',
		stackHealthy: null,
		cached: false,
		totalServices: null,
		operationalCount: null,
		activeIncidents: null,
		avgLatencyMs: null,
		statusNote: `${reason} Core apps hosted on Cloudflare Workers.`,
		fetchedAt,
	};
}

function parseLatencyHeader(headers: Headers): number | null {
	const value = headers.get('x-syntinel-rtt-ms');
	return value !== null && /^\d+$/.test(value) ? Number(value) : null;
}

function parseFetchedAt(headerValue: string | null, fallbackFetchedAt: string): ParsedFetchedAt {
	const trimmed = headerValue?.trim();
	if (!trimmed) {
		return { ms: null, iso: fallbackFetchedAt };
	}

	if (/^\d+$/.test(trimmed)) {
		const ms = Number(trimmed);
		const date = new Date(ms);
		if (Number.isFinite(date.getTime())) {
			return { ms, iso: date.toISOString() };
		}
		return { ms: null, iso: fallbackFetchedAt };
	}

	const parsed = Date.parse(trimmed);
	return Number.isFinite(parsed)
		? { ms: parsed, iso: trimmed }
		: { ms: null, iso: fallbackFetchedAt };
}

async function readCachedSnapshot(input: CacheReadInput): Promise<CachedSnapshotResult | null> {
	if (!input.cache) return null;
	try {
		const cachedRes = await input.cache.match(input.request);
		if (!cachedRes?.ok) return null;
		const payload = await cachedRes.json();
		const parsedFetchedAt = parseFetchedAt(
			cachedRes.headers.get('x-syntinel-fetched-at'),
			input.fallbackFetchedAt,
		);
		const snapshot = buildSnapshotFromPayload({
			payload,
			latencyMs: parseLatencyHeader(cachedRes.headers),
			cached: true,
			fetchedAt: parsedFetchedAt.iso,
		});
		if (!snapshot) return null;

		const ageSeconds =
			parsedFetchedAt.ms === null
				? Number.POSITIVE_INFINITY
				: Math.max(0, (input.nowMs - parsedFetchedAt.ms) / 1000);
		return {
			snapshot,
			isFresh: input.cacheTtlSeconds > 0 && ageSeconds <= input.cacheTtlSeconds,
		};
	} catch {
		// Ignore cache read failures and fall through to origin fetch
		return null;
	}
}

async function writeCachedSnapshot(input: CacheWriteInput): Promise<void> {
	if (input.maxAgeSeconds <= 0) return;
	const cacheResponse = new Response(JSON.stringify(input.payload), {
		status: 200,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': `public, max-age=${input.maxAgeSeconds}`,
			'x-syntinel-rtt-ms': String(input.rttMs),
			'x-syntinel-fetched-at': input.fetchedAt,
		},
	});
	const putPromise = input.cache.put(input.request, cacheResponse).catch(() => {});
	if (input.waitUntil) {
		input.waitUntil(putPromise);
	} else {
		await putPromise;
	}
}

function unavailableReasonForError(error: unknown): string {
	const isTimeout = error instanceof Error && error.name === 'AbortError';
	return isTimeout
		? 'sYntinel status check timed out.'
		: 'sYntinel live feed is temporarily unreachable.';
}

async function performOriginFetch(input: OriginFetchInput): Promise<OriginFetchResult> {
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), input.timeoutMs);
	const started = input.now();

	try {
		const res = await input.fetchImpl(input.url, {
			method: 'GET',
			headers: { Accept: 'application/json' },
			signal: controller.signal,
		});

		if (!res.ok) {
			return { ok: false, reason: `sYntinel returned HTTP ${res.status}.` };
		}

		const payload = await res.json();
		const rttMs = Math.max(1, Math.round(input.now() - started));
		const snapshot = buildSnapshotFromPayload({
			payload,
			latencyMs: rttMs,
			cached: false,
			fetchedAt: input.fetchedAt,
		});

		if (!snapshot) {
			return { ok: false, reason: 'sYntinel returned an unexpected payload.' };
		}

		if (input.cache) {
			await writeCachedSnapshot({
				cache: input.cache,
				request: input.cacheRequest,
				payload,
				rttMs,
				fetchedAt: input.fetchedAt,
				maxAgeSeconds: input.cacheMaxAgeSeconds,
				waitUntil: input.waitUntil,
			});
		}

		return { ok: true, snapshot };
	} catch (error) {
		return { ok: false, reason: unavailableReasonForError(error) };
	} finally {
		clearTimeout(timeoutId);
	}
}

interface ResolvedFetchConfig {
	url: string;
	timeoutMs: number;
	cacheTtlSeconds: number;
	cacheMaxAgeSeconds: number;
	fetchImpl: typeof fetch;
	cache: CacheLike | null;
	now: () => number;
	nowMs: number;
	fetchedAt: string;
	cacheRequest: Request;
}

function resolveFetchConfig(options: FetchSyntinelOptions): ResolvedFetchConfig {
	const cacheTtlSeconds = options.cacheTtlSeconds ?? DEFAULT_CACHE_TTL_SECONDS;
	const cacheDisabled = cacheTtlSeconds <= 0;
	const resolvedCache = options.cache === undefined ? resolveDefaultCache() : options.cache;
	const now = options.now ?? (() => Date.now());
	const nowMs = now();
	return {
		url: options.url ?? SYNTINEL_API_URL,
		timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
		cacheTtlSeconds,
		cacheMaxAgeSeconds: cacheDisabled ? 0 : Math.max(cacheTtlSeconds, DEFAULT_STALE_TTL_SECONDS),
		fetchImpl: options.fetchImpl ?? fetch,
		cache: cacheDisabled ? null : resolvedCache,
		now,
		nowMs,
		fetchedAt: new Date(nowMs).toISOString(),
		cacheRequest: new Request(SYNTINEL_CACHE_KEY_URL, { method: 'GET' }),
	};
}

function scheduleBackgroundRefresh(
	url: string,
	fetchInput: OriginFetchInput,
	waitUntil: (promise: Promise<unknown>) => void,
): void {
	const existing = inFlightRefreshes.get(url);
	if (existing) {
		waitUntil(existing);
		return;
	}

	const refreshPromise = performOriginFetch(fetchInput)
		.then(() => undefined, () => undefined)
		.finally(() => {
			inFlightRefreshes.delete(url);
		});
	inFlightRefreshes.set(url, refreshPromise);
	waitUntil(refreshPromise);
}

/**
 * Fetches sYntinel outage telemetry server-side with Cloudflare Cache API edge caching
 * (default 45s fresh window, 600s stale-while-revalidate/stale-on-error window) and
 * graceful timeout/error fallback. Never throws.
 */
export async function fetchSyntinelStatus(
	options: FetchSyntinelOptions = {},
): Promise<SyntinelStatusSnapshot> {
	const config = resolveFetchConfig(options);
	const cachedResult = await readCachedSnapshot({
		cache: config.cache,
		request: config.cacheRequest,
		fallbackFetchedAt: config.fetchedAt,
		nowMs: config.nowMs,
		cacheTtlSeconds: config.cacheTtlSeconds,
	});
	if (cachedResult?.isFresh) return cachedResult.snapshot;

	const baseFetchInput: OriginFetchInput = {
		url: config.url,
		timeoutMs: config.timeoutMs,
		fetchImpl: config.fetchImpl,
		cache: config.cache,
		cacheRequest: config.cacheRequest,
		cacheMaxAgeSeconds: config.cacheMaxAgeSeconds,
		fetchedAt: config.fetchedAt,
		now: config.now,
	};

	if (cachedResult && options.waitUntil) {
		scheduleBackgroundRefresh(config.url, baseFetchInput, options.waitUntil);
		return cachedResult.snapshot;
	}

	const liveResult = await performOriginFetch({
		...baseFetchInput,
		waitUntil: options.waitUntil,
	});

	if (liveResult.ok) return liveResult.snapshot;
	return cachedResult ? cachedResult.snapshot : buildUnavailableSnapshot(liveResult.reason, config.fetchedAt);
}

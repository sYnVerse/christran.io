import { parseSyntinelOutages } from './home-helpers';

export const SYNTINEL_API_URL = 'https://syntinel.christran.io/api/outages';
export const SYNTINEL_CACHE_KEY_URL = 'https://christran.io/__edge-cache/syntinel-outages';
export const DEFAULT_CACHE_TTL_SECONDS = 45;
export const DEFAULT_TIMEOUT_MS = 4000;

export interface CacheLike {
	match(request: Request | string): Promise<Response | undefined>;
	put(request: Request | string, response: Response): Promise<void>;
}

export interface SyntinelStatusSnapshot {
	state: 'healthy' | 'degraded' | 'unavailable';
	badgeLabel: 'Live Feed' | 'Degraded' | 'Static Snapshot';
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

function resolveDefaultCache(): CacheLike | null {
	try {
		const globalCaches = (globalThis as { caches?: { default?: CacheLike } }).caches;
		return globalCaches?.default ?? null;
	} catch {
		return null;
	}
}

function buildSnapshotFromPayload(
	payload: unknown,
	latencyMs: number | null,
	cached: boolean,
	fetchedAt: string,
): SyntinelStatusSnapshot | null {
	const summary = parseSyntinelOutages(payload);
	if (!summary) return null;

	const effectiveLatency = summary.avgLatencyMs ?? latencyMs;
	const latencySuffix = effectiveLatency !== null ? ` · ${effectiveLatency} ms` : '';
	const cacheSuffix = cached ? ' (edge cached)' : '';

	if (summary.activeIncidents > 0) {
		const top = summary.incidentTitles.slice(0, 2).join(', ');
		return {
			state: 'degraded',
			badgeLabel: 'Degraded',
			cached,
			totalServices: summary.totalServices,
			operationalCount: summary.operationalCount,
			activeIncidents: summary.activeIncidents,
			avgLatencyMs: effectiveLatency,
			statusNote: `${summary.activeIncidents} active global ${summary.activeIncidents === 1 ? 'advisory' : 'advisories'}${top ? ` (${top})` : ''}${latencySuffix}${cacheSuffix}`,
			fetchedAt,
		};
	}

	return {
		state: 'healthy',
		badgeLabel: 'Live Feed',
		cached,
		totalServices: summary.totalServices,
		operationalCount: summary.operationalCount,
		activeIncidents: 0,
		avgLatencyMs: effectiveLatency,
		statusNote: `All ${summary.totalServices} tracked global providers operational${latencySuffix}${cacheSuffix}`,
		fetchedAt,
	};
}

function buildUnavailableSnapshot(reason: string, fetchedAt: string): SyntinelStatusSnapshot {
	return {
		state: 'unavailable',
		badgeLabel: 'Static Snapshot',
		cached: false,
		totalServices: null,
		operationalCount: null,
		activeIncidents: null,
		avgLatencyMs: null,
		statusNote: `${reason} Core apps hosted on Cloudflare Workers.`,
		fetchedAt,
	};
}

/**
 * Fetches sYntinel outage telemetry server-side with Cloudflare Cache API edge caching
 * (default 45s TTL) and graceful timeout/error fallback. Never throws.
 */
export async function fetchSyntinelStatus(
	options: FetchSyntinelOptions = {},
): Promise<SyntinelStatusSnapshot> {
	const url = options.url ?? SYNTINEL_API_URL;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const cacheTtlSeconds = options.cacheTtlSeconds ?? DEFAULT_CACHE_TTL_SECONDS;
	const fetchImpl = options.fetchImpl ?? fetch;
	const cache = options.cache === undefined ? resolveDefaultCache() : options.cache;
	const now = options.now ?? (() => Date.now());
	const fetchedAt = new Date(now()).toISOString();
	const cacheRequest = new Request(SYNTINEL_CACHE_KEY_URL, { method: 'GET' });

	// 1. Check short-lived edge cache first
	if (cache) {
		try {
			const cachedRes = await cache.match(cacheRequest);
			if (cachedRes && cachedRes.ok) {
				const cachedPayload = await cachedRes.json();
				const cachedLatencyHeader = cachedRes.headers.get('x-syntinel-rtt-ms');
				const cachedLatency = cachedLatencyHeader !== null && /^\d+$/.test(cachedLatencyHeader)
					? Number(cachedLatencyHeader)
					: null;
				const cachedAt = cachedRes.headers.get('x-syntinel-fetched-at') ?? fetchedAt;
				const snapshot = buildSnapshotFromPayload(cachedPayload, cachedLatency, true, cachedAt);
				if (snapshot) return snapshot;
			}
		} catch {
			// Ignore cache read failures and fall through to origin fetch
		}
	}

	// 2. Fetch upstream with timeout
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
	const started = now();

	try {
		const res = await fetchImpl(url, {
			method: 'GET',
			headers: { Accept: 'application/json' },
			signal: controller.signal,
		});

		if (!res.ok) {
			return buildUnavailableSnapshot(`sYntinel returned HTTP ${res.status}.`, fetchedAt);
		}

		const payload = await res.json();
		const rttMs = Math.max(1, Math.round(now() - started));
		const snapshot = buildSnapshotFromPayload(payload, rttMs, false, fetchedAt);

		if (!snapshot) {
			return buildUnavailableSnapshot('sYntinel returned an unexpected payload.', fetchedAt);
		}

		// 3. Populate short-lived edge cache (non-blocking if waitUntil provided)
		if (cache && cacheTtlSeconds > 0) {
			const cacheResponse = new Response(JSON.stringify(payload), {
				status: 200,
				headers: {
					'Content-Type': 'application/json; charset=utf-8',
					'Cache-Control': `public, max-age=${cacheTtlSeconds}`,
					'x-syntinel-rtt-ms': String(rttMs),
					'x-syntinel-fetched-at': fetchedAt,
				},
			});
			const putPromise = cache.put(cacheRequest, cacheResponse).catch(() => {});
			if (options.waitUntil) {
				options.waitUntil(putPromise);
			} else {
				await putPromise;
			}
		}

		return snapshot;
	} catch (error) {
		const isTimeout = error instanceof Error && error.name === 'AbortError';
		const reason = isTimeout
			? 'sYntinel status check timed out.'
			: 'sYntinel live feed is temporarily unreachable.';
		return buildUnavailableSnapshot(reason, fetchedAt);
	} finally {
		clearTimeout(timeoutId);
	}
}

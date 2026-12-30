import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
	DEFAULT_CACHE_TTL_SECONDS,
	DEFAULT_STALE_TTL_SECONDS,
	DEFAULT_TIMEOUT_MS,
	SYNTINEL_CACHE_KEY_URL,
	fetchSyntinelStatus,
	type CacheLike,
} from '../src/lib/syntinel-status';

function createMockCache(): CacheLike & { store: Map<string, Response> } {
	const store = new Map<string, Response>();
	const keyOf = (req: Request | string) => (typeof req === 'string' ? req : req.url);
	return {
		store,
		async match(req) {
			const res = store.get(keyOf(req));
			return res ? res.clone() : undefined;
		},
		async put(req, response) {
			store.set(keyOf(req), response.clone());
		},
	};
}

describe('syntinel-status (#93)', () => {
	it('defaults timeout to 6000ms and stale cache max-age to 600s', () => {
		expect(DEFAULT_TIMEOUT_MS).toBe(6000);
		expect(DEFAULT_CACHE_TTL_SECONDS).toBe(45);
		expect(DEFAULT_STALE_TTL_SECONDS).toBe(600);
	});

	it('returns healthy snapshot and populates edge cache on miss', async () => {
		let currentTime = Date.parse('2026-12-27T08:00:00.000Z');
		const now = () => currentTime;
		const cache = createMockCache();
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify([
					{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 42 },
					{ id: '2', title: 'GitHub', status: 'operational', latencyMs: 58 },
				]),
				{ status: 200, headers: { 'Content-Type': 'application/json' } },
			),
		);

		const first = await fetchSyntinelStatus({ cache, fetchImpl, cacheTtlSeconds: 45, now });
		expect(first.state).toBe('healthy');
		expect(first.badgeLabel).toBe('Live Feed');
		expect(first.stackHealthy).toBe(true);
		expect(first.cached).toBe(false);
		expect(first.totalServices).toBe(2);
		expect(first.operationalCount).toBe(2);
		expect(first.activeIncidents).toBe(0);
		expect(first.avgLatencyMs).toBe(50);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(cache.store.size).toBe(1);

		const cachedEntry = [...cache.store.values()][0];
		expect(cachedEntry.headers.get('Cache-Control')).toBe('public, max-age=600');

		// Second call at exactly 45s hits fresh edge cache without calling fetch again
		currentTime += 45_000;
		const second = await fetchSyntinelStatus({ cache, fetchImpl, cacheTtlSeconds: 45, now });
		expect(second.state).toBe('healthy');
		expect(second.stackHealthy).toBe(true);
		expect(second.cached).toBe(true);
		expect(second.statusNote).toContain('edge cached');
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('serves stale cache immediately and refreshes in background when waitUntil is provided', async () => {
		let currentTime = Date.parse('2026-12-27T08:00:00.000Z');
		const now = () => currentTime;
		const cache = createMockCache();
		const pending: Promise<unknown>[] = [];
		const waitUntil = vi.fn((promise: Promise<unknown>) => {
			pending.push(promise);
		});

		const initialPayload = [
			{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 40 },
		];
		await cache.put(
			SYNTINEL_CACHE_KEY_URL,
			new Response(JSON.stringify(initialPayload), {
				status: 200,
				headers: {
					'Content-Type': 'application/json',
					'Cache-Control': 'public, max-age=600',
					'x-syntinel-rtt-ms': '40',
					'x-syntinel-fetched-at': new Date(currentTime).toISOString(),
				},
			}),
		);

		currentTime += 46_000;
		const refreshedPayload = [
			{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 25 },
			{ id: '2', title: 'GitHub', status: 'operational', latencyMs: 35 },
		];
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(JSON.stringify(refreshedPayload), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			}),
		);

		const result = await fetchSyntinelStatus({
			cache,
			fetchImpl,
			cacheTtlSeconds: 45,
			waitUntil,
			now,
		});

		// Returns stale cached snapshot immediately
		expect(result.state).toBe('healthy');
		expect(result.cached).toBe(true);
		expect(result.totalServices).toBe(1);
		expect(waitUntil).toHaveBeenCalledTimes(1);

		await Promise.all(pending);
		expect(fetchImpl).toHaveBeenCalledTimes(1);

		// Subsequent read sees the freshly updated cache entry
		const afterRefresh = await fetchSyntinelStatus({
			cache,
			fetchImpl,
			cacheTtlSeconds: 45,
			now,
		});
		expect(afterRefresh.cached).toBe(true);
		expect(afterRefresh.totalServices).toBe(2);
		expect(afterRefresh.avgLatencyMs).toBe(30);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('swallows background refresh errors when serving stale cache with waitUntil', async () => {
		let currentTime = Date.parse('2026-12-27T08:00:00.000Z');
		const now = () => currentTime;
		const cache = createMockCache();
		const pending: Promise<unknown>[] = [];
		const waitUntil = (promise: Promise<unknown>) => {
			pending.push(promise);
		};

		const initialFetchedAt = new Date(currentTime).toISOString();
		await cache.put(
			SYNTINEL_CACHE_KEY_URL,
			new Response(JSON.stringify([{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 40 }]), {
				status: 200,
				headers: {
					'Content-Type': 'application/json',
					'x-syntinel-fetched-at': String(currentTime),
				},
			}),
		);

		currentTime += 60_000;
		const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error('network down'));

		const result = await fetchSyntinelStatus({
			cache,
			fetchImpl,
			cacheTtlSeconds: 45,
			waitUntil,
			now,
		});

		expect(result.state).toBe('healthy');
		expect(result.cached).toBe(true);
		expect(result.fetchedAt).toBe(initialFetchedAt);
		await expect(Promise.all(pending)).resolves.toBeDefined();
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const cachedAfter = await cache.match(SYNTINEL_CACHE_KEY_URL);
		expect(cachedAfter?.headers.get('x-syntinel-fetched-at')).toBe(String(Date.parse(initialFetchedAt)));
	});

	it('falls back to stale cached snapshot without waitUntil when origin times out or returns 500', async () => {
		const initialTime = Date.parse('2026-12-27T08:00:00.000Z');
		const staleNow = () => initialTime + 90_000;
		const cache = createMockCache();

		await cache.put(
			SYNTINEL_CACHE_KEY_URL,
			new Response(
				JSON.stringify([{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 42 }]),
				{
					status: 200,
					headers: {
						'Content-Type': 'application/json',
						'Cache-Control': 'public, max-age=600',
						'x-syntinel-rtt-ms': '42',
						'x-syntinel-fetched-at': new Date(initialTime).toISOString(),
					},
				},
			),
		);

		const abortErr = new Error('The operation was aborted.');
		abortErr.name = 'AbortError';
		const timeoutFetch = vi.fn<typeof fetch>().mockRejectedValue(abortErr);

		const timeoutResult = await fetchSyntinelStatus({
			cache,
			fetchImpl: timeoutFetch,
			cacheTtlSeconds: 45,
			now: staleNow,
		});
		expect(timeoutResult.state).toBe('healthy');
		expect(timeoutResult.badgeLabel).toBe('Live Feed');
		expect(timeoutResult.cached).toBe(true);
		expect(timeoutResult.totalServices).toBe(1);
		expect(timeoutFetch).toHaveBeenCalledTimes(1);

		const serverErrorFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response('Internal Server Error', { status: 500 }));

		const errorResult = await fetchSyntinelStatus({
			cache,
			fetchImpl: serverErrorFetch,
			cacheTtlSeconds: 45,
			now: staleNow,
		});
		expect(errorResult.state).toBe('healthy');
		expect(errorResult.badgeLabel).toBe('Live Feed');
		expect(errorResult.cached).toBe(true);
		expect(errorResult.totalServices).toBe(1);
		expect(serverErrorFetch).toHaveBeenCalledTimes(1);

		// Unexpected payload on stale refresh also falls back to stale cached snapshot
		const badPayloadFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 200 }));

		const badPayloadResult = await fetchSyntinelStatus({
			cache,
			fetchImpl: badPayloadFetch,
			cacheTtlSeconds: 45,
			now: staleNow,
		});
		expect(badPayloadResult.state).toBe('healthy');
		expect(badPayloadResult.cached).toBe(true);
		expect(badPayloadFetch).toHaveBeenCalledTimes(1);
	});

	it('deduplicates concurrent stale refreshes per URL and allows a new refresh after settling', async () => {
		let currentTime = Date.parse('2026-12-27T08:00:00.000Z');
		const now = () => currentTime;
		const cache = createMockCache();
		const pending: Promise<unknown>[] = [];
		const waitUntil = vi.fn((promise: Promise<unknown>) => {
			pending.push(promise);
		});
		const testUrl = 'https://syntinel.christran.io/api/outages?test=dedupe';
		const jsonRes = (count: number) =>
			new Response(
				JSON.stringify(
					Array.from({ length: count }, (_, i) => ({
						id: String(i + 1),
						title: `Service ${i + 1}`,
						status: 'up',
						latencyMs: 30,
					})),
				),
				{ status: 200, headers: { 'Content-Type': 'application/json' } },
			);

		await cache.put(
			SYNTINEL_CACHE_KEY_URL,
			new Response(JSON.stringify([{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 40 }]), {
				status: 200,
				headers: {
					'Content-Type': 'application/json',
					'x-syntinel-fetched-at': new Date(currentTime).toISOString(),
				},
			}),
		);

		currentTime += 60_000;
		let resolveFirst!: (res: Response) => void;
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveFirst = resolve; }))
			.mockResolvedValueOnce(jsonRes(3));

		const opts = { url: testUrl, cache, fetchImpl, cacheTtlSeconds: 45, waitUntil, now };
		const [first, second] = await Promise.all([
			fetchSyntinelStatus(opts),
			fetchSyntinelStatus(opts),
		]);

		expect(first.cached).toBe(true);
		expect(second.cached).toBe(true);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(waitUntil).toHaveBeenCalledTimes(2);
		expect(pending[1]).toBe(pending[0]);

		resolveFirst(jsonRes(2));
		await Promise.all(pending);

		// Once settled and stale again, a fresh background refresh is allowed
		currentTime += 60_000;
		const third = await fetchSyntinelStatus(opts);
		expect(third.cached).toBe(true);
		expect(third.totalServices).toBe(2);
		await Promise.all(pending);
		expect(fetchImpl).toHaveBeenCalledTimes(2);

		const afterSecondRefresh = await fetchSyntinelStatus({ url: testUrl, cache, fetchImpl, cacheTtlSeconds: 45, now });
		expect(afterSecondRefresh.totalServices).toBe(3);
	});

	it('bypasses cache reads and writes when cacheTtlSeconds <= 0', async () => {
		const initialTime = Date.parse('2026-12-27T08:00:00.000Z');
		const cache = createMockCache();
		const waitUntil = vi.fn();

		await cache.put(
			SYNTINEL_CACHE_KEY_URL,
			new Response(JSON.stringify([{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 40 }]), {
				status: 200,
				headers: {
					'Content-Type': 'application/json',
					'x-syntinel-fetched-at': new Date(initialTime).toISOString(),
				},
			}),
		);

		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify([
					{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 15 },
					{ id: '2', title: 'GitHub', status: 'operational', latencyMs: 25 },
				]),
				{ status: 200, headers: { 'Content-Type': 'application/json' } },
			),
		);

		const result = await fetchSyntinelStatus({
			cache,
			fetchImpl,
			cacheTtlSeconds: 0,
			waitUntil,
			now: () => initialTime + 60_000,
		});

		expect(result.cached).toBe(false);
		expect(result.totalServices).toBe(2);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(waitUntil).not.toHaveBeenCalled();

		// Pre-existing cache entry was not overwritten
		const cachedAfter = await cache.match(SYNTINEL_CACHE_KEY_URL);
		const cachedPayload = await cachedAfter?.json();
		expect(cachedPayload).toHaveLength(1);
	});

	it('falls back cleanly for out-of-range numeric x-syntinel-fetched-at headers', async () => {
		const nowTime = Date.parse('2026-12-27T08:00:00.000Z');
		const nowIso = new Date(nowTime).toISOString();
		const cache = createMockCache();

		await cache.put(
			SYNTINEL_CACHE_KEY_URL,
			new Response(JSON.stringify([{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 40 }]), {
				status: 200,
				headers: {
					'Content-Type': 'application/json',
					'x-syntinel-fetched-at': '9999999999999999999',
				},
			}),
		);

		const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error('origin unreachable'));

		const result = await fetchSyntinelStatus({
			cache,
			fetchImpl,
			cacheTtlSeconds: 45,
			now: () => nowTime,
		});

		expect(result.state).toBe('healthy');
		expect(result.cached).toBe(true);
		expect(result.fetchedAt).toBe(nowIso);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('aborts cold-miss fetch after DEFAULT_TIMEOUT_MS (6000ms) and returns Static Snapshot', async () => {
		vi.useFakeTimers();
		try {
			const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
				return new Promise<Response>((_resolve, reject) => {
					const signal = init?.signal;
					signal?.addEventListener('abort', () => {
						const abortErr = new Error('The operation was aborted.');
						abortErr.name = 'AbortError';
						reject(abortErr);
					});
				});
			});

			const promise = fetchSyntinelStatus({ cache: createMockCache(), fetchImpl });
			await vi.advanceTimersByTimeAsync(DEFAULT_TIMEOUT_MS);
			const result = await promise;

			expect(fetchImpl).toHaveBeenCalledTimes(1);
			expect(result.state).toBe('unavailable');
			expect(result.badgeLabel).toBe('Static Snapshot');
			expect(result.stackHealthy).toBeNull();
			expect(result.statusNote).toContain('timed out');
		} finally {
			vi.useRealTimers();
		}
	});

	it('returns advisories state (stack healthy) when only external/IODA incidents are active', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify([
					{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 40 },
					{ id: '2', title: 'Linear', status: 'degraded', latencyMs: 180 },
					{ id: '3', title: 'IODA BGP Advisory (Region)', status: 'down', latencyMs: 500 },
				]),
				{ status: 200 },
			),
		);

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl });
		expect(result.state).toBe('advisories');
		expect(result.badgeLabel).toBe('2 Advisories');
		expect(result.stackHealthy).toBe(true);
		expect(result.activeIncidents).toBe(2);
		expect(result.statusNote).toContain('sYnVerse stack operational');
		expect(result.statusNote).toContain('2 global advisories tracked');
		expect(result.statusNote).toContain('Linear');
	});

	it('uses singular Advisory label when exactly one external advisory is active', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify([
					{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 35 },
					{ id: '2', title: 'Discord', status: 'degraded', latencyMs: 120 },
				]),
				{ status: 200 },
			),
		);

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl });
		expect(result.state).toBe('advisories');
		expect(result.badgeLabel).toBe('1 Advisory');
		expect(result.stackHealthy).toBe(true);
		expect(result.statusNote).toContain('1 global advisory tracked');
	});

	it('treats Cloudflare degraded as advisories (stack healthy) while keeping apps green', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify([
					{ id: '1', title: 'Cloudflare', status: 'degraded', latencyMs: 65 },
					{ id: '2', title: 'GitHub', status: 'operational', latencyMs: 45 },
				]),
				{ status: 200 },
			),
		);

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl });
		expect(result.state).toBe('advisories');
		expect(result.badgeLabel).toBe('1 Advisory');
		expect(result.stackHealthy).toBe(true);
		expect(result.activeIncidents).toBe(1);
		expect(result.statusNote).toContain('sYnVerse stack operational');
		expect(result.statusNote).toContain('Cloudflare');
	});

	it('returns degraded state when Cloudflare is down or a sYnVerse service is degraded/down', async () => {
		const cfDownFetch = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify([
					{ id: '1', title: 'Cloudflare Workers', status: 'down', latencyMs: 190 },
					{ id: '2', title: 'IODA BGP Advisory', status: 'down', latencyMs: 420 },
				]),
				{ status: 200 },
			),
		);

		const cfDownResult = await fetchSyntinelStatus({ cache: null, fetchImpl: cfDownFetch });
		expect(cfDownResult.state).toBe('degraded');
		expect(cfDownResult.badgeLabel).toBe('Degraded');
		expect(cfDownResult.stackHealthy).toBe(false);
		expect(cfDownResult.activeIncidents).toBe(2);
		expect(cfDownResult.statusNote).toContain('Core stack impact: Cloudflare Workers (+1 global)');

		const synxDegradedFetch = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify([
					{ id: 'synx-prod', title: 'sYnX API', service: 'synx', status: 'degraded', latencyMs: 180 },
				]),
				{ status: 200 },
			),
		);

		const synxResult = await fetchSyntinelStatus({ cache: null, fetchImpl: synxDegradedFetch });
		expect(synxResult.state).toBe('degraded');
		expect(synxResult.badgeLabel).toBe('Degraded');
		expect(synxResult.stackHealthy).toBe(false);
		expect(synxResult.statusNote).toContain('Core stack impact: sYnX API');
	});

	it('falls back gracefully on non-OK HTTP status and does not poison cache', async () => {
		const cache = createMockCache();
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('Bad Gateway', { status: 502 }));

		const result = await fetchSyntinelStatus({ cache, fetchImpl });
		expect(result.state).toBe('unavailable');
		expect(result.badgeLabel).toBe('Static Snapshot');
		expect(result.stackHealthy).toBeNull();
		expect(result.statusNote).toContain('HTTP 502');
		expect(cache.store.size).toBe(0);
	});

	it('falls back gracefully on invalid/non-array JSON payloads', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 200 }));

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl });
		expect(result.state).toBe('unavailable');
		expect(result.stackHealthy).toBeNull();
		expect(result.statusNote).toContain('unexpected payload');
	});

	it('falls back gracefully on request timeout (AbortError)', async () => {
		const abortErr = new Error('The operation was aborted.');
		abortErr.name = 'AbortError';
		const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(abortErr);

		const result = await fetchSyntinelStatus({ cache: createMockCache(), fetchImpl, timeoutMs: 200 });
		expect(result.state).toBe('unavailable');
		expect(result.badgeLabel).toBe('Static Snapshot');
		expect(result.stackHealthy).toBeNull();
		expect(result.statusNote).toContain('timed out');
	});

	it('falls back gracefully when sYntinel is unreachable', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl });
		expect(result.state).toBe('unavailable');
		expect(result.stackHealthy).toBeNull();
		expect(result.statusNote).toContain('unreachable');
	});

	it('hydrates SyntinelPulse via IntersectionObserver and /api/syntinel/status and scopes CSS', () => {
		const bento = fs.readFileSync(path.resolve('src/components/home/BentoGrid.astro'), 'utf-8');
		const route = fs.readFileSync(path.resolve('src/pages/api/syntinel/status.ts'), 'utf-8');
		const pulseCss = fs.readFileSync(path.resolve('src/styles/syntinel-pulse.css'), 'utf-8');
		const edgeCss = fs.readFileSync(path.resolve('src/styles/edge-telemetry.css'), 'utf-8');

		expect(bento).not.toContain('<SyntinelPulseIsland server:defer');
		expect(bento).toContain('data-pulse-island');
		expect(bento).toContain("rootMargin: '150px 0px'");
		expect(bento).toContain("'/api/syntinel/status'");
		expect(bento).toContain('https://syntinel.christran.io');
		expect(bento).not.toContain('syntinel.christran.io/api/outages');
		expect(bento).not.toContain('\r\n');
		expect(route).toContain('export const prerender = false;');
		expect(route).toContain('fetchSyntinelStatus');
		expect(route).not.toContain('\r\n');
		expect(pulseCss).toContain('.pulse-island-content .tile-eyebrow-row');
		expect(pulseCss).toContain('.pulse-island-content .tile-footer-row');
		expect(pulseCss).toContain('.pulse-island-content .tile-link');
		expect(edgeCss).toContain('.edge-telemetry-content .tile-eyebrow-row');
		expect(edgeCss).toContain('.edge-telemetry-content .tile-footer-row');
		expect(edgeCss).toContain('.edge-telemetry-content .tile-link');
	});
});

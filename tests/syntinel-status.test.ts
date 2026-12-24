import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fetchSyntinelStatus, type CacheLike } from '../src/lib/syntinel-status';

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
	it('returns healthy snapshot and populates edge cache on miss', async () => {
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

		const first = await fetchSyntinelStatus({ cache, fetchImpl, cacheTtlSeconds: 45 });
		expect(first.state).toBe('healthy');
		expect(first.badgeLabel).toBe('Live Feed');
		expect(first.cached).toBe(false);
		expect(first.totalServices).toBe(2);
		expect(first.operationalCount).toBe(2);
		expect(first.activeIncidents).toBe(0);
		expect(first.avgLatencyMs).toBe(50);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(cache.store.size).toBe(1);

		const cachedEntry = [...cache.store.values()][0];
		expect(cachedEntry.headers.get('Cache-Control')).toBe('public, max-age=45');

		// Second call hits edge cache without calling fetch again
		const second = await fetchSyntinelStatus({ cache, fetchImpl, cacheTtlSeconds: 45 });
		expect(second.state).toBe('healthy');
		expect(second.cached).toBe(true);
		expect(second.statusNote).toContain('edge cached');
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('returns degraded snapshot when incidents are active', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify([
					{ id: '1', title: 'Cloudflare', status: 'up', latencyMs: 40 },
					{ id: '2', title: 'Linear', status: 'degraded', latencyMs: 180 },
					{ id: '3', title: 'Discord', status: 'down', latencyMs: 500 },
				]),
				{ status: 200 },
			),
		);

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl });
		expect(result.state).toBe('degraded');
		expect(result.badgeLabel).toBe('Degraded');
		expect(result.activeIncidents).toBe(2);
		expect(result.statusNote).toContain('2 active global advisories');
		expect(result.statusNote).toContain('Linear');
	});

	it('falls back gracefully on non-OK HTTP status and does not poison cache', async () => {
		const cache = createMockCache();
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('Bad Gateway', { status: 502 }));

		const result = await fetchSyntinelStatus({ cache, fetchImpl });
		expect(result.state).toBe('unavailable');
		expect(result.badgeLabel).toBe('Static Snapshot');
		expect(result.statusNote).toContain('HTTP 502');
		expect(cache.store.size).toBe(0);
	});

	it('falls back gracefully on invalid/non-array JSON payloads', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 200 }));

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl });
		expect(result.state).toBe('unavailable');
		expect(result.statusNote).toContain('unexpected payload');
	});

	it('falls back gracefully on request timeout (AbortError)', async () => {
		const abortErr = new Error('The operation was aborted.');
		abortErr.name = 'AbortError';
		const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(abortErr);

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl, timeoutMs: 200 });
		expect(result.state).toBe('unavailable');
		expect(result.statusNote).toContain('timed out');
	});

	it('falls back gracefully when sYntinel is unreachable', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

		const result = await fetchSyntinelStatus({ cache: null, fetchImpl });
		expect(result.state).toBe('unavailable');
		expect(result.statusNote).toContain('unreachable');
	});

	it('uses SyntinelPulseIsland server:defer in BentoGrid without client-side CORS fetch', () => {
		const bento = fs.readFileSync(path.resolve('src/components/home/BentoGrid.astro'), 'utf-8');
		const island = fs.readFileSync(path.resolve('src/components/home/SyntinelPulseIsland.astro'), 'utf-8');

		expect(bento).toContain('<SyntinelPulseIsland server:defer');
		expect(bento).toContain('slot="fallback"');
		expect(bento).toContain('https://syntinel.christran.io');
		expect(bento).not.toContain('syntinel.christran.io/api/outages');
		expect(bento).not.toContain('\r\n');
		expect(island).toContain('fetchSyntinelStatus');
		expect(island).not.toContain('\r\n');
	});
});

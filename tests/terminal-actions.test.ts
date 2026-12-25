import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
	ALLOWLISTED_DNS_HOSTS,
	ALLOWLISTED_PING_TARGETS,
	createRateLimiter,
	formatDnsOutputText,
	formatPingOutputText,
	formatWhoamiNetText,
	hashClientKey,
	inspectVisitorNetwork,
	lookupAllowlistedDns,
	probeSyntinelTarget,
	terminalDnsInputSchema,
	terminalPingInputSchema,
	terminalWhoamiNetInputSchema,
} from '../src/lib/terminal-net';

function makeHeaders(map: Record<string, string>) {
	return {
		get(name: string) {
			return map[name.toLowerCase()] ?? null;
		},
	};
}

describe('terminal-net Astro Actions helpers (#94)', () => {
	describe('strict allowlist Zod validation', () => {
		it('accepts allowlisted ping targets and rejects arbitrary SSRF targets', () => {
			for (const target of ALLOWLISTED_PING_TARGETS) {
				expect(terminalPingInputSchema.safeParse({ target }).success).toBe(true);
			}
			expect(terminalPingInputSchema.safeParse({ target: '169.254.169.254' }).success).toBe(false);
			expect(terminalPingInputSchema.safeParse({ target: 'localhost' }).success).toBe(false);
			expect(terminalPingInputSchema.safeParse({ target: 'https://evil.example' }).success).toBe(false);
			expect(terminalPingInputSchema.safeParse({ target: 'syntinel', extra: 'nope' }).success).toBe(false);
		});

		it('accepts allowlisted DNS hosts and rejects arbitrary domains or extra keys', () => {
			for (const host of ALLOWLISTED_DNS_HOSTS) {
				expect(terminalDnsInputSchema.safeParse({ host }).success).toBe(true);
			}
			expect(terminalDnsInputSchema.safeParse({ host: 'internal.local' }).success).toBe(false);
			expect(terminalDnsInputSchema.safeParse({ host: 'example.com' }).success).toBe(false);
			expect(terminalDnsInputSchema.safeParse({ host: 'christran.io', type: 'TXT' }).success).toBe(false);
		});

		it('validates whoami --net input strictly', () => {
			expect(terminalWhoamiNetInputSchema.safeParse({}).success).toBe(true);
			expect(terminalWhoamiNetInputSchema.safeParse({ mode: 'net' }).success).toBe(true);
			expect(terminalWhoamiNetInputSchema.safeParse({ mode: 'asn' }).success).toBe(true);
			expect(terminalWhoamiNetInputSchema.safeParse({ mode: 'dump' }).success).toBe(false);
			expect(terminalWhoamiNetInputSchema.safeParse({ mode: 'net', ip: '1.1.1.1' }).success).toBe(false);
		});
	});

	describe('rate limiting (no KV)', () => {
		it('allows requests up to the limit, blocks bursts, and recovers after window', () => {
			const limiter = createRateLimiter({ limit: 2, windowMs: 10_000 });
			expect(limiter.check('client-a', 0)).toEqual({ allowed: true, remaining: 1, retryAfterSeconds: 0 });
			expect(limiter.check('client-a', 1000)).toEqual({ allowed: true, remaining: 0, retryAfterSeconds: 0 });

			const blocked = limiter.check('client-a', 2000);
			expect(blocked.allowed).toBe(false);
			expect(blocked.retryAfterSeconds).toBe(8);

			// Separate client is unaffected
			expect(limiter.check('client-b', 2000).allowed).toBe(true);

			// Window expires
			expect(limiter.check('client-a', 10_001).allowed).toBe(true);
		});

		it('hashes client keys without preserving raw IP text', async () => {
			const raw = '203.0.113.99';
			const key1 = await hashClientKey(raw);
			const key2 = await hashClientKey(raw);
			expect(key1).toBe(key2);
			expect(key1).not.toContain(raw);
			expect(key1).toHaveLength(24);
		});
	});

	describe('probeSyntinelTarget', () => {
		it('parses healthy responses and formats terminal lines', async () => {
			const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
				new Response(
					JSON.stringify([
						{ status: 'up', title: 'Cloudflare' },
						{ status: 'operational', title: 'GitHub' },
					]),
					{ status: 200 },
				),
			);

			const result = await probeSyntinelTarget('syntinel', { fetchImpl });
			expect(result.ok).toBe(true);
			expect(result.totalServices).toBe(2);
			expect(result.operationalCount).toBe(2);
			expect(result.activeIncidents).toBe(0);

			const text = formatPingOutputText(result).join('\n');
			expect(text).toContain('HTTP 200 OK');
			expect(text).toContain('2 operational');
		});

		it('formats timeout and HTTP errors cleanly', async () => {
			const abortError = new Error('aborted');
			abortError.name = 'AbortError';
			const timeoutFetch = vi.fn<typeof fetch>().mockRejectedValue(abortError);
			const timeoutRes = await probeSyntinelTarget('syntinel', { fetchImpl: timeoutFetch, timeoutMs: 2500 });
			expect(timeoutRes.ok).toBe(false);
			expect(timeoutRes.errorKind).toBe('timeout');
			expect(formatPingOutputText(timeoutRes).join('\n')).toContain('[TIMEOUT]');

			const errFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('oops', { status: 503 }));
			const errRes = await probeSyntinelTarget('syntinel', { fetchImpl: errFetch });
			expect(errRes.ok).toBe(false);
			expect(errRes.errorKind).toBe('http');
			expect(formatPingOutputText(errRes).join('\n')).toContain('HTTP 503');
		});
	});

	describe('inspectVisitorNetwork', () => {
		it('returns sanitized request.cf info without leaking raw IP', () => {
			const rawIp = '2001:db8::42';
			const info = inspectVisitorNetwork(
				{
					colo: 'sjc',
					country: 'us',
					asn: 13335,
					asOrganization: 'Cloudflare',
					httpProtocol: 'HTTP/3',
					tlsVersion: 'TLSv1.3',
				},
				makeHeaders({ 'cf-connecting-ip': rawIp }),
			);

			expect(info.available).toBe(true);
			expect(info.ipVersion).toBe('IPv6');
			expect(JSON.stringify(info)).not.toContain(rawIp);
			expect(formatWhoamiNetText(info).join('\n')).toContain('SJC (US)');
		});

		it('handles missing request.cf gracefully', () => {
			const info = inspectVisitorNetwork(undefined, makeHeaders({}));
			expect(info.available).toBe(false);
			expect(formatWhoamiNetText(info).join('\n')).toContain('unavailable');
		});
	});

	describe('lookupAllowlistedDns', () => {
		it('returns parsed DNS records and formats dig-style output', async () => {
			const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
				new Response(
					JSON.stringify({
						Answer: [{ name: 'christran.io.', type: 1, TTL: 300, data: '192.0.2.1' }],
					}),
					{ status: 200 },
				),
			);

			const res = await lookupAllowlistedDns('christran.io', { fetchImpl });
			expect(res.ok).toBe(true);
			expect(res.records).toEqual([{ name: 'christran.io', type: 'A', ttl: 300, data: '192.0.2.1' }]);
			expect(formatDnsOutputText(res).join('\n')).toContain('IN\tA\t192.0.2.1');
		});

		it('handles resolver failure cleanly', async () => {
			const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network down'));
			const res = await lookupAllowlistedDns('syntinel.christran.io', { fetchImpl });
			expect(res.ok).toBe(false);
			expect(formatDnsOutputText(res).join('\n')).toContain('[ERROR]');
		});
	});

	describe('Terminal.astro integration', () => {
		it('wires network commands to Astro Actions and provides no-JS fallback links', () => {
			const terminal = fs.readFileSync(path.resolve('src/components/Terminal.astro'), 'utf-8');
			expect(terminal).toContain("import { actions } from 'astro:actions'");
			expect(terminal).toContain('actions.terminalPing');
			expect(terminal).toContain('actions.terminalWhoamiNet');
			expect(terminal).toContain('actions.terminalDns');
			expect(terminal).not.toContain("fetch('https://syntinel.christran.io/api/outages'");
			expect(terminal).toContain('<noscript>');
			expect(terminal).toContain('href="/portfolio"');
			expect(terminal).toContain('href="/resume"');
			expect(terminal).toContain('https://syntinel.christran.io');
			expect(terminal).not.toContain('\r\n');
		});
	});
});

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { classifyIpVersion, extractEdgeTelemetry } from '../src/lib/edge-telemetry';

function makeHeaders(map: Record<string, string>) {
	return {
		get(name: string) {
			return map[name.toLowerCase()] ?? null;
		},
	};
}

describe('edge-telemetry (#92)', () => {
	describe('classifyIpVersion', () => {
		it('classifies IPv4 and IPv6 addresses without exposing raw values', () => {
			expect(classifyIpVersion('203.0.113.42')).toBe('IPv4');
			expect(classifyIpVersion('2001:db8::1')).toBe('IPv6');
			expect(classifyIpVersion('::ffff:192.0.2.1')).toBe('IPv6');
			expect(classifyIpVersion('999.0.0.1')).toBeNull();
			expect(classifyIpVersion('not-an-ip')).toBeNull();
			expect(classifyIpVersion('')).toBeNull();
			expect(classifyIpVersion(null)).toBeNull();
		});
	});

	describe('extractEdgeTelemetry', () => {
		it('extracts full request.cf metadata and IPv6 family without leaking raw IP', () => {
			const rawIp = '2001:db8:85a3::8a2e:370:7334';
			const result = extractEdgeTelemetry(
				{
					colo: 'sjc',
					country: 'us',
					asn: 13335,
					asOrganization: 'Cloudflare, Inc.',
					httpProtocol: 'HTTP/3',
					tlsVersion: 'TLSv1.3',
				},
				makeHeaders({ 'cf-connecting-ip': rawIp }),
			);

			expect(result).toMatchObject({
				available: true,
				isPartial: false,
				colo: 'SJC',
				country: 'US',
				asn: 'AS13335',
				isp: 'Cloudflare, Inc.',
				httpProtocol: 'HTTP/3',
				tlsVersion: 'TLSv1.3',
				ipVersion: 'IPv6',
				modeLabel: 'Live Edge',
			});
			expect(JSON.stringify(result)).not.toContain(rawIp);
		});

		it('handles partial request.cf metadata cleanly', () => {
			const result = extractEdgeTelemetry(
				{
					colo: 'LAX',
					httpProtocol: 'HTTP/2',
				},
				makeHeaders({ 'cf-connecting-ip': '198.51.100.12' }),
			);

			expect(result.available).toBe(true);
			expect(result.isPartial).toBe(true);
			expect(result.modeLabel).toBe('Partial Edge');
			expect(result.colo).toBe('LAX');
			expect(result.asn).toBeNull();
			expect(result.isp).toBeNull();
			expect(result.httpProtocol).toBe('HTTP/2');
			expect(result.tlsVersion).toBeNull();
			expect(result.ipVersion).toBe('IPv4');
			expect(JSON.stringify(result)).not.toContain('198.51.100.12');
		});

		it('falls back gracefully when request.cf is missing or empty (local dev)', () => {
			for (const input of [undefined, null, {}]) {
				const result = extractEdgeTelemetry(input, makeHeaders({}));
				expect(result).toMatchObject({
					available: false,
					isPartial: false,
					colo: null,
					country: null,
					asn: null,
					isp: null,
					httpProtocol: null,
					tlsVersion: null,
					ipVersion: null,
					modeLabel: 'Local / Preview',
				});
			}
		});

		it('ignores malformed field types and invalid ASN numbers', () => {
			const result = extractEdgeTelemetry(
				{
					colo: '   ',
					asn: -42,
					asOrganization: 12345,
					httpProtocol: '',
					tlsVersion: null,
				},
				makeHeaders({ 'cf-connecting-ip': 'invalid' }),
			);

			expect(result.available).toBe(false);
			expect(result.modeLabel).toBe('Local / Preview');
		});
	});

	describe('BentoGrid deferred telemetry wiring', () => {
		it('hydrates EdgeTelemetry fallback via IntersectionObserver and /api/edge/telemetry', () => {
			const bento = fs.readFileSync(path.resolve('src/components/home/BentoGrid.astro'), 'utf-8');
			const route = fs.readFileSync(path.resolve('src/pages/api/edge/telemetry.ts'), 'utf-8');

			expect(bento).not.toContain('<EdgeTelemetryIsland server:defer');
			expect(bento).toContain('data-edge-island');
			expect(bento).toContain("rootMargin: '150px 0px'");
			expect(bento).toContain("'/api/edge/telemetry'");
			expect(bento).not.toContain('\r\n');
			expect(route).toContain('export const prerender = false;');
			expect(route).toContain('extractEdgeTelemetry');
			expect(route).toContain("'Cache-Control': 'no-store'");
			expect(route).not.toMatch(/fetch\s*\(\s*['"]https?:\/\//);
			expect(route).not.toContain('\r\n');
		});
	});
});

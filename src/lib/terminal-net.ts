import { z } from 'astro/zod';
import { parseSyntinelOutages } from './home-helpers';

export const ALLOWLISTED_PING_TARGETS = ['syntinel'] as const;
export type PingTarget = (typeof ALLOWLISTED_PING_TARGETS)[number];

export const ALLOWLISTED_DNS_HOSTS = [
	'christran.io',
	'syntinel.christran.io',
	'synx.christran.io',
	'synid.christran.io',
] as const;
export type AllowlistedDnsHost = (typeof ALLOWLISTED_DNS_HOSTS)[number];

export const PING_TARGET_URLS: Record<PingTarget, string> = {
	syntinel: 'https://syntinel.christran.io/api/outages',
};

export const terminalPingInputSchema = z
	.object({
		target: z.enum(ALLOWLISTED_PING_TARGETS),
	})
	.strict();

export const terminalWhoamiNetInputSchema = z
	.object({
		mode: z.enum(['net', 'asn']).default('net'),
	})
	.strict();

export const terminalDnsInputSchema = z
	.object({
		host: z.enum(ALLOWLISTED_DNS_HOSTS),
	})
	.strict();

export interface CfMetadataLike {
	colo?: unknown;
	country?: unknown;
	asn?: unknown;
	asOrganization?: unknown;
	httpProtocol?: unknown;
	tlsVersion?: unknown;
}

export interface RateLimitResult {
	allowed: boolean;
	remaining: number;
	retryAfterSeconds: number;
}

export interface RateLimiter {
	check(key: string, nowMs?: number): RateLimitResult;
	reset(): void;
}

/**
 * Lightweight in-memory sliding-window rate limiter (no Workers KV required).
 * Protects isolate endpoints against bursts while keeping Free-tier write usage at 0.
 * Pair with a Cloudflare WAF Rate Limiting rule at the edge for global enforcement.
 */
export function createRateLimiter(options: { limit: number; windowMs: number; maxKeys?: number }): RateLimiter {
	const { limit, windowMs, maxKeys = 512 } = options;
	const buckets = new Map<string, number[]>();

	return {
		check(key: string, nowMs = Date.now()): RateLimitResult {
			const cutoff = nowMs - windowMs;
			const existing = buckets.get(key) ?? [];
			const recent = existing.filter((ts) => ts > cutoff);

			if (recent.length >= limit) {
				const oldest = recent[0];
				const retryAfterMs = Math.max(1000, oldest + windowMs - nowMs);
				buckets.set(key, recent);
				return {
					allowed: false,
					remaining: 0,
					retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
				};
			}

			recent.push(nowMs);
			if (!buckets.has(key) && buckets.size >= maxKeys) {
				const oldestKey = buckets.keys().next().value;
				if (oldestKey !== undefined) {
					buckets.delete(oldestKey);
				}
			}
			buckets.set(key, recent);

			return {
				allowed: true,
				remaining: Math.max(0, limit - recent.length),
				retryAfterSeconds: 0,
			};
		},
		reset() {
			buckets.clear();
		},
	};
}

/**
 * Hashes a client identifier (e.g. IP header) via SHA-256 so raw IPs are never held in memory.
 */
export async function hashClientKey(rawValue: string | null | undefined): Promise<string> {
	const normalized = (rawValue ?? 'anonymous').trim().toLowerCase() || 'anonymous';
	const bytes = new TextEncoder().encode(`christran.io:terminal:${normalized}`);
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest).slice(0, 12))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

export interface PingProbeOutput {
	ok: boolean;
	target: PingTarget;
	host: string;
	rttMs: number | null;
	httpStatus: number | null;
	totalServices: number | null;
	operationalCount: number | null;
	degradedCount: number | null;
	downCount: number | null;
	activeIncidents: number | null;
	errorKind?: 'timeout' | 'http' | 'payload' | 'network';
	message: string;
}

interface FailedPingInput {
	target: PingTarget;
	host: string;
	errorKind: NonNullable<PingProbeOutput['errorKind']>;
	message: string;
	rttMs?: number | null;
	httpStatus?: number | null;
}

function buildFailedPingOutput(input: FailedPingInput): PingProbeOutput {
	return {
		ok: false,
		target: input.target,
		host: input.host,
		rttMs: input.rttMs ?? null,
		httpStatus: input.httpStatus ?? null,
		totalServices: null,
		operationalCount: null,
		degradedCount: null,
		downCount: null,
		activeIncidents: null,
		errorKind: input.errorKind,
		message: input.message,
	};
}

async function parseSyntinelProbeResponse(
	res: Response,
	target: PingTarget,
	host: string,
	rttMs: number,
): Promise<PingProbeOutput> {
	if (!res.ok) {
		return buildFailedPingOutput({
			target,
			host,
			rttMs,
			httpStatus: res.status,
			errorKind: 'http',
			message: `Upstream returned HTTP ${res.status}`,
		});
	}

	const summary = parseSyntinelOutages(await res.json());
	if (!summary) {
		return buildFailedPingOutput({
			target,
			host,
			rttMs,
			httpStatus: res.status,
			errorKind: 'payload',
			message: 'Upstream returned an unexpected payload format',
		});
	}

	return {
		ok: true,
		target,
		host,
		rttMs,
		httpStatus: res.status,
		totalServices: summary.totalServices,
		operationalCount: summary.operationalCount,
		degradedCount: summary.degradedCount,
		downCount: summary.downCount,
		activeIncidents: summary.activeIncidents,
		message:
			summary.activeIncidents > 0
				? `${summary.activeIncidents} active incident(s) detected`
				: 'All tracked providers operational',
	};
}

export async function probeSyntinelTarget(
	target: PingTarget,
	options: { fetchImpl?: typeof fetch; timeoutMs?: number; now?: () => number } = {},
): Promise<PingProbeOutput> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = options.timeoutMs ?? 4000;
	const now = options.now ?? (() => Date.now());
	const host = 'syntinel.christran.io';

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	const started = now();

	try {
		const res = await fetchImpl(PING_TARGET_URLS[target], {
			method: 'GET',
			headers: { Accept: 'application/json' },
			signal: controller.signal,
		});
		const rttMs = Math.max(1, Math.round(now() - started));
		return await parseSyntinelProbeResponse(res, target, host, rttMs);
	} catch (error) {
		const isTimeout = error instanceof Error && error.name === 'AbortError';
		return buildFailedPingOutput({
			target,
			host,
			errorKind: isTimeout ? 'timeout' : 'network',
			message: isTimeout ? `Request timed out after ${timeoutMs} ms` : 'Upstream unreachable from edge worker',
		});
	} finally {
		clearTimeout(timer);
	}
}

export interface VisitorNetInfo {
	available: boolean;
	colo: string | null;
	country: string | null;
	asn: string | null;
	isp: string | null;
	httpProtocol: string | null;
	tlsVersion: string | null;
	ipVersion: 'IPv4' | 'IPv6' | null;
	note: string;
}

function classifyIp(rawIp: string | null | undefined): 'IPv4' | 'IPv6' | null {
	if (!rawIp || typeof rawIp !== 'string') return null;
	const trimmed = rawIp.trim();
	if (!trimmed) return null;
	if (trimmed.includes(':') && /^[0-9a-fA-F:.]+$/.test(trimmed)) return 'IPv6';
	const octets = trimmed.split('.');
	if (octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255)) return 'IPv4';
	return null;
}

function cleanText(value: unknown, maxLen = 64): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, maxLen) : null;
}

function formatAsn(rawAsn: unknown): string | null {
	return typeof rawAsn === 'number' && Number.isInteger(rawAsn) && rawAsn > 0
		? `AS${rawAsn}`
		: null;
}

function hasAnyNetworkSignal(info: Omit<VisitorNetInfo, 'available' | 'note'>): boolean {
	return Object.values(info).some((val) => val !== null);
}

function readUpperText(value: unknown, maxLen: number): string | null {
	return cleanText(value, maxLen)?.toUpperCase() ?? null;
}

function extractNetworkFields(
	cf: CfMetadataLike | null,
	headers?: { get(name: string): string | null } | null,
): Omit<VisitorNetInfo, 'available' | 'note'> {
	return {
		colo: readUpperText(cf?.colo, 12),
		country: readUpperText(cf?.country, 8),
		asn: formatAsn(cf?.asn),
		isp: cleanText(cf?.asOrganization, 80),
		httpProtocol: cleanText(cf?.httpProtocol, 24),
		tlsVersion: cleanText(cf?.tlsVersion, 24),
		ipVersion: classifyIp(headers?.get('cf-connecting-ip')),
	};
}

export function inspectVisitorNetwork(
	cf: CfMetadataLike | null | undefined,
	headers?: { get(name: string): string | null } | null,
): VisitorNetInfo {
	const rawCf = cf && typeof cf === 'object' ? cf : null;
	const fields = extractNetworkFields(rawCf, headers);
	const available = hasAnyNetworkSignal(fields);

	return {
		available,
		...fields,
		note: available
			? 'Inspecting request.cf edge metadata in memory (no raw IP logged or stored).'
			: 'Cloudflare request.cf metadata unavailable in local/preview runtime.',
	};
}

export interface DnsAnswerRecord {
	name: string;
	type: string;
	ttl: number;
	data: string;
}

export interface DnsLookupOutput {
	ok: boolean;
	host: AllowlistedDnsHost;
	records: DnsAnswerRecord[];
	errorKind?: 'timeout' | 'http' | 'network' | 'payload';
	message: string;
}

const DNS_TYPE_NAMES: Record<number, string> = {
	1: 'A',
	5: 'CNAME',
	28: 'AAAA',
};

interface RawDnsAnswer {
	name?: unknown;
	type?: unknown;
	TTL?: unknown;
	data?: unknown;
}

function isValidDnsAnswer(item: RawDnsAnswer | null | undefined): boolean {
	return Boolean(
		item &&
		typeof item.name === 'string' &&
		typeof item.data === 'string' &&
		typeof item.type === 'number',
	);
}

function normalizeDnsTtl(rawTtl: unknown): number {
	return typeof rawTtl === 'number' && Number.isFinite(rawTtl)
		? Math.max(0, Math.round(rawTtl))
		: 0;
}

function extractDnsRecords(payload: { Answer?: RawDnsAnswer[] }): DnsAnswerRecord[] {
	if (!Array.isArray(payload.Answer)) return [];
	return payload.Answer.filter(isValidDnsAnswer)
		.slice(0, 6)
		.map((item) => ({
			name: String(item.name).replace(/\.$/, ''),
			type: DNS_TYPE_NAMES[Number(item.type)] ?? `TYPE${Number(item.type)}`,
			ttl: normalizeDnsTtl(item.TTL),
			data: String(item.data),
		}));
}

async function parseDnsResponse(res: Response, host: AllowlistedDnsHost): Promise<DnsLookupOutput> {
	if (!res.ok) {
		return {
			ok: false,
			host,
			records: [],
			errorKind: 'http',
			message: `DNS resolver returned HTTP ${res.status}`,
		};
	}

	const payload = (await res.json()) as { Answer?: RawDnsAnswer[] };
	if (!payload || typeof payload !== 'object') {
		return {
			ok: false,
			host,
			records: [],
			errorKind: 'payload',
			message: 'Unexpected DNS resolver payload',
		};
	}

	const records = extractDnsRecords(payload);
	return {
		ok: true,
		host,
		records,
		message:
			records.length > 0
				? `Resolved ${records.length} record(s) via Cloudflare DoH`
				: 'No A/CNAME records returned',
	};
}

export async function lookupAllowlistedDns(
	host: AllowlistedDnsHost,
	options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<DnsLookupOutput> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = options.timeoutMs ?? 3500;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);

	try {
		const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`;
		const res = await fetchImpl(url, {
			method: 'GET',
			headers: { Accept: 'application/dns-json' },
			signal: controller.signal,
		});
		return await parseDnsResponse(res, host);
	} catch (error) {
		const isTimeout = error instanceof Error && error.name === 'AbortError';
		return {
			ok: false,
			host,
			records: [],
			errorKind: isTimeout ? 'timeout' : 'network',
			message: isTimeout ? `DNS query timed out after ${timeoutMs} ms` : 'DNS resolver unreachable',
		};
	} finally {
		clearTimeout(timer);
	}
}

export function formatPingOutputText(result: PingProbeOutput): string[] {
	if (!result.ok) {
		const tag = result.errorKind === 'timeout' ? 'TIMEOUT' : 'ERROR';
		return [
			`PING ${result.host} — [${tag}] ${result.message}`,
			'Dashboard: https://syntinel.christran.io',
		];
	}
	return [
		`PING ${result.host} (via Worker Action) — HTTP ${result.httpStatus ?? 200} OK in ${result.rttMs ?? '?'} ms`,
		`  Monitored services: ${result.totalServices ?? 0} (${result.operationalCount ?? 0} operational, ${result.degradedCount ?? 0} degraded, ${result.downCount ?? 0} down)`,
		`  Active incidents: ${result.activeIncidents ?? 0}`,
		`  Status: ${result.message}`,
	];
}

export function formatWhoamiNetText(info: VisitorNetInfo): string[] {
	if (!info.available) {
		return [
			'whoami --net (edge metadata unavailable)',
			`  ${info.note}`,
		];
	}
	return [
		'whoami --net (Cloudflare request.cf)',
		`  PoP:      ${info.colo ?? '—'}${info.country ? ` (${info.country})` : ''}`,
		`  Network:  ${info.asn ?? '—'}${info.isp ? ` · ${info.isp}` : ''}`,
		`  Protocol: ${info.httpProtocol ?? '—'} · ${info.tlsVersion ?? 'TLS unknown'}`,
		`  IP:       ${info.ipVersion ?? '—'} (classified in memory only)`,
	];
}

export function formatDnsOutputText(result: DnsLookupOutput): string[] {
	if (!result.ok) {
		const tag = result.errorKind === 'timeout' ? 'TIMEOUT' : 'ERROR';
		return [`dig ${result.host} — [${tag}] ${result.message}`];
	}
	const lines = [`; <<>> DoH query: ${result.host} IN A <<>>`, `;; ${result.message}`];
	for (const rec of result.records) {
		lines.push(`${rec.name}\t${rec.ttl}\tIN\t${rec.type}\t${rec.data}`);
	}
	return lines;
}

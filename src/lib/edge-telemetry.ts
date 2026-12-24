export interface CfRequestLike {
	colo?: unknown;
	country?: unknown;
	asn?: unknown;
	asOrganization?: unknown;
	httpProtocol?: unknown;
	tlsVersion?: unknown;
}

export interface HeadersLike {
	get(name: string): string | null;
}

export type IpVersion = 'IPv4' | 'IPv6' | null;

export interface EdgeTelemetry {
	available: boolean;
	isPartial: boolean;
	colo: string | null;
	country: string | null;
	asn: string | null;
	isp: string | null;
	httpProtocol: string | null;
	tlsVersion: string | null;
	ipVersion: IpVersion;
	modeLabel: 'Live Edge' | 'Partial Edge' | 'Local / Preview';
	note: string;
}

function cleanString(value: unknown, maxLength = 64): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	return trimmed.slice(0, maxLength);
}

function cleanAsn(value: unknown): string | null {
	if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
		return `AS${value}`;
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		const normalized = trimmed.replace(/^AS/i, '');
		if (/^\d+$/.test(normalized) && Number(normalized) > 0) {
			return `AS${Number(normalized)}`;
		}
	}
	return null;
}

/**
 * Classifies an IP address string strictly into IPv4 or IPv6 in memory.
 * The raw IP value is never returned, logged, or persisted.
 */
export function classifyIpVersion(rawIp: string | null | undefined): IpVersion {
	if (!rawIp || typeof rawIp !== 'string') return null;
	const trimmed = rawIp.trim();
	if (!trimmed) return null;

	// IPv6 contains colons (and only hex digits, colons, optional dotted suffix)
	if (trimmed.includes(':') && /^[0-9a-fA-F:.]+$/.test(trimmed)) {
		return 'IPv6';
	}

	// IPv4 strict 4-octet range check
	const octets = trimmed.split('.');
	if (octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255)) {
		return 'IPv4';
	}

	return null;
}

/**
 * Extracts sanitized, non-PII Cloudflare edge connection telemetry
 * from `request.cf` and `cf-connecting-ip` (classified to IPv4/IPv6 only).
 */
export function extractEdgeTelemetry(
	cf: CfRequestLike | null | undefined,
	headers?: HeadersLike | null,
): EdgeTelemetry {
	const rawCf = cf && typeof cf === 'object' ? cf : null;

	const colo = cleanString(rawCf?.colo, 12)?.toUpperCase() ?? null;
	const country = cleanString(rawCf?.country, 8)?.toUpperCase() ?? null;
	const asn = cleanAsn(rawCf?.asn);
	const isp = cleanString(rawCf?.asOrganization, 80);
	const httpProtocol = cleanString(rawCf?.httpProtocol, 24);
	const tlsVersion = cleanString(rawCf?.tlsVersion, 24);

	const rawIp = headers?.get('cf-connecting-ip') ?? null;
	const ipVersion = classifyIpVersion(rawIp);

	const coreValues = [colo, asn, isp, httpProtocol, tlsVersion, ipVersion];
	const presentCount = coreValues.filter(Boolean).length;

	if (presentCount === 0) {
		return {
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
			note: 'Cloudflare request.cf metadata is unavailable outside the Cloudflare edge runtime.',
		};
	}

	const isPartial = presentCount < coreValues.length;

	return {
		available: true,
		isPartial,
		colo,
		country,
		asn,
		isp,
		httpProtocol,
		tlsVersion,
		ipVersion,
		modeLabel: isPartial ? 'Partial Edge' : 'Live Edge',
		note: 'Read directly from Cloudflare request.cf at the edge — zero external lookups, no IP logged or stored.',
	};
}

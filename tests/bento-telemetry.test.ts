import { describe, it, expect } from 'vitest';
import { getEdgeUiState, getPulseUiState } from '../src/lib/bento-telemetry';
import type { EdgeTelemetry } from '../src/lib/edge-telemetry';
import type { SyntinelStatusSnapshot } from '../src/lib/syntinel-status';

describe('bento-telemetry UI mapping', () => {
	it('maps healthy, advisory, degraded, and unavailable Syntinel snapshots cleanly', () => {
		const base: SyntinelStatusSnapshot = {
			state: 'healthy',
			badgeLabel: 'Live Feed',
			stackHealthy: true,
			cached: true,
			totalServices: 12,
			operationalCount: 12,
			activeIncidents: 0,
			avgLatencyMs: 95,
			statusNote: 'All 12 tracked global providers operational',
			fetchedAt: '2026-12-30T00:00:00.000Z',
		};

		expect(getPulseUiState(base, 4)).toMatchObject({
			state: 'healthy',
			cached: 'true',
			beaconClass: 'pulse-beacon is-live',
			badgeClass: 'telemetry-mode is-live',
			dotClass: 'service-dot is-online',
			totalValue: '12',
			operationalValue: '12',
			incidentsValue: '0',
			incidentsClass: 'metric-value metric-warn is-clear',
			incidentsLabel: 'Incidents',
		});

		expect(
			getPulseUiState({ ...base, state: 'advisories', badgeLabel: '2 Advisories', activeIncidents: 2 }, 4),
		).toMatchObject({
			beaconClass: 'pulse-beacon is-live is-advisories',
			badgeClass: 'telemetry-mode is-advisories',
			dotClass: 'service-dot is-online',
			incidentsClass: 'metric-value metric-warn is-advisory',
			incidentsLabel: 'Advisories',
		});

		expect(
			getPulseUiState({ ...base, state: 'degraded', badgeLabel: 'Degraded', activeIncidents: 1 }, 4),
		).toMatchObject({
			beaconClass: 'pulse-beacon is-live is-degraded',
			badgeClass: 'telemetry-mode is-degraded',
			dotClass: 'service-dot is-degraded',
			incidentsClass: 'metric-value metric-warn',
			incidentsLabel: 'Incidents',
		});

		expect(
			getPulseUiState(
				{
					...base,
					state: 'unavailable',
					badgeLabel: 'Static Snapshot',
					totalServices: null,
					operationalCount: null,
					activeIncidents: null,
				},
				4,
			),
		).toMatchObject({
			beaconClass: 'pulse-beacon is-fallback',
			badgeClass: 'telemetry-mode is-fallback',
			dotClass: 'service-dot is-fallback',
			totalValue: '4',
			operationalValue: 'Edge',
			incidentsValue: '—',
		});
	});

	const liveEdge: EdgeTelemetry = {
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
		note: 'Live note',
	};

	it('maps live edge telemetry cleanly', () => {
		expect(getEdgeUiState(liveEdge)).toMatchObject({
			mode: 'live',
			stateClass: 'is-live',
			popValue: 'SJC · US',
			popSub: 'Nearest edge data center',
			asnValue: 'AS13335',
			asnSub: 'Cloudflare, Inc.',
			asnTitle: 'Cloudflare, Inc.',
			transportValue: 'HTTP/3',
			transportSub: 'TLSv1.3',
			ipValue: 'IPv6',
			ipSub: 'Classified in memory only',
		});
	});

	it('maps partial and unavailable edge telemetry cleanly', () => {
		expect(
			getEdgeUiState({
				...liveEdge,
				isPartial: true,
				country: null,
				asn: null,
				isp: null,
				tlsVersion: null,
				ipVersion: null,
				modeLabel: 'Partial Edge',
			}),
		).toMatchObject({
			mode: 'partial',
			stateClass: 'is-partial',
			popValue: 'SJC',
			asnValue: '—',
			asnSub: 'Network / ISP unavailable',
			asnTitle: null,
			transportSub: 'TLS unavailable',
			ipValue: '—',
			ipSub: 'Dual-stack edge',
		});

		expect(
			getEdgeUiState({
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
				note: 'Unavailable note',
			}),
		).toMatchObject({
			mode: 'unavailable',
			stateClass: 'is-fallback',
			popValue: '—',
			popSub: 'Not exposed locally',
		});
	});
});

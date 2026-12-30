import type { EdgeTelemetry } from './edge-telemetry';
import type { SyntinelStatusSnapshot } from './syntinel-status';

export interface PulseUiState {
	state: SyntinelStatusSnapshot['state'];
	cached: string;
	beaconClass: string;
	badgeClass: string;
	badgeLabel: string;
	dotClass: string;
	totalValue: string;
	operationalValue: string;
	incidentsValue: string;
	incidentsClass: string;
	incidentsLabel: string;
	statusNote: string;
}

export interface EdgeUiState {
	mode: 'live' | 'partial' | 'unavailable';
	stateClass: string;
	badgeLabel: string;
	popValue: string;
	popSub: string;
	asnValue: string;
	asnSub: string;
	asnTitle: string | null;
	transportValue: string;
	transportSub: string;
	ipValue: string;
	ipSub: string;
	note: string;
}

const PULSE_BEACON_CLASSES: Record<SyntinelStatusSnapshot['state'], string> = {
	healthy: 'is-live',
	advisories: 'is-live is-advisories',
	degraded: 'is-live is-degraded',
	unavailable: 'is-fallback',
};

const PULSE_BADGE_CLASSES: Record<SyntinelStatusSnapshot['state'], string> = {
	healthy: 'is-live',
	advisories: 'is-advisories',
	degraded: 'is-degraded',
	unavailable: 'is-fallback',
};

const PULSE_DOT_CLASSES: Record<SyntinelStatusSnapshot['state'], string> = {
	healthy: 'is-online',
	advisories: 'is-online',
	degraded: 'is-degraded',
	unavailable: 'is-fallback',
};

function getIncidentClass(status: SyntinelStatusSnapshot): string {
	if (status.activeIncidents === 0) return 'metric-value metric-warn is-clear';
	if (status.state === 'advisories') return 'metric-value metric-warn is-advisory';
	return 'metric-value metric-warn';
}

function formatEdgePop(colo: string | null, country: string | null): string {
	if (!colo) return '—';
	return country ? `${colo} · ${country}` : colo;
}

function getEdgeMode(telemetry: EdgeTelemetry): EdgeUiState['mode'] {
	if (!telemetry.available) return 'unavailable';
	return telemetry.isPartial ? 'partial' : 'live';
}

const EDGE_STATE_CLASSES: Record<EdgeUiState['mode'], string> = {
	live: 'is-live',
	partial: 'is-partial',
	unavailable: 'is-fallback',
};

export function getPulseUiState(
	status: SyntinelStatusSnapshot,
	flagshipCount: number,
): PulseUiState {
	return {
		state: status.state,
		cached: String(status.cached),
		beaconClass: `pulse-beacon ${PULSE_BEACON_CLASSES[status.state]}`,
		badgeClass: `telemetry-mode ${PULSE_BADGE_CLASSES[status.state]}`,
		badgeLabel: status.badgeLabel,
		dotClass: `service-dot ${PULSE_DOT_CLASSES[status.state]}`,
		totalValue: String(status.totalServices ?? flagshipCount),
		operationalValue: status.operationalCount !== null ? String(status.operationalCount) : 'Edge',
		incidentsValue: status.activeIncidents !== null ? String(status.activeIncidents) : '—',
		incidentsClass: getIncidentClass(status),
		incidentsLabel: status.state === 'advisories' ? 'Advisories' : 'Incidents',
		statusNote: status.statusNote,
	};
}

export function getEdgeUiState(telemetry: EdgeTelemetry): EdgeUiState {
	const mode = getEdgeMode(telemetry);

	return {
		mode,
		stateClass: EDGE_STATE_CLASSES[mode],
		badgeLabel: telemetry.modeLabel,
		popValue: formatEdgePop(telemetry.colo, telemetry.country),
		popSub: telemetry.colo ? 'Nearest edge data center' : 'Not exposed locally',
		asnValue: telemetry.asn ?? '—',
		asnSub: telemetry.isp ?? 'Network / ISP unavailable',
		asnTitle: telemetry.isp ?? null,
		transportValue: telemetry.httpProtocol ?? '—',
		transportSub: telemetry.tlsVersion ?? 'TLS unavailable',
		ipValue: telemetry.ipVersion ?? '—',
		ipSub: telemetry.ipVersion ? 'Classified in memory only' : 'Dual-stack edge',
		note: telemetry.note,
	};
}

function setText(root: Pick<HTMLElement, 'querySelector'>, selector: string, value: string): void {
	const el = root.querySelector(selector);
	if (el) el.textContent = value;
}

export function applySyntinelPulse(root: HTMLElement, status: SyntinelStatusSnapshot): void {
	const fallbackCount = Number.parseInt(root.dataset.flagshipCount ?? '0', 10) || 0;
	const ui = getPulseUiState(status, fallbackCount);

	root.dataset.pulseState = ui.state;
	root.dataset.pulseCached = ui.cached;

	const beacon = root.querySelector<HTMLElement>('[data-pulse-beacon]');
	if (beacon) beacon.className = ui.beaconClass;

	const badge = root.querySelector<HTMLElement>('[data-pulse-badge]');
	if (badge) {
		badge.className = ui.badgeClass;
		badge.textContent = ui.badgeLabel;
	}

	setText(root, '[data-pulse-total]', ui.totalValue);
	setText(root, '[data-pulse-operational]', ui.operationalValue);

	const incidents = root.querySelector<HTMLElement>('[data-pulse-incidents]');
	if (incidents) {
		incidents.className = ui.incidentsClass;
		incidents.textContent = ui.incidentsValue;
	}

	setText(root, '[data-pulse-incidents-label]', ui.incidentsLabel);
	setText(root, '[data-pulse-note]', ui.statusNote);

	root.querySelectorAll<HTMLElement>('[data-pulse-service-dot]').forEach((dot) => {
		dot.className = ui.dotClass;
	});
}

export function applyEdgeTelemetry(root: HTMLElement, telemetry: EdgeTelemetry): void {
	const ui = getEdgeUiState(telemetry);

	root.dataset.edgeMode = ui.mode;

	const beacon = root.querySelector<HTMLElement>('[data-edge-beacon]');
	if (beacon) beacon.className = `edge-beacon ${ui.stateClass}`;

	const badge = root.querySelector<HTMLElement>('[data-edge-badge]');
	if (badge) {
		badge.className = `edge-mode-badge ${ui.stateClass}`;
		badge.textContent = ui.badgeLabel;
	}

	setText(root, '[data-edge-pop-value]', ui.popValue);
	setText(root, '[data-edge-pop-sub]', ui.popSub);
	setText(root, '[data-edge-asn-value]', ui.asnValue);

	const asnSub = root.querySelector<HTMLElement>('[data-edge-asn-sub]');
	if (asnSub) {
		asnSub.textContent = ui.asnSub;
		if (ui.asnTitle) {
			asnSub.setAttribute('title', ui.asnTitle);
		} else {
			asnSub.removeAttribute('title');
		}
	}

	setText(root, '[data-edge-transport-value]', ui.transportValue);
	setText(root, '[data-edge-transport-sub]', ui.transportSub);
	setText(root, '[data-edge-ip-value]', ui.ipValue);
	setText(root, '[data-edge-ip-sub]', ui.ipSub);
	setText(root, '[data-edge-note]', ui.note);
}

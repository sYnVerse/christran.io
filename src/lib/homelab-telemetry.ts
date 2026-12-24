import { z } from 'astro/zod';
import type { D1DatabaseLike } from './cf-env';

export const HOMELAB_SNAPSHOT_ID = 'latest';
export const HOMELAB_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const HOMELAB_STALE_THRESHOLD_MS = 15 * 60 * 1000; // 15 minutes

export const homelabNodeSchema = z
	.object({
		id: z.enum(['host-01', 'server']),
		online: z.boolean(),
		uptimeSeconds: z.number().finite().nonnegative(),
		cpuPercent: z.number().finite().min(0).max(100),
		ramUsedGiB: z.number().finite().nonnegative(),
		ramTotalGiB: z.number().finite().positive(),
	})
	.strict();

export const homelabHeartbeatSchema = z
	.object({
		updatedAt: z.union([
			z.string().refine((val) => !Number.isNaN(Date.parse(val)), 'Invalid ISO timestamp'),
			z.number().int().positive(),
		]),
		nodes: z.array(homelabNodeSchema).min(1).max(2),
		zfsHealth: z.enum(['ONLINE', 'DEGRADED', 'FAULTED', 'UNKNOWN']),
		runningVms: z.number().int().nonnegative(),
		runningLxcs: z.number().int().nonnegative(),
	})
	.strict();

export type HomelabNode = z.infer<typeof homelabNodeSchema>;
export type HomelabHeartbeatPayload = z.infer<typeof homelabHeartbeatSchema>;

export type HomelabHealthState = 'online' | 'stale' | 'offline';

export interface HomelabStatusResponse {
	state: HomelabHealthState;
	updatedAt: string | null;
	updatedAgo: string;
	nodesOnline: number;
	nodesTotal: number;
	aggregateCpuPercent: number | null;
	ramUsedGiB: number | null;
	ramTotalGiB: number | null;
	zfsHealth: HomelabHeartbeatPayload['zfsHealth'] | null;
	runningVms: number | null;
	runningLxcs: number | null;
}

/**
 * Constant-time string comparison over UTF-8 bytes to prevent timing leaks
 * when verifying the Bearer heartbeat secret.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
	const encoder = new TextEncoder();
	const bytesA = encoder.encode(a);
	const bytesB = encoder.encode(b);
	const maxLen = Math.max(bytesA.length, bytesB.length);
	let diff = bytesA.length ^ bytesB.length;
	for (let i = 0; i < maxLen; i++) {
		const byteA = i < bytesA.length ? bytesA[i] : 0;
		const byteB = i < bytesB.length ? bytesB[i] : 0;
		diff |= byteA ^ byteB;
	}
	return diff === 0;
}

/**
 * Verifies an Authorization header against the configured Bearer secret in constant time.
 */
export function verifyBearerToken(
	authorizationHeader: string | null | undefined,
	expectedSecret: string | null | undefined,
): boolean {
	if (!authorizationHeader || !expectedSecret) return false;
	const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
	if (!match) return false;
	const providedToken = match[1].trim();
	if (!providedToken) return false;
	return timingSafeEqualStrings(providedToken, expectedSecret);
}

export function normalizeUpdatedAtMs(updatedAt: HomelabHeartbeatPayload['updatedAt']): number {
	if (typeof updatedAt === 'number') return updatedAt;
	return Date.parse(updatedAt);
}

export function formatRelativeAge(updatedAtMs: number, nowMs = Date.now()): string {
	const diffSeconds = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000));
	if (diffSeconds < 60) return 'Just now';
	const diffMinutes = Math.floor(diffSeconds / 60);
	if (diffMinutes < 60) return `${diffMinutes}m ago`;
	const diffHours = Math.floor(diffMinutes / 60);
	if (diffHours < 24) return `${diffHours}h ago`;
	const diffDays = Math.floor(diffHours / 24);
	return `${diffDays}d ago`;
}

export interface SummarizeHomelabSnapshotOptions {
	payload: HomelabHeartbeatPayload;
	updatedAtMs: number;
	expiresAtMs: number;
	nowMs?: number;
}

interface StoredHomelabRow {
	payload: string;
	updated_at: number;
	expires_at: number;
}

function isFiniteTimestamp(value: number | null): value is number {
	return value !== null && Number.isFinite(value);
}

export function computeHomelabState(
	updatedAtMs: number | null,
	expiresAtMs: number | null,
	nowMs = Date.now(),
): HomelabHealthState {
	if (!isFiniteTimestamp(updatedAtMs) || !isFiniteTimestamp(expiresAtMs)) return 'offline';
	if (expiresAtMs <= nowMs) return 'offline';
	return nowMs - updatedAtMs >= HOMELAB_STALE_THRESHOLD_MS ? 'stale' : 'online';
}

export function buildOfflineHomelabStatus(): HomelabStatusResponse {
	return {
		state: 'offline',
		updatedAt: null,
		updatedAgo: 'Awaiting telemetry',
		nodesOnline: 0,
		nodesTotal: 2,
		aggregateCpuPercent: null,
		ramUsedGiB: null,
		ramTotalGiB: null,
		zfsHealth: null,
		runningVms: null,
		runningLxcs: null,
	};
}

export function summarizeHomelabSnapshot(
	options: SummarizeHomelabSnapshotOptions,
): HomelabStatusResponse {
	const { payload, updatedAtMs, expiresAtMs, nowMs = Date.now() } = options;
	const state = computeHomelabState(updatedAtMs, expiresAtMs, nowMs);
	if (state === 'offline') {
		return buildOfflineHomelabStatus();
	}

	const nodesOnline = payload.nodes.filter((n) => n.online).length;
	const nodesTotal = payload.nodes.length;
	const avgCpu = payload.nodes.reduce((sum, n) => sum + n.cpuPercent, 0) / nodesTotal;
	const ramUsedGiB = payload.nodes.reduce((sum, n) => sum + n.ramUsedGiB, 0);
	const ramTotalGiB = payload.nodes.reduce((sum, n) => sum + n.ramTotalGiB, 0);

	return {
		state,
		updatedAt: new Date(updatedAtMs).toISOString(),
		updatedAgo: formatRelativeAge(updatedAtMs, nowMs),
		nodesOnline,
		nodesTotal,
		aggregateCpuPercent: Math.round(avgCpu * 10) / 10,
		ramUsedGiB: Math.round(ramUsedGiB * 10) / 10,
		ramTotalGiB: Math.round(ramTotalGiB * 10) / 10,
		zfsHealth: payload.zfsHealth,
		runningVms: payload.runningVms,
		runningLxcs: payload.runningLxcs,
	};
}

/**
 * Upserts the single sanitized cluster snapshot row in Cloudflare D1 with a 24h expiry.
 */
export async function upsertHomelabSnapshot(
	db: D1DatabaseLike,
	payload: HomelabHeartbeatPayload,
	nowMs = Date.now(),
): Promise<{ updatedAt: string; expiresAt: string }> {
	const updatedAtMs = normalizeUpdatedAtMs(payload.updatedAt);
	const expiresAtMs = nowMs + HOMELAB_TTL_MS;
	const normalized: HomelabHeartbeatPayload = {
		...payload,
		updatedAt: new Date(updatedAtMs).toISOString(),
	};

	await db
		.prepare(
			`INSERT INTO homelab_telemetry (id, payload, updated_at, expires_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   payload = excluded.payload,
			   updated_at = excluded.updated_at,
			   expires_at = excluded.expires_at`,
		)
		.bind(HOMELAB_SNAPSHOT_ID, JSON.stringify(normalized), updatedAtMs, expiresAtMs)
		.run();

	return {
		updatedAt: new Date(updatedAtMs).toISOString(),
		expiresAt: new Date(expiresAtMs).toISOString(),
	};
}

function parseStoredHomelabRow(
	row: StoredHomelabRow | null,
	nowMs: number,
): HomelabStatusResponse {
	if (!row || typeof row.payload !== 'string') {
		return buildOfflineHomelabStatus();
	}

	const updatedAtMs = Number(row.updated_at);
	const expiresAtMs = Number(row.expires_at);
	if (computeHomelabState(updatedAtMs, expiresAtMs, nowMs) === 'offline') {
		return buildOfflineHomelabStatus();
	}

	const parsed = homelabHeartbeatSchema.safeParse(JSON.parse(row.payload));
	if (!parsed.success) {
		return buildOfflineHomelabStatus();
	}

	return summarizeHomelabSnapshot({ payload: parsed.data, updatedAtMs, expiresAtMs, nowMs });
}

/**
 * Reads and validates the latest homelab snapshot from Cloudflare D1.
 * Missing, corrupt, or expired (`expires_at <= nowMs`) rows cleanly resolve to `offline`.
 */
export async function readHomelabStatus(
	db: D1DatabaseLike | null | undefined,
	nowMs = Date.now(),
): Promise<HomelabStatusResponse> {
	if (!db) return buildOfflineHomelabStatus();

	try {
		const row = await db
			.prepare('SELECT payload, updated_at, expires_at FROM homelab_telemetry WHERE id = ?')
			.bind(HOMELAB_SNAPSHOT_ID)
			.first<StoredHomelabRow>();
		return parseStoredHomelabRow(row, nowMs);
	} catch {
		return buildOfflineHomelabStatus();
	}
}

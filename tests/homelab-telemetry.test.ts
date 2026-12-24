import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../src/lib/cf-env';
import {
	computeHomelabState,
	formatRelativeAge,
	homelabHeartbeatSchema,
	HOMELAB_TTL_MS,
	readHomelabStatus,
	timingSafeEqualStrings,
	upsertHomelabSnapshot,
	verifyBearerToken,
	type HomelabHeartbeatPayload,
} from '../src/lib/homelab-telemetry';

type StoredRow = { payload: string; updated_at: number; expires_at: number };

interface MockQueryContext {
	query: string;
	args: unknown[];
	rows: Map<string, StoredRow>;
}

function readMockRow<T>(ctx: MockQueryContext): T | null {
	if (!ctx.query.includes('SELECT payload, updated_at, expires_at FROM homelab_telemetry')) {
		return null;
	}
	const [id] = ctx.args as [string];
	return (ctx.rows.get(id) ?? null) as T | null;
}

function writeMockRow(ctx: MockQueryContext): { success: boolean; meta: { changes: number } } {
	if (!ctx.query.includes('INSERT INTO homelab_telemetry')) {
		return { success: true, meta: { changes: 0 } };
	}
	const [id, payload, updated_at, expires_at] = ctx.args as [string, string, number, number];
	ctx.rows.set(id, { payload, updated_at, expires_at });
	return { success: true, meta: { changes: 1 } };
}

function createMockStatement(query: string, rows: Map<string, StoredRow>): D1PreparedStatementLike {
	let args: unknown[] = [];
	const stmt: D1PreparedStatementLike = {
		bind(...values: unknown[]) {
			args = values;
			return stmt;
		},
		first: async <T>() => readMockRow<T>({ query, args, rows }),
		all: async <T>() => ({ results: [] as T[] }),
		run: async () => writeMockRow({ query, args, rows }),
	};
	return stmt;
}

function createMockHomelabDb(): { db: D1DatabaseLike; rows: Map<string, StoredRow> } {
	const rows = new Map<string, StoredRow>();
	const db: D1DatabaseLike = {
		prepare: (query: string) => createMockStatement(query, rows),
	};
	return { db, rows };
}

const VALID_PAYLOAD: HomelabHeartbeatPayload = {
	updatedAt: '2026-12-24T07:00:00Z',
	nodes: [
		{
			id: 'host-01',
			online: true,
			uptimeSeconds: 864000,
			cpuPercent: 24.5,
			ramUsedGiB: 180.2,
			ramTotalGiB: 503.5,
		},
		{
			id: 'server',
			online: true,
			uptimeSeconds: 432000,
			cpuPercent: 11.5,
			ramUsedGiB: 20.8,
			ramTotalGiB: 62.8,
		},
	],
	zfsHealth: 'ONLINE',
	runningVms: 6,
	runningLxcs: 7,
};

const INGEST_MS = Date.parse('2026-12-24T07:00:00Z');

describe('homelab-telemetry (#109, D1-backed)', () => {
	describe('constant-time Bearer authentication', () => {
		it.each([
			['secret-token', 'secret-token', true],
			['secret-token', 'secret-tokeN', false],
			['short', 'much-longer-secret', false],
		])('timingSafeEqualStrings(%j, %j) -> %s', (a, b, expected) => {
			expect(timingSafeEqualStrings(a, b)).toBe(expected);
		});

		it.each([
			['Bearer super-secret-value', 'super-secret-value', true],
			['bearer super-secret-value', 'super-secret-value', true],
			['Bearer wrong', 'super-secret-value', false],
			['Basic dXNlcjpwYXNz', 'super-secret-value', false],
			[null, 'super-secret-value', false],
			['Bearer token', '', false],
		])('verifyBearerToken(%j, %j) -> %s', (header, secret, expected) => {
			expect(verifyBearerToken(header, secret)).toBe(expected);
		});
	});

	describe('strict Zod 4 schema validation', () => {
		it('accepts valid ISO and epoch payloads', () => {
			expect(homelabHeartbeatSchema.safeParse(VALID_PAYLOAD).success).toBe(true);
			const epochPayload = { ...VALID_PAYLOAD, updatedAt: INGEST_MS };
			expect(homelabHeartbeatSchema.safeParse(epochPayload).success).toBe(true);
		});

		it.each([
			['extra root field', { ...VALID_PAYLOAD, internalIp: '10.0.0.10' }],
			['extra node field', { ...VALID_PAYLOAD, nodes: [{ ...VALID_PAYLOAD.nodes[0], hostname: 'r740.lan' }] }],
			['invalid node ID', { ...VALID_PAYLOAD, nodes: [{ ...VALID_PAYLOAD.nodes[0], id: 'node-3' }] }],
			['out-of-range CPU %', { ...VALID_PAYLOAD, nodes: [{ ...VALID_PAYLOAD.nodes[0], cpuPercent: 140 }] }],
			['negative VM count', { ...VALID_PAYLOAD, runningVms: -1 }],
		])('rejects %s', (_label, payload) => {
			expect(homelabHeartbeatSchema.safeParse(payload).success).toBe(false);
		});
	});

	describe('D1 upsert, read, staleness, and 24h expiry', () => {
		it('upserts snapshot with 24h expires_at and returns online summary', async () => {
			const { db, rows } = createMockHomelabDb();
			const saved = await upsertHomelabSnapshot(db, VALID_PAYLOAD, INGEST_MS);

			expect(Date.parse(saved.expiresAt) - INGEST_MS).toBe(HOMELAB_TTL_MS);
			expect(rows.size).toBe(1);

			const online = await readHomelabStatus(db, INGEST_MS + 5 * 60 * 1000);
			expect(online).toMatchObject({
				state: 'online',
				nodesOnline: 2,
				nodesTotal: 2,
				aggregateCpuPercent: 18,
				ramUsedGiB: 201,
				ramTotalGiB: 566.3,
				zfsHealth: 'ONLINE',
				runningVms: 6,
				runningLxcs: 7,
				updatedAgo: '5m ago',
			});
		});

		it('marks snapshots older than 15m as stale and 24h+ as offline', async () => {
			const { db } = createMockHomelabDb();
			await upsertHomelabSnapshot(db, VALID_PAYLOAD, INGEST_MS);

			const stale = await readHomelabStatus(db, INGEST_MS + 20 * 60 * 1000);
			expect(stale.state).toBe('stale');
			expect(stale.updatedAgo).toBe('20m ago');

			const expired = await readHomelabStatus(db, INGEST_MS + HOMELAB_TTL_MS);
			expect(expired.state).toBe('offline');
			expect(expired.aggregateCpuPercent).toBeNull();
			expect(expired.updatedAgo).toBe('Awaiting telemetry');
		});

		it('returns offline cleanly when DB is missing or empty', async () => {
			const { db } = createMockHomelabDb();
			expect((await readHomelabStatus(undefined)).state).toBe('offline');
			expect((await readHomelabStatus(db)).state).toBe('offline');
			expect(computeHomelabState(null, null)).toBe('offline');
			expect(formatRelativeAge(1000, 30_000)).toBe('Just now');
			expect(formatRelativeAge(0, 2 * 3600_000)).toBe('2h ago');
		});
	});

	describe('config, migration, and portfolio page wiring', () => {
		it('preserves main bindings and adds D1 + HOMELAB_HEARTBEAT_SECRET without a telemetry KV binding', () => {
			const cfConfig = fs.readFileSync(path.resolve('cloudflare.config.ts'), 'utf-8');
			expect(cfConfig.match(/\benv:\s*\{/g)).toHaveLength(1);
			expect(cfConfig).toContain('CF_VERSION_METADATA: bindings.versionMetadata()');
			expect(cfConfig).toContain('SENTRY_ENVIRONMENT: bindings.text("production")');
			expect(cfConfig).toContain('SESSION: bindings.kv({ id: "397d9c376cb94bff8e14c260cf11d9fa" })');
			expect(cfConfig).toContain('DB: bindings.d1');
			expect(cfConfig).toContain('HOMELAB_HEARTBEAT_SECRET: bindings.secret()');
			expect(cfConfig).not.toContain('HOMELAB_TELEMETRY');
			expect(cfConfig).not.toContain('\r\n');

			const migration = fs.readFileSync(path.resolve('migrations/0002_homelab_telemetry.sql'), 'utf-8');
			expect(migration).toContain('CREATE TABLE IF NOT EXISTS homelab_telemetry');
			expect(migration).toContain('expires_at');
			expect(migration).not.toContain('\r\n');
		});

		it('mounts HomelabStatusIsland server:defer and keeps sYnVerse/homelab private framing', () => {
			const mdx = fs.readFileSync(path.resolve('src/content/portfolio/homelab.mdx'), 'utf-8');
			expect(mdx).toContain('<HomelabStatusIsland server:defer>');
			expect(mdx).toContain('slot="fallback"');
			expect(mdx).toContain('sYnVerse/homelab');
			expect(mdx).not.toContain('https://github.com/sYnVerse/homelab');
			expect(mdx).not.toContain('\r\n');

			const island = fs.readFileSync(path.resolve('src/components/HomelabStatusIsland.astro'), 'utf-8');
			expect(island).toContain('readHomelabStatus');
			expect(island).not.toContain('\r\n');
		});
	});
});

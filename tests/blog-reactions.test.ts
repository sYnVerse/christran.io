import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../src/lib/cf-env';
import {
	getReactionCounts,
	hashVoterIdentity,
	postSlugSchema,
	reactInputSchema,
	recordReaction,
	resolveSafeBlogRedirect,
} from '../src/lib/blog-reactions';

interface LimitEntry {
	voterHash: string;
	postSlug: string;
	reactionType: string;
	createdAt: number;
}

interface MockReactionState {
	counts: Map<string, { count: number; updatedAt: number }>;
	limits: Map<string, LimitEntry>;
}

function countVoterReactionsSince(state: MockReactionState, voterHash: string, windowStart: number): number {
	let total = 0;
	for (const row of state.limits.values()) {
		if (row.voterHash === voterHash && row.createdAt >= windowStart) total += 1;
	}
	return total;
}

function handleMockFirst<T>(state: MockReactionState, query: string, args: unknown[]): T | null {
	if (query.includes('SELECT 1 AS found FROM blog_reaction_limits')) {
		const [voterHash, postSlug, reactionType] = args as [string, string, string];
		const hit = state.limits.has(`${voterHash}|${postSlug}|${reactionType}`);
		return (hit ? { found: 1 } : null) as T | null;
	}
	if (query.includes('SELECT COUNT(*) AS total FROM blog_reaction_limits')) {
		const [voterHash, windowStart] = args as [string, number];
		return { total: countVoterReactionsSince(state, voterHash, windowStart) } as T;
	}
	return null;
}

function handleMockAll<T>(state: MockReactionState, query: string, args: unknown[]): { results: T[] } {
	if (!query.includes('SELECT reaction_type, count FROM blog_reactions')) {
		return { results: [] };
	}
	const [postSlug] = args as [string];
	const results: Array<{ reaction_type: string; count: number }> = [];
	for (const [key, val] of state.counts.entries()) {
		const [slug, reactionType] = key.split('|');
		if (slug === postSlug) {
			results.push({ reaction_type: reactionType, count: val.count });
		}
	}
	return { results: results as T[] };
}

function handleMockRun(state: MockReactionState, query: string, args: unknown[]) {
	if (query.includes('INSERT INTO blog_reaction_limits')) {
		const [voterHash, postSlug, reactionType, createdAt] = args as [string, string, string, number];
		state.limits.set(`${voterHash}|${postSlug}|${reactionType}`, {
			voterHash,
			postSlug,
			reactionType,
			createdAt,
		});
		return { success: true, meta: { changes: 1 } };
	}
	if (query.includes('INSERT INTO blog_reactions')) {
		const [postSlug, reactionType, updatedAt] = args as [string, string, number];
		const key = `${postSlug}|${reactionType}`;
		const prev = state.counts.get(key);
		state.counts.set(key, { count: (prev?.count ?? 0) + 1, updatedAt });
		return { success: true, meta: { changes: 1 } };
	}
	return { success: true, meta: { changes: 0 } };
}

function createMockReactionsDb(): D1DatabaseLike {
	const state: MockReactionState = {
		counts: new Map(),
		limits: new Map(),
	};

	return {
		prepare(query: string): D1PreparedStatementLike {
			let args: unknown[] = [];
			const stmt: D1PreparedStatementLike = {
				bind(...values: unknown[]) {
					args = values;
					return stmt;
				},
				first: async <T>() => handleMockFirst<T>(state, query, args),
				all: async <T>() => handleMockAll<T>(state, query, args),
				run: async () => handleMockRun(state, query, args),
			};
			return stmt;
		},
	};
}

const BASE_TIME = 1_760_000_000_000;

describe('blog-reactions (#95)', () => {
	it('validates post slugs and reaction types strictly', () => {
		expect(reactInputSchema.safeParse({ postSlug: 'nix-os', reactionType: 'helpful' }).success).toBe(true);
		expect(reactInputSchema.safeParse({ postSlug: 'monaco-GP', reactionType: 'insightful' }).success).toBe(true);
		expect(reactInputSchema.safeParse({ postSlug: 'WGU', reactionType: 'bookmark' }).success).toBe(true);

		expect(postSlugSchema.safeParse('../admin').success).toBe(false);
		expect(postSlugSchema.safeParse('foo/bar').success).toBe(false);
		expect(postSlugSchema.safeParse('').success).toBe(false);
		expect(reactInputSchema.safeParse({ postSlug: 'nix-os', reactionType: 'dislike' }).success).toBe(false);
	});

	it('hashes voter identity per day without storing raw IP addresses', async () => {
		const rawIp = '198.51.100.77';
		const h1 = await hashVoterIdentity(rawIp, 'Mozilla/5.0', Date.parse('2026-12-24T01:00:00Z'));
		const h2 = await hashVoterIdentity(rawIp, 'Mozilla/5.0', Date.parse('2026-12-24T12:00:00Z'));
		const hNextDay = await hashVoterIdentity(rawIp, 'Mozilla/5.0', Date.parse('2026-12-25T01:00:00Z'));

		expect(h1).toBe(h2);
		expect(h1).not.toBe(hNextDay);
		expect(h1).not.toContain(rawIp);
	});

	it('persists reactions in D1 and aggregates counts across voters', async () => {
		const db = createMockReactionsDb();
		const first = await recordReaction(db, {
			postSlug: 'nix-os',
			reactionType: 'helpful',
			voterHash: 'voter-1',
			nowMs: BASE_TIME,
		});
		const second = await recordReaction(db, {
			postSlug: 'nix-os',
			reactionType: 'helpful',
			voterHash: 'voter-2',
			nowMs: BASE_TIME + 1000,
		});

		expect(first.ok).toBe(true);
		expect(first.status).toBe('recorded');
		expect(second.ok).toBe(true);
		expect(await getReactionCounts(db, 'nix-os')).toEqual({ helpful: 2, insightful: 0, bookmark: 0 });
	});

	it('blocks duplicate reactions from the same voter on the same post and type', async () => {
		const db = createMockReactionsDb();
		await recordReaction(db, {
			postSlug: 'nix-os',
			reactionType: 'helpful',
			voterHash: 'voter-1',
			nowMs: BASE_TIME,
		});
		const dup = await recordReaction(db, {
			postSlug: 'nix-os',
			reactionType: 'helpful',
			voterHash: 'voter-1',
			nowMs: BASE_TIME + 1000,
		});

		expect(dup.ok).toBe(false);
		expect(dup.status).toBe('duplicate');
		expect(dup.counts.helpful).toBe(1);
	});

	it('enforces rolling rate limits per voter without blocking others', async () => {
		const db = createMockReactionsDb();
		await recordReaction(db, {
			postSlug: 'nix-os',
			reactionType: 'helpful',
			voterHash: 'voter-1',
			nowMs: BASE_TIME,
			maxPerWindow: 2,
		});
		await recordReaction(db, {
			postSlug: 'nix-os',
			reactionType: 'insightful',
			voterHash: 'voter-1',
			nowMs: BASE_TIME + 1000,
			maxPerWindow: 2,
		});
		const limited = await recordReaction(db, {
			postSlug: 'nix-os',
			reactionType: 'bookmark',
			voterHash: 'voter-1',
			nowMs: BASE_TIME + 2000,
			maxPerWindow: 2,
		});
		const other = await recordReaction(db, {
			postSlug: 'nix-os',
			reactionType: 'helpful',
			voterHash: 'voter-2',
			nowMs: BASE_TIME + 3000,
			maxPerWindow: 2,
		});

		expect(limited.ok).toBe(false);
		expect(limited.status).toBe('rate_limited');
		expect(limited.counts).toEqual({ helpful: 1, insightful: 1, bookmark: 0 });
		expect(other.ok).toBe(true);
	});

	it('returns safe fallback when D1 binding is missing', async () => {
		const res = await recordReaction(undefined, {
			postSlug: 'nix-os',
			reactionType: 'helpful',
			voterHash: 'voter-1',
		});
		expect(res.ok).toBe(false);
		expect(res.status).toBe('unavailable');
		expect(await getReactionCounts(undefined, 'nix-os')).toEqual({ helpful: 0, insightful: 0, bookmark: 0 });
	});

	it('builds safe same-origin redirects for no-JS form submissions', () => {
		expect(resolveSafeBlogRedirect('nix-os', 'recorded')).toBe('/blog/nix-os/?reaction=recorded#post-reactions');
		expect(resolveSafeBlogRedirect('https://evil.example', 'recorded')).toBe('/blog/?reaction=recorded#post-reactions');
		expect(resolveSafeBlogRedirect('nix-os', 'unknown')).toBe('/blog/nix-os/?reaction=recorded#post-reactions');
	});

	it('ships idempotent D1 migration and preserves existing worker bindings', () => {
		const migration = fs.readFileSync(path.resolve('migrations/0001_blog_reactions.sql'), 'utf-8');
		expect(migration).toContain('CREATE TABLE IF NOT EXISTS blog_reactions');
		expect(migration).toContain('CREATE TABLE IF NOT EXISTS blog_reaction_limits');
		expect(migration).toContain('post_slug');
		expect(migration).toContain('blog_comments');
		expect(migration).not.toContain('\r\n');

		const cfConfig = fs.readFileSync(path.resolve('cloudflare.config.ts'), 'utf-8');
		expect(cfConfig).toContain('DB: bindings.d1({ id: "1036c8cb-5763-48d0-ab9a-d4447001c79f" })');
		expect(cfConfig).toContain('SESSION: bindings.kv');
		expect(cfConfig).toContain('CF_VERSION_METADATA: bindings.versionMetadata()');
		expect(cfConfig).toContain('SENTRY_ENVIRONMENT: bindings.text("production")');
		expect(cfConfig).not.toContain('\r\n');
	});

	it('wires Server Island and no-JS fallback markup in blog post page', () => {
		const blogPage = fs.readFileSync(path.resolve('src/pages/blog/[...slug].astro'), 'utf-8');
		expect(blogPage).toContain('<PostReactionsIsland server:defer');
		expect(blogPage).toContain('slot="fallback"');
		expect(blogPage).toContain('method="POST" action="/api/reactions"');
		expect(blogPage).toContain('actions.reactToPost');
		expect(blogPage).not.toContain('\r\n');
	});
});

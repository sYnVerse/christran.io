import { z } from 'astro/zod';
import type { D1DatabaseLike } from './cf-env';

export const REACTION_TYPES = ['helpful', 'insightful', 'bookmark'] as const;
export type ReactionType = (typeof REACTION_TYPES)[number];

export interface ReactionMeta {
	type: ReactionType;
	label: string;
	icon: string;
}

export const REACTION_OPTIONS: readonly ReactionMeta[] = [
	{ type: 'helpful', label: 'Helpful', icon: '👍' },
	{ type: 'insightful', label: 'Insightful', icon: '💡' },
	{ type: 'bookmark', label: 'Bookmark', icon: '🔖' },
] as const;

export const REACTION_RATE_LIMIT_MAX = 10;
export const REACTION_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

export const postSlugSchema = z
	.string()
	.trim()
	.min(1)
	.max(160)
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'Invalid post slug');

export const reactionTypeSchema = z.enum(REACTION_TYPES);

export const reactInputSchema = z.object({
	postSlug: postSlugSchema,
	reactionType: reactionTypeSchema,
});

export interface ReactionCounts {
	helpful: number;
	insightful: number;
	bookmark: number;
}

export const EMPTY_REACTION_COUNTS: ReactionCounts = {
	helpful: 0,
	insightful: 0,
	bookmark: 0,
};

export interface RecordReactionInput {
	postSlug: string;
	reactionType: ReactionType;
	voterHash: string;
	nowMs?: number;
	maxPerWindow?: number;
	windowMs?: number;
}

export interface RecordReactionResult {
	ok: boolean;
	status: 'recorded' | 'duplicate' | 'rate_limited' | 'unavailable';
	message: string;
	counts: ReactionCounts;
}

const ALLOWED_REDIRECT_STATUSES = new Set([
	'recorded',
	'duplicate',
	'rate_limited',
	'unavailable',
	'invalid',
]);

function isReactionType(value: string): value is ReactionType {
	return value === 'helpful' || value === 'insightful' || value === 'bookmark';
}

function applyReactionRow(
	counts: ReactionCounts,
	row: { reaction_type: string; count: number },
): void {
	if (!isReactionType(row.reaction_type)) return;
	if (typeof row.count !== 'number' || !Number.isFinite(row.count) || row.count < 0) return;
	counts[row.reaction_type] = Math.floor(row.count);
}

/**
 * Generates a daily rotating SHA-256 hash of client IP + User-Agent so
 * raw IP addresses are never stored and no cookies/trackers are required.
 */
export async function hashVoterIdentity(
	rawIp: string | null | undefined,
	userAgent: string | null | undefined,
	nowMs = Date.now(),
): Promise<string> {
	const dayBucket = new Date(nowMs).toISOString().slice(0, 10);
	const ip = (rawIp ?? 'unknown').trim().toLowerCase() || 'unknown';
	const ua = (userAgent ?? '').trim().slice(0, 120).toLowerCase();
	const payload = `christran.io:reactions:${dayBucket}:${ip}:${ua}`;
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
	return Array.from(new Uint8Array(digest).slice(0, 16))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

/**
 * Reads aggregate reaction counts for a post slug from Cloudflare D1.
 */
export async function getReactionCounts(
	db: D1DatabaseLike | null | undefined,
	postSlug: string,
): Promise<ReactionCounts> {
	const counts: ReactionCounts = { ...EMPTY_REACTION_COUNTS };
	if (!db) return counts;

	const parsedSlug = postSlugSchema.safeParse(postSlug);
	if (!parsedSlug.success) return counts;

	try {
		const { results } = await db
			.prepare('SELECT reaction_type, count FROM blog_reactions WHERE post_slug = ?')
			.bind(parsedSlug.data)
			.all<{ reaction_type: string; count: number }>();

		for (const row of results ?? []) {
			applyReactionRow(counts, row);
		}
	} catch {
		// Fail open to zero counts when D1 is uninitialized in local dev
	}

	return counts;
}

async function hasDuplicateReaction(
	db: D1DatabaseLike,
	input: Pick<RecordReactionInput, 'voterHash' | 'postSlug' | 'reactionType'>,
): Promise<boolean> {
	const existing = await db
		.prepare(
			'SELECT 1 AS found FROM blog_reaction_limits WHERE voter_hash = ? AND post_slug = ? AND reaction_type = ?',
		)
		.bind(input.voterHash, input.postSlug, input.reactionType)
		.first<{ found: number }>();
	return Boolean(existing);
}

async function isReactionRateLimited(
	db: D1DatabaseLike,
	options: { voterHash: string; windowStart: number; maxPerWindow: number },
): Promise<boolean> {
	const rateRow = await db
		.prepare('SELECT COUNT(*) AS total FROM blog_reaction_limits WHERE voter_hash = ? AND created_at >= ?')
		.bind(options.voterHash, options.windowStart)
		.first<{ total: number }>();
	return Boolean(rateRow && Number(rateRow.total) >= options.maxPerWindow);
}

async function insertReactionRows(
	db: D1DatabaseLike,
	entry: Pick<RecordReactionInput, 'voterHash' | 'postSlug' | 'reactionType'> & { nowMs: number },
): Promise<void> {
	await db
		.prepare(
			'INSERT INTO blog_reaction_limits (voter_hash, post_slug, reaction_type, created_at) VALUES (?, ?, ?, ?)',
		)
		.bind(entry.voterHash, entry.postSlug, entry.reactionType, entry.nowMs)
		.run();

	await db
		.prepare(
			`INSERT INTO blog_reactions (post_slug, reaction_type, count, updated_at)
			 VALUES (?, ?, 1, ?)
			 ON CONFLICT(post_slug, reaction_type) DO UPDATE SET
			   count = count + 1,
			   updated_at = excluded.updated_at`,
		)
		.bind(entry.postSlug, entry.reactionType, entry.nowMs)
		.run();
}

/**
 * Persists a single reaction in Cloudflare D1 with duplicate suppression
 * and hashed per-voter rolling-window rate limiting.
 */
export async function recordReaction(
	db: D1DatabaseLike | null | undefined,
	input: RecordReactionInput,
): Promise<RecordReactionResult> {
	if (!db) {
		return {
			ok: false,
			status: 'unavailable',
			message: 'Reactions storage is not configured in this environment.',
			counts: { ...EMPTY_REACTION_COUNTS },
		};
	}

	if (await hasDuplicateReaction(db, input)) {
		return {
			ok: false,
			status: 'duplicate',
			message: 'You already left this reaction on this post today.',
			counts: await getReactionCounts(db, input.postSlug),
		};
	}

	const nowMs = input.nowMs ?? Date.now();
	const windowMs = input.windowMs ?? REACTION_RATE_LIMIT_WINDOW_MS;
	const maxPerWindow = input.maxPerWindow ?? REACTION_RATE_LIMIT_MAX;

	if (await isReactionRateLimited(db, { voterHash: input.voterHash, windowStart: nowMs - windowMs, maxPerWindow })) {
		return {
			ok: false,
			status: 'rate_limited',
			message: 'Rate limit reached. Please wait a few minutes before reacting again.',
			counts: await getReactionCounts(db, input.postSlug),
		};
	}

	await insertReactionRows(db, {
		voterHash: input.voterHash,
		postSlug: input.postSlug,
		reactionType: input.reactionType,
		nowMs,
	});

	return {
		ok: true,
		status: 'recorded',
		message: 'Thanks for the feedback!',
		counts: await getReactionCounts(db, input.postSlug),
	};
}

/**
 * Resolves a safe same-origin blog redirect target after a no-JS form POST.
 */
export function resolveSafeBlogRedirect(postSlug: string, status: string): string {
	const parsed = postSlugSchema.safeParse(postSlug);
	const base = parsed.success ? `/blog/${parsed.data}/` : '/blog/';
	const safeStatus = ALLOWED_REDIRECT_STATUSES.has(status) ? status : 'recorded';
	return `${base}?reaction=${encodeURIComponent(safeStatus)}#post-reactions`;
}

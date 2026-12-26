-- Idempotent D1 migration for privacy-friendly blog post reactions (#95)
-- Uses Cloudflare D1 (100k row writes/day Free tier) instead of Workers KV.
-- Safe to run repeatedly: every statement uses IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS blog_reactions (
	post_slug TEXT NOT NULL,
	reaction_type TEXT NOT NULL CHECK (reaction_type IN ('helpful', 'insightful', 'bookmark')),
	count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (post_slug, reaction_type)
);

CREATE TABLE IF NOT EXISTS blog_reaction_limits (
	voter_hash TEXT NOT NULL,
	post_slug TEXT NOT NULL,
	reaction_type TEXT NOT NULL CHECK (reaction_type IN ('helpful', 'insightful', 'bookmark')),
	created_at INTEGER NOT NULL,
	PRIMARY KEY (voter_hash, post_slug, reaction_type)
);

CREATE INDEX IF NOT EXISTS idx_blog_reaction_limits_voter_time
	ON blog_reaction_limits (voter_hash, created_at);

-- Future extensibility note (not created yet):
-- A future `blog_comments` table can sit alongside `blog_reactions`, keyed by `post_slug`:
--   CREATE TABLE IF NOT EXISTS blog_comments (
--     id TEXT PRIMARY KEY,
--     post_slug TEXT NOT NULL,
--     parent_id TEXT REFERENCES blog_comments(id) ON DELETE CASCADE,
--     author_name TEXT NOT NULL,
--     body TEXT NOT NULL,
--     status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
--     voter_hash TEXT NOT NULL,
--     created_at INTEGER NOT NULL
--   );
--   CREATE INDEX IF NOT EXISTS idx_blog_comments_post_status
--     ON blog_comments (post_slug, status, created_at);

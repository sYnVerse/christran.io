-- Idempotent D1 migration for sanitized Proxmox homelab cluster telemetry (#109)
-- Uses Cloudflare D1 (100k row writes/day Free tier) instead of Workers KV (1k writes/day).
-- Shares the same `DB` D1 database binding (`christran-site`) as blog reactions (#95).
-- Stores a single upserted snapshot row (`id = 'latest'`) with a 24-hour `expires_at` TTL.

CREATE TABLE IF NOT EXISTS homelab_telemetry (
	id TEXT PRIMARY KEY,
	payload TEXT NOT NULL,
	updated_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);

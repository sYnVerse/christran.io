export interface SyntinelOutageEntry {
	id?: string;
	title?: string;
	status?: string;
	service?: string;
	latencyMs?: number;
	timestamp?: number;
}

export interface SyntinelSummary {
	totalServices: number;
	operationalCount: number;
	degradedCount: number;
	downCount: number;
	activeIncidents: number;
	avgLatencyMs: number | null;
	incidentTitles: string[];
}

/**
 * Parses the JSON payload returned by https://syntinel.christran.io/api/outages.
 * Returns null if the payload is not an array.
 */
export function parseSyntinelOutages(payload: unknown): SyntinelSummary | null {
	if (!Array.isArray(payload)) {
		return null;
	}

	let operationalCount = 0;
	let degradedCount = 0;
	let downCount = 0;
	let latencySum = 0;
	let latencyCount = 0;
	const incidentTitles: string[] = [];

	for (const raw of payload) {
		if (!raw || typeof raw !== 'object') continue;
		const entry = raw as SyntinelOutageEntry;
		const status = typeof entry.status === 'string' ? entry.status.toLowerCase().trim() : '';

		if (status === 'up' || status === 'operational' || status === 'ok') {
			operationalCount += 1;
		} else if (status === 'degraded' || status === 'partial' || status === 'warning') {
			degradedCount += 1;
			if (typeof entry.title === 'string' && entry.title.trim()) {
				incidentTitles.push(entry.title.trim());
			}
		} else if (status === 'down' || status === 'outage' || status === 'major' || status === 'critical') {
			downCount += 1;
			if (typeof entry.title === 'string' && entry.title.trim()) {
				incidentTitles.push(entry.title.trim());
			}
		} else if (status !== '') {
			// Treat unknown non-empty statuses conservatively as degraded
			degradedCount += 1;
			if (typeof entry.title === 'string' && entry.title.trim()) {
				incidentTitles.push(entry.title.trim());
			}
		}

		if (typeof entry.latencyMs === 'number' && Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0) {
			latencySum += entry.latencyMs;
			latencyCount += 1;
		}
	}

	const totalServices = operationalCount + degradedCount + downCount;
	const activeIncidents = degradedCount + downCount;
	const avgLatencyMs = latencyCount > 0 ? Math.round(latencySum / latencyCount) : null;

	return {
		totalServices,
		operationalCount,
		degradedCount,
		downCount,
		activeIncidents,
		avgLatencyMs,
		incidentTitles: incidentTitles.slice(0, 4),
	};
}

/**
 * Formats a Date into San Francisco Bay Area local time (America/Los_Angeles).
 */
export function formatBayAreaTime(date: Date): { time: string; zone: string; day: string } {
	const timeFormatter = new Intl.DateTimeFormat('en-US', {
		timeZone: 'America/Los_Angeles',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hour12: true,
	});
	const zoneFormatter = new Intl.DateTimeFormat('en-US', {
		timeZone: 'America/Los_Angeles',
		timeZoneName: 'short',
	});
	const dayFormatter = new Intl.DateTimeFormat('en-US', {
		timeZone: 'America/Los_Angeles',
		weekday: 'short',
		month: 'short',
		day: 'numeric',
	});

	const zoneParts = zoneFormatter.formatToParts(date);
	const zone = zoneParts.find((part) => part.type === 'timeZoneName')?.value ?? 'PT';

	return {
		time: timeFormatter.format(date),
		zone,
		day: dayFormatter.format(date),
	};
}

/**
 * Estimates reading time in whole minutes (minimum 1) from raw markdown/MDX text.
 */
export function estimateReadingTime(content: string | undefined, wordsPerMinute = 220): number {
	if (!content || wordsPerMinute <= 0) return 1;

	const stripped = content
		// Remove fenced code blocks weight? Keep them partially readable by removing fences only
		.replace(/```[\s\S]*?```/g, (block) => block.replace(/```/g, ' '))
		// Remove MDX import/export lines
		.replace(/^\s*(import|export)\s+.*$/gm, ' ')
		// Remove HTML/JSX tags
		.replace(/<[^>]+>/g, ' ')
		// Remove markdown links while preserving link text
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		// Strip markdown punctuation symbols
		.replace(/[#*_`~>|]/g, ' ')
		.trim();

	if (!stripped) return 1;

	const wordCount = stripped.split(/\s+/).filter(Boolean).length;
	return Math.max(1, Math.ceil(wordCount / wordsPerMinute));
}

export interface GraphNodeRaw {
	id: string;
	label: string;
	file_type?: string;
	source_file?: string;
	community?: number;
	isSystem?: boolean;
	isTool?: boolean;
	url?: string;
}

export interface GraphLinkRaw {
	source: string;
	target: string;
	relation?: string;
	weight?: number;
}

export interface GraphPayloadRaw {
	nodes: GraphNodeRaw[];
	links: GraphLinkRaw[];
}

export interface MiniGraphCluster {
	nodes: Array<{
		id: string;
		label: string;
		kind: 'blog' | 'project' | 'concept';
		url: string;
		degree: number;
		community: number;
	}>;
	links: Array<{ source: string; target: string }>;
	totalNodes: number;
	totalLinks: number;
}

/**
 * Extracts a compact, well-connected preview cluster of posts, projects, and concepts
 * from /graph-data.json for the homepage teaser canvas.
 */
export function buildMiniGraphCluster(payload: GraphPayloadRaw, maxNodes = 26): MiniGraphCluster {
	const safeNodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
	const safeLinks = Array.isArray(payload?.links) ? payload.links : [];

	const eligible = safeNodes.filter((n) => n && !n.isSystem && !n.isTool && typeof n.id === 'string');
	const eligibleIds = new Set(eligible.map((n) => n.id));

	const degreeMap = new Map<string, number>();
	for (const link of safeLinks) {
		if (!link || !eligibleIds.has(link.source) || !eligibleIds.has(link.target)) continue;
		degreeMap.set(link.source, (degreeMap.get(link.source) ?? 0) + 1);
		degreeMap.set(link.target, (degreeMap.get(link.target) ?? 0) + 1);
	}

	const classify = (node: GraphNodeRaw): 'blog' | 'project' | 'concept' => {
		const url = node.url ?? '';
		const src = node.source_file ?? '';
		if (url.startsWith('/blog/') || src.startsWith('src/content/blog/')) return 'blog';
		if (url.startsWith('/portfolio/') || src.startsWith('src/content/portfolio/')) return 'project';
		return 'concept';
	};

	const scoreNode = (node: GraphNodeRaw) => {
		const kind = classify(node);
		const deg = degreeMap.get(node.id) ?? 0;
		const kindBonus = kind === 'project' ? 10 : kind === 'blog' ? 8 : 0;
		return deg + kindBonus;
	};

	const limit = Math.max(0, maxNodes);
	const scoreMap = new Map<string, number>();
	for (const node of eligible) {
		scoreMap.set(node.id, scoreNode(node));
	}

	const sorted = [...eligible].sort((a, b) => (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0));

	// Prioritize a balanced mix of projects, blogs, and high-degree concepts
	const projects = sorted.filter((n) => classify(n) === 'project').slice(0, Math.ceil(limit * 0.3));
	const blogs = sorted.filter((n) => classify(n) === 'blog').slice(0, Math.ceil(limit * 0.35));
	const pickedIds = new Set<string>();
	const selected: GraphNodeRaw[] = [];

	for (const node of [...projects, ...blogs, ...sorted]) {
		if (selected.length >= limit) break;
		if (!pickedIds.has(node.id)) {
			pickedIds.add(node.id);
			selected.push(node);
		}
	}

	const capped = selected.slice(0, limit);
	const cappedIds = new Set(capped.map((n) => n.id));

	const links = safeLinks
		.filter((l) => l && cappedIds.has(l.source) && cappedIds.has(l.target) && l.source !== l.target)
		.map((l) => ({ source: l.source, target: l.target }));

	return {
		nodes: capped.map((node) => ({
			id: node.id,
			label: node.label || node.id,
			kind: classify(node),
			url: node.url || '/explore',
			degree: degreeMap.get(node.id) ?? 0,
			community: typeof node.community === 'number' ? node.community : 0,
		})),
		links,
		totalNodes: safeNodes.length,
		totalLinks: safeLinks.length,
	};
}

/**
 * Selects and orders portfolio entries matching the preferred slug list,
 * falling back gracefully when a slug is absent.
 */
export function selectShowcaseProjects<T extends { id: string }>(
	entries: T[],
	preferredSlugs: readonly string[],
): T[] {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const ordered: T[] = [];
	for (const slug of preferredSlugs) {
		const match = byId.get(slug);
		if (match) ordered.push(match);
	}
	return ordered;
}

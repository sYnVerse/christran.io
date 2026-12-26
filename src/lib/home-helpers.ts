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

const OPERATIONAL_STATUSES = new Set(['up', 'operational', 'ok']);
const DEGRADED_STATUSES = new Set(['degraded', 'partial', 'warning']);
const DOWN_STATUSES = new Set(['down', 'outage', 'major', 'critical']);

type OutageBucket = 'operational' | 'degraded' | 'down' | 'empty';

function classifyOutageStatus(rawStatus: unknown): OutageBucket {
	const status = typeof rawStatus === 'string' ? rawStatus.toLowerCase().trim() : '';
	if (!status) return 'empty';
	if (OPERATIONAL_STATUSES.has(status)) return 'operational';
	if (DEGRADED_STATUSES.has(status)) return 'degraded';
	if (DOWN_STATUSES.has(status)) return 'down';
	// Treat unknown non-empty statuses conservatively as degraded
	return 'degraded';
}

function getTrimmedTitle(entry: SyntinelOutageEntry): string | null {
	if (typeof entry.title !== 'string') return null;
	const trimmed = entry.title.trim();
	return trimmed || null;
}

function isValidLatency(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

interface OutageAccumulator {
	counts: Record<Exclude<OutageBucket, 'empty'>, number>;
	latencySum: number;
	latencyCount: number;
	incidentTitles: string[];
}

function recordOutageEntry(raw: unknown, acc: OutageAccumulator): void {
	if (!raw || typeof raw !== 'object') return;
	const entry = raw as SyntinelOutageEntry;
	const bucket = classifyOutageStatus(entry.status);

	if (bucket !== 'empty') {
		acc.counts[bucket] += 1;
		const title = bucket === 'operational' ? null : getTrimmedTitle(entry);
		if (title) acc.incidentTitles.push(title);
	}

	if (isValidLatency(entry.latencyMs)) {
		acc.latencySum += entry.latencyMs;
		acc.latencyCount += 1;
	}
}

/**
 * Parses the JSON payload returned by https://syntinel.christran.io/api/outages.
 * Returns null if the payload is not an array.
 */
export function parseSyntinelOutages(payload: unknown): SyntinelSummary | null {
	if (!Array.isArray(payload)) {
		return null;
	}

	const acc: OutageAccumulator = {
		counts: { operational: 0, degraded: 0, down: 0 },
		latencySum: 0,
		latencyCount: 0,
		incidentTitles: [],
	};

	for (const raw of payload) {
		recordOutageEntry(raw, acc);
	}

	const totalServices = acc.counts.operational + acc.counts.degraded + acc.counts.down;
	const activeIncidents = acc.counts.degraded + acc.counts.down;
	const avgLatencyMs = acc.latencyCount > 0 ? Math.round(acc.latencySum / acc.latencyCount) : null;

	return {
		totalServices,
		operationalCount: acc.counts.operational,
		degradedCount: acc.counts.degraded,
		downCount: acc.counts.down,
		activeIncidents,
		avgLatencyMs,
		incidentTitles: acc.incidentTitles.slice(0, 4),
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

type MiniGraphKind = 'blog' | 'project' | 'concept';

function classifyGraphNode(node: GraphNodeRaw): MiniGraphKind {
	const url = node.url ?? '';
	const src = node.source_file ?? '';
	if (url.startsWith('/blog/') || src.startsWith('src/content/blog/')) return 'blog';
	if (url.startsWith('/portfolio/') || src.startsWith('src/content/portfolio/')) return 'project';
	return 'concept';
}

function isEligibleNode(node: GraphNodeRaw): boolean {
	return Boolean(node && !node.isSystem && !node.isTool && typeof node.id === 'string');
}

function isEligibleLink(link: GraphLinkRaw, validIds: Set<string>): boolean {
	return Boolean(link && validIds.has(link.source) && validIds.has(link.target));
}

function computeNodeDegrees(
	links: GraphLinkRaw[],
	eligibleIds: Set<string>,
): Map<string, number> {
	const degreeMap = new Map<string, number>();
	for (const link of links) {
		if (!isEligibleLink(link, eligibleIds)) continue;
		degreeMap.set(link.source, (degreeMap.get(link.source) ?? 0) + 1);
		degreeMap.set(link.target, (degreeMap.get(link.target) ?? 0) + 1);
	}
	return degreeMap;
}

function scoreGraphNode(node: GraphNodeRaw, degreeMap: Map<string, number>): number {
	const kind = classifyGraphNode(node);
	const deg = degreeMap.get(node.id) ?? 0;
	const kindBonus = kind === 'project' ? 10 : kind === 'blog' ? 8 : 0;
	return deg + kindBonus;
}

function selectBalancedClusterNodes(
	sorted: GraphNodeRaw[],
	limit: number,
): GraphNodeRaw[] {
	const projects = sorted.filter((n) => classifyGraphNode(n) === 'project').slice(0, Math.ceil(limit * 0.3));
	const blogs = sorted.filter((n) => classifyGraphNode(n) === 'blog').slice(0, Math.ceil(limit * 0.35));
	const pickedIds = new Set<string>();
	const selected: GraphNodeRaw[] = [];

	for (const node of [...projects, ...blogs, ...sorted]) {
		if (selected.length >= limit) break;
		if (pickedIds.has(node.id)) continue;
		pickedIds.add(node.id);
		selected.push(node);
	}
	return selected;
}

function toArray<T>(value: unknown): T[] {
	return Array.isArray(value) ? (value as T[]) : [];
}

function toMiniClusterNode(node: GraphNodeRaw, degreeMap: Map<string, number>) {
	return {
		id: node.id,
		label: node.label || node.id,
		kind: classifyGraphNode(node),
		url: node.url || '/explore',
		degree: degreeMap.get(node.id) ?? 0,
		community: typeof node.community === 'number' ? node.community : 0,
	};
}

function toMiniClusterLinks(links: GraphLinkRaw[], validIds: Set<string>) {
	return links
		.filter((l) => isEligibleLink(l, validIds) && l.source !== l.target)
		.map((l) => ({ source: l.source, target: l.target }));
}

/**
 * Extracts a compact, well-connected preview cluster of posts, projects, and concepts
 * from /graph-data.json for the homepage teaser canvas.
 */
export function buildMiniGraphCluster(payload: GraphPayloadRaw, maxNodes = 26): MiniGraphCluster {
	const safeNodes = toArray<GraphNodeRaw>(payload?.nodes);
	const safeLinks = toArray<GraphLinkRaw>(payload?.links);

	const eligible = safeNodes.filter(isEligibleNode);
	const eligibleIds = new Set(eligible.map((n) => n.id));
	const degreeMap = computeNodeDegrees(safeLinks, eligibleIds);

	const scoreMap = new Map(eligible.map((node) => [node.id, scoreGraphNode(node, degreeMap)]));
	const sorted = [...eligible].sort((a, b) => (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0));

	const capped = selectBalancedClusterNodes(sorted, Math.max(0, maxNodes));
	const cappedIds = new Set(capped.map((n) => n.id));

	return {
		nodes: capped.map((node) => toMiniClusterNode(node, degreeMap)),
		links: toMiniClusterLinks(safeLinks, cappedIds),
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

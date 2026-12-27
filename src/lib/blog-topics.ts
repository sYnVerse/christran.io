export type BlogTopicId =
	| 'markets-tech'
	| 'infrastructure'
	| 'ai-engineering'
	| 'motorsport-career'
	| 'general';

export interface BlogTopicDefinition {
	id: BlogTopicId;
	navLabel: string;
	pill: string;
	heading: string;
	keywords: ReadonlySet<string>;
}

export interface BlogPostLike {
	data: {
		pubDate: Date;
		tags?: ReadonlyArray<string>;
	};
}

export interface BlogTopicSection<T extends BlogPostLike> extends Omit<BlogTopicDefinition, 'keywords'> {
	posts: T[];
}

const BLOG_TOPIC_MAP: Record<BlogTopicId, BlogTopicDefinition> = {
	'markets-tech': {
		id: 'markets-tech',
		navLabel: 'Markets & Tech',
		pill: 'MARKETS & TECH',
		heading: 'SpaceX, Tesla & Markets',
		keywords: new Set([
			'spacex',
			'ipo',
			'tesla',
			'fsd',
			'elon musk',
			'doge',
			'trading',
			'financial engineering',
			'market mechanics',
			'starlink',
			'xai',
		]),
	},
	infrastructure: {
		id: 'infrastructure',
		navLabel: 'Infrastructure',
		pill: 'INFRASTRUCTURE',
		heading: 'Home Lab & Infrastructure',
		keywords: new Set([
			'home lab',
			'self-hosted',
			'zero trust',
			'cloudflare',
			'nixos',
			'zfs',
			'plex',
			'jellyfin',
			'docker',
			'devops',
			'linux',
			'security',
			'ollama',
		]),
	},
	'ai-engineering': {
		id: 'ai-engineering',
		navLabel: 'AI & Code',
		pill: 'AI & CODE',
		heading: 'AI & Software Engineering',
		keywords: new Set([
			'ai coding',
			'vibe coding',
			'clean code',
			'graphify',
			'cursor',
			'claude code',
			'google antigravity',
			'agentic workflows',
			'software engineering',
			'developer productivity',
		]),
	},
	'motorsport-career': {
		id: 'motorsport-career',
		navLabel: 'F1 & Career',
		pill: 'F1 & CAREER',
		heading: 'Formula 1 & Career',
		keywords: new Set([
			'formula 1',
			'f1 2026',
			'f1 analysis',
			'monaco grand prix',
			'aerodynamics',
			'wgu',
			'education',
			'accelerated degree',
			'it',
		]),
	},
	general: {
		id: 'general',
		navLabel: 'Archive',
		pill: 'ARCHIVE',
		heading: 'More Articles',
		keywords: new Set(),
	},
};

export const BLOG_TOPIC_PRECEDENCE: ReadonlyArray<BlogTopicId> = [
	'markets-tech',
	'infrastructure',
	'ai-engineering',
	'motorsport-career',
];

export const BLOG_TOPIC_DISPLAY_ORDER: ReadonlyArray<BlogTopicId> = [
	'infrastructure',
	'ai-engineering',
	'markets-tech',
	'motorsport-career',
	'general',
];

export function classifyBlogTopic(tags?: ReadonlyArray<string>): BlogTopicId {
	if (!tags || tags.length === 0) return 'general';

	const normalized = tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean);
	for (const topicId of BLOG_TOPIC_PRECEDENCE) {
		const { keywords } = BLOG_TOPIC_MAP[topicId];
		if (normalized.some((tag) => keywords.has(tag))) {
			return topicId;
		}
	}

	return 'general';
}

export function groupPostsByTopic<T extends BlogPostLike>(
	posts: ReadonlyArray<T>,
): BlogTopicSection<T>[] {
	const sorted = [...posts].sort(
		(a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf(),
	);

	const buckets = new Map<BlogTopicId, T[]>();
	for (const topicId of BLOG_TOPIC_DISPLAY_ORDER) {
		buckets.set(topicId, []);
	}

	for (const post of sorted) {
		const topicId = classifyBlogTopic(post.data.tags);
		buckets.get(topicId)?.push(post);
	}

	return BLOG_TOPIC_DISPLAY_ORDER.flatMap((topicId) => {
		const topicPosts = buckets.get(topicId) ?? [];
		if (topicPosts.length === 0) return [];
		const { id, navLabel, pill, heading } = BLOG_TOPIC_MAP[topicId];
		return [{ id, navLabel, pill, heading, posts: topicPosts }];
	});
}

export function formatPostCount(count: number): string {
	return `${count} ${count === 1 ? 'Post' : 'Posts'}`;
}

export function formatLatestMonthYear(date: Date): string {
	return date.toLocaleDateString('en-US', {
		year: 'numeric',
		month: 'short',
		timeZone: 'UTC',
	});
}

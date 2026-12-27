import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'yaml';
import { blogSchema } from '../src/content/schemas';
import {
	BLOG_TOPIC_DISPLAY_ORDER,
	classifyBlogTopic,
	formatLatestMonthYear,
	formatPostCount,
	groupPostsByTopic,
} from '../src/lib/blog-topics';

function loadRealBlogPosts() {
	const blogDir = path.resolve('src/content/blog');
	return fs
		.readdirSync(blogDir)
		.filter((file) => file.endsWith('.md') || file.endsWith('.mdx'))
		.map((file) => {
			const content = fs.readFileSync(path.join(blogDir, file), 'utf-8');
			const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
			if (!match) throw new Error(`Missing frontmatter in ${file}`);
			const data = blogSchema.parse(yaml.parse(match[1]) || {});
			return { id: file.replace(/\.mdx?$/, ''), data };
		});
}

describe('blog-topics', () => {
	describe('classifyBlogTopic', () => {
		it('matches tags case-insensitively and ignores surrounding whitespace', () => {
			expect(classifyBlogTopic(['  SpaceX ', 'IPO'])).toBe('markets-tech');
			expect(classifyBlogTopic(['SELF-HOSTED', 'Cloudflare'])).toBe('infrastructure');
			expect(classifyBlogTopic(['  ai coding ', 'Cursor'])).toBe('ai-engineering');
			expect(classifyBlogTopic(['FORMULA 1', 'Aerodynamics'])).toBe('formula-1');
			expect(classifyBlogTopic(['WGU', 'Education'])).toBe('infrastructure');
		});

		it('enforces topic precedence order so SpaceX enterprise posts stay in markets-tech', () => {
			expect(classifyBlogTopic(['SpaceX', 'IPO', 'Software Engineering', 'Enterprise Tech'])).toBe(
				'markets-tech',
			);
			expect(classifyBlogTopic(['Home Lab', 'Local AI', 'Ollama', 'AI Coding'])).toBe(
				'infrastructure',
			);
			expect(classifyBlogTopic(['AI Coding', 'Formula 1'])).toBe('ai-engineering');
		});

		it('does not falsely match substrings of unrelated tags', () => {
			expect(classifyBlogTopic(['Architecture', 'Productivity'])).toBe('general');
			expect(classifyBlogTopic(['Editorial', 'History'])).toBe('general');
		});

		it('falls back to general when tags are empty, missing, or unmatched', () => {
			expect(classifyBlogTopic(undefined)).toBe('general');
			expect(classifyBlogTopic([])).toBe('general');
			expect(classifyBlogTopic(['Unmapped Tag', 'Notes'])).toBe('general');
		});
	});

	describe('groupPostsByTopic', () => {
		it('sorts posts newest-first within each section and omits empty buckets', () => {
			const sections = groupPostsByTopic([
				{ id: 'older-infra', data: { pubDate: new Date('2025-12-01'), tags: ['Home Lab'] } },
				{ id: 'newer-ai', data: { pubDate: new Date('2026-06-29'), tags: ['Graphify'] } },
				{ id: 'newer-infra', data: { pubDate: new Date('2026-07-12'), tags: ['Cloudflare'] } },
				{ id: 'older-ai', data: { pubDate: new Date('2026-06-05'), tags: ['Cursor'] } },
			]);

			expect(sections.map((section) => section.id)).toEqual(['infrastructure', 'ai-engineering']);
			expect(sections[0].posts.map((post) => post.id)).toEqual(['newer-infra', 'older-infra']);
			expect(sections[1].posts.map((post) => post.id)).toEqual(['newer-ai', 'older-ai']);
		});

		it('keeps unmatched future posts in the trailing general bucket when present', () => {
			const sections = groupPostsByTopic([
				{ id: 'future-post', data: { pubDate: new Date('2027-01-01'), tags: ['Quantum'] } },
				{ id: 'f1-post', data: { pubDate: new Date('2026-01-28'), tags: ['Formula 1'] } },
			]);

			expect(sections.map((section) => section.id)).toEqual(['formula-1', 'general']);
			expect(sections[1].heading).toBe('More Articles');
			expect(sections[1].pill).toBe('ARCHIVE');
		});

		it('assigns every real blog post in src/content/blog to its expected topic exactly once', () => {
			const posts = loadRealBlogPosts();
			const sections = groupPostsByTopic(posts);

			const totalGrouped = sections.reduce((sum, section) => sum + section.posts.length, 0);
			expect(totalGrouped).toBe(posts.length);

			const sectionOrder = sections.map((section) => section.id);
			const expectedOrder = BLOG_TOPIC_DISPLAY_ORDER.filter((id) => sectionOrder.includes(id));
			expect(sectionOrder).toEqual(expectedOrder);

			const byId = new Map(sections.map((section) => [section.id, section.posts.map((p) => p.id)]));
			expect(byId.get('markets-tech')).toContain(
				'the-telemetry-of-finance-preparing-spacex-enterprise-software-for-a-public-debut',
			);
			expect(byId.get('infrastructure')).toContain(
				'zero-ports-open-securing-home-lab-entry-points-with-cloudflare-tunnels-and-access',
			);
			expect(byId.get('infrastructure')).toContain('hosting-private-llms-on-your-home-lab');
			expect(byId.get('infrastructure')).toContain('WGU');
			expect(byId.get('ai-engineering')).toContain('graphify');
			expect(byId.get('ai-engineering')).toContain('why-i-removed-graphify-in-favor-of-agents-md');
			expect(byId.get('formula-1')).toContain('f1-2026-changes');
			expect(byId.get('formula-1')).toContain('monaco-GP');
			expect(byId.get('general')).toBeUndefined();
			expect(sections.map((section) => [section.id, section.posts.length])).toEqual([
				['infrastructure', 6],
				['ai-engineering', 4],
				['markets-tech', 6],
				['formula-1', 3],
			]);
		});
	});

	describe('formatting helpers', () => {
		it('pluralizes post counts properly', () => {
			expect(formatPostCount(0)).toBe('0 Posts');
			expect(formatPostCount(1)).toBe('1 Post');
			expect(formatPostCount(5)).toBe('5 Posts');
		});

		it('formats latest month and year in UTC without timezone drift', () => {
			expect(formatLatestMonthYear(new Date('2026-07-01T00:00:00.000Z'))).toBe('Jul 2026');
			expect(formatLatestMonthYear(new Date('2025-12-15T00:00:00.000Z'))).toBe('Dec 2025');
		});
	});
});

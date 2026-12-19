import { describe, it, expect } from 'vitest';
import {
	buildMiniGraphCluster,
	estimateReadingTime,
	formatBayAreaTime,
	parseSyntinelOutages,
	selectShowcaseProjects,
} from '../src/lib/home-helpers';

describe('home-helpers', () => {
	describe('parseSyntinelOutages', () => {
		it('summarizes operational, degraded, and down services with average latency', () => {
			const summary = parseSyntinelOutages([
				{ id: '1', title: 'Linear', status: 'up', latencyMs: 80 },
				{ id: '2', title: 'GitHub', status: 'operational', latencyMs: 120 },
				{ id: '3', title: 'Cloudflare', status: 'degraded', latencyMs: 160 },
				{ id: '4', title: 'Example API', status: 'down', latencyMs: 400 },
			]);

			expect(summary).toEqual({
				totalServices: 4,
				operationalCount: 2,
				degradedCount: 1,
				downCount: 1,
				activeIncidents: 2,
				avgLatencyMs: 190,
				incidentTitles: ['Cloudflare', 'Example API'],
			});
		});

		it('returns null for non-array payloads', () => {
			expect(parseSyntinelOutages(null)).toBeNull();
			expect(parseSyntinelOutages({ error: 'bad' })).toBeNull();
			expect(parseSyntinelOutages('offline')).toBeNull();
		});

		it('handles empty arrays and missing latency values safely', () => {
			const summary = parseSyntinelOutages([
				{ id: '1', title: 'DNS', status: 'up' },
				null,
				{ id: '2', title: 'Auth', status: 'ok', latencyMs: -5 },
			]);

			expect(summary).toEqual({
				totalServices: 2,
				operationalCount: 2,
				degradedCount: 0,
				downCount: 0,
				activeIncidents: 0,
				avgLatencyMs: null,
				incidentTitles: [],
			});
		});

		it('caps incidentTitles to 4 entries and counts unknown non-empty statuses as degraded', () => {
			const summary = parseSyntinelOutages([
				{ title: 'Svc 1', status: 'degraded' },
				{ title: 'Svc 2', status: 'maintenance' },
				{ title: 'Svc 3', status: 'partial' },
				{ title: 'Svc 4', status: 'major' },
				{ title: 'Svc 5', status: 'down' },
			]);

			expect(summary?.activeIncidents).toBe(5);
			expect(summary?.degradedCount).toBe(3);
			expect(summary?.downCount).toBe(2);
			expect(summary?.incidentTitles).toHaveLength(4);
		});
	});

	describe('formatBayAreaTime', () => {
		it('formats UTC dates in America/Los_Angeles with zone abbreviation', () => {
			// Summer UTC time -> PDT
			const summer = formatBayAreaTime(new Date('2026-07-04T19:30:45Z'));
			expect(summer.zone).toBe('PDT');
			expect(summer.time).toContain('12:30:45');
			expect(summer.time).toContain('PM');
			expect(summer.day).toContain('Jul 4');

			// Winter UTC time -> PST
			const winter = formatBayAreaTime(new Date('2026-01-15T18:05:00Z'));
			expect(winter.zone).toBe('PST');
			expect(winter.time).toContain('10:05:00');
			expect(winter.time).toContain('AM');
		});
	});

	describe('estimateReadingTime', () => {
		it('returns at least 1 minute for empty or short content', () => {
			expect(estimateReadingTime('')).toBe(1);
			expect(estimateReadingTime(undefined)).toBe(1);
			expect(estimateReadingTime('Just a few words here.')).toBe(1);
		});

		it('strips JSX/HTML tags and markdown imports before counting words', () => {
			const words = Array.from({ length: 450 }, (_, i) => `word${i}`).join(' ');
			const mdx = `import Foo from './Foo.astro';\n\n<div class="box">${words}</div>`;
			expect(estimateReadingTime(mdx, 220)).toBe(3);
		});
	});

	describe('buildMiniGraphCluster', () => {
		it('filters out system/tool nodes and prioritizes projects and blog posts', () => {
			const cluster = buildMiniGraphCluster(
				{
					nodes: [
						{ id: 'sys', label: 'tsconfig', isSystem: true },
						{ id: 'tool', label: 'gen', isTool: true },
						{ id: 'proj1', label: 'sYntinel', source_file: 'src/content/portfolio/syntinel.mdx', url: '/portfolio/syntinel/' },
						{ id: 'blog1', label: 'ZFS Guide', source_file: 'src/content/blog/zfs.mdx', url: '/blog/zfs/' },
						{ id: 'c1', label: 'Cloudflare Workers', community: 2 },
						{ id: 'c2', label: 'NixOS', community: 3 },
					],
					links: [
						{ source: 'proj1', target: 'c1' },
						{ source: 'blog1', target: 'c2' },
						{ source: 'proj1', target: 'sys' },
						{ source: 'proj1', target: 'proj1' },
					],
				},
				4,
			);

			expect(cluster.totalNodes).toBe(6);
			expect(cluster.totalLinks).toBe(4);
			expect(cluster.nodes.map((n) => n.id)).toEqual(['proj1', 'blog1', 'c1', 'c2']);
			expect(cluster.nodes[0].kind).toBe('project');
			expect(cluster.nodes[1].kind).toBe('blog');
			expect(cluster.nodes[2].kind).toBe('concept');
			expect(cluster.links).toEqual([
				{ source: 'proj1', target: 'c1' },
				{ source: 'blog1', target: 'c2' },
			]);
		});

		it('handles empty or malformed graph payloads gracefully', () => {
			const cluster = buildMiniGraphCluster({ nodes: [], links: [] });
			expect(cluster.nodes).toEqual([]);
			expect(cluster.links).toEqual([]);
			expect(cluster.totalNodes).toBe(0);
		});

		it('caps results strictly to maxNodes even when maxNodes is 1 or 0', () => {
			const payload = {
				nodes: [
					{ id: 'proj1', label: 'sYntinel', source_file: 'src/content/portfolio/syntinel.mdx', url: '/portfolio/syntinel/' },
					{ id: 'blog1', label: 'ZFS Guide', source_file: 'src/content/blog/zfs.mdx', url: '/blog/zfs/' },
					{ id: 'c1', label: 'Cloudflare Workers', community: 2 },
				],
				links: [{ source: 'proj1', target: 'blog1' }],
			};

			const one = buildMiniGraphCluster(payload, 1);
			expect(one.nodes).toHaveLength(1);
			expect(one.links).toEqual([]);

			const zero = buildMiniGraphCluster(payload, 0);
			expect(zero.nodes).toHaveLength(0);
			expect(zero.links).toEqual([]);
		});
	});

	describe('selectShowcaseProjects', () => {
		it('orders entries according to preferredSlugs and skips missing slugs', () => {
			const entries = [
				{ id: 'synx', title: 'sYnX' },
				{ id: 'homelab', title: 'Home Lab' },
				{ id: 'syntinel', title: 'sYntinel' },
				{ id: 'other', title: 'Other' },
			];

			const result = selectShowcaseProjects(entries, ['syntinel', 'missing', 'synx', 'homelab']);
			expect(result.map((item) => item.id)).toEqual(['syntinel', 'synx', 'homelab']);
		});
	});
});

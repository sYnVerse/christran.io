import { describe, it, expect } from 'vitest';
import {
  findShortestPath,
  getNeighborMap,
  filterGraphPayload,
  formatDisplayLabel,
  resolveInitialNodeId,
  type ExploreNode,
  type ExploreLink,
  type ExploreFilters,
} from '../src/lib/explore-helpers';

describe('explore-helpers', () => {
  describe('findShortestPath', () => {
    const nodes: ExploreNode[] = [
      { id: 'a', label: 'Alpha', kind: 'project' },
      { id: 'b', label: 'Beta', kind: 'concept' },
      { id: 'c', label: 'Gamma', kind: 'concept' },
      { id: 'd', label: 'Delta', kind: 'blog' },
      { id: 'e', label: 'Isolated', kind: 'concept' },
    ];

    it('finds the shortest multi-hop path over string endpoints', () => {
      const links: ExploreLink[] = [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'c' },
        { source: 'c', target: 'd' },
        { source: 'a', target: 'c' }, // shortcut: a -> c -> d
      ];

      const path = findShortestPath(nodes, links, 'a', 'd');
      expect(path).not.toBeNull();
      expect(path?.map((hop) => hop.id)).toEqual(['a', 'c', 'd']);
      expect(path?.[0].link).toBeNull();
      expect(path?.[1].link).toEqual({ source: 'a', target: 'c' });
      expect(path?.[2].link).toEqual({ source: 'c', target: 'd' });
    });

    it('finds a direct neighbor bidirectionally', () => {
      const links: ExploreLink[] = [{ source: 'b', target: 'a' }];

      const path = findShortestPath(nodes, links, 'a', 'b');
      expect(path).toHaveLength(2);
      expect(path?.map((hop) => hop.id)).toEqual(['a', 'b']);
      expect(path?.[1].link).toEqual(links[0]);
    });

    it('supports object source/target endpoints mutated by force-graph', () => {
      const links: ExploreLink[] = [
        { source: { id: 'a' }, target: { id: 'b' } },
        { source: { id: 'b' }, target: { id: 'd' } },
      ];

      const path = findShortestPath(nodes, links, 'a', 'd');
      expect(path?.map((hop) => hop.id)).toEqual(['a', 'b', 'd']);
      expect(path?.[1].link).toBe(links[0]);
      expect(path?.[2].link).toBe(links[1]);
    });

    it('returns null for disconnected nodes or missing endpoints', () => {
      const links: ExploreLink[] = [
        { source: 'a', target: 'b' },
        { source: 'c', target: 'd' },
      ];

      expect(findShortestPath(nodes, links, 'a', 'e')).toBeNull();
      expect(findShortestPath(nodes, links, 'a', 'd')).toBeNull();
      expect(findShortestPath(nodes, links, 'missing', 'a')).toBeNull();
      expect(findShortestPath(nodes, links, 'a', 'missing')).toBeNull();
      expect(findShortestPath(nodes, links, '', 'a')).toBeNull();
    });

    it('returns a single-hop path when start and end are identical', () => {
      const path = findShortestPath(nodes, [], 'a', 'a');
      expect(path).toEqual([{ id: 'a', link: null }]);
    });
  });

  describe('getNeighborMap', () => {
    it('builds bidirectional deduplicated adjacency sets and ignores self-loops', () => {
      const links: ExploreLink[] = [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' },
        { source: { id: 'a' }, target: { id: 'c' } },
        { source: 'a', target: 'a' },
        { source: 'a', target: 'c' },
      ];

      const map = getNeighborMap(links);
      expect([...(map.get('a') ?? [])].sort()).toEqual(['b', 'c']);
      expect([...(map.get('b') ?? [])]).toEqual(['a']);
      expect([...(map.get('c') ?? [])]).toEqual(['a']);
    });

    it('returns an empty map for empty links', () => {
      expect(getNeighborMap([]).size).toBe(0);
    });
  });

  describe('filterGraphPayload', () => {
    const payload = {
      nodes: [
        { id: 'proj', label: 'sYntinel', kind: 'project' as const },
        { id: 'blog', label: 'ZFS Guide', kind: 'blog' as const },
        { id: 'concept', label: 'ZFS', kind: 'concept' as const },
        { id: 'code', label: 'index.ts', kind: 'code' as const },
        { id: 'img', label: 'hero.png', kind: 'image' as const },
        { id: 'sys', label: 'tsconfig.json', kind: 'system' as const, isSystem: true },
        { id: 'tool', label: 'gen.mjs', kind: 'tool' as const, isTool: true },
        {
          id: 'legacy-blog',
          label: 'legacy.mdx',
          file_type: 'document',
          url: '/blog/legacy/',
        },
      ],
      links: [
        { source: 'proj', target: 'concept' },
        { source: 'blog', target: 'concept' },
        { source: 'proj', target: 'code' },
        { source: { id: 'concept' }, target: { id: 'sys' } },
        { source: 'img', target: 'blog' },
        { source: 'tool', target: 'code' },
        { source: 'legacy-blog', target: 'concept' },
      ],
    };

    const defaultFilters: ExploreFilters = {
      blogs: true,
      projects: true,
      concepts: true,
      code: false,
      images: false,
      system: false,
      tools: false,
    };

    it('keeps only enabled primary categories and prunes dangling links', () => {
      const result = filterGraphPayload(payload, defaultFilters);
      expect(result.nodes.map((n) => n.id)).toEqual(['proj', 'blog', 'concept', 'legacy-blog']);
      expect(result.links).toEqual([
        { source: 'proj', target: 'concept' },
        { source: 'blog', target: 'concept' },
        { source: 'legacy-blog', target: 'concept' },
      ]);
    });

    it('toggles individual layers accurately including code, images, system, and tools', () => {
      const result = filterGraphPayload(payload, {
        ...defaultFilters,
        blogs: false,
        code: true,
        tools: true,
      });

      expect(result.nodes.map((n) => n.id)).toEqual(['proj', 'concept', 'code', 'tool']);
      expect(result.links).toEqual([
        { source: 'proj', target: 'concept' },
        { source: 'proj', target: 'code' },
        { source: 'tool', target: 'code' },
      ]);
    });

    it('handles system and image toggles cleanly', () => {
      const result = filterGraphPayload(payload, {
        blogs: true,
        projects: false,
        concepts: true,
        code: false,
        images: true,
        system: true,
        tools: false,
      });

      expect(result.nodes.map((n) => n.id)).toEqual(['blog', 'concept', 'img', 'sys', 'legacy-blog']);
      expect(result.links).toEqual([
        { source: 'blog', target: 'concept' },
        { source: { id: 'concept' }, target: { id: 'sys' } },
        { source: 'img', target: 'blog' },
        { source: 'legacy-blog', target: 'concept' },
      ]);
    });
  });

  describe('resolveInitialNodeId', () => {
    const nodes: ExploreNode[] = [
      { id: 'portfolio_syntinel', label: 'sYntinel' },
      { id: 'blog_zfs', label: 'ZFS Data Integrity' },
      { id: 'ZFS Data Integrity', label: 'Other Label' },
    ];

    it('matches exact node ID first', () => {
      const params = new URLSearchParams('node=portfolio_syntinel');
      expect(resolveInitialNodeId(params, nodes)).toBe('portfolio_syntinel');

      // Exact ID match must take priority over another node's label
      const collisionParams = new URLSearchParams('node=ZFS+Data+Integrity');
      expect(resolveInitialNodeId(collisionParams, nodes)).toBe('ZFS Data Integrity');
    });

    it('falls back to case-insensitive label match', () => {
      const params = new URLSearchParams('node=syntinel');
      expect(resolveInitialNodeId(params, nodes)).toBe('portfolio_syntinel');
    });

    it('returns null when missing, empty, or unmatched', () => {
      expect(resolveInitialNodeId(new URLSearchParams(''), nodes)).toBeNull();
      expect(resolveInitialNodeId(new URLSearchParams('node=   '), nodes)).toBeNull();
      expect(resolveInitialNodeId(new URLSearchParams('node=nonexistent'), nodes)).toBeNull();
      expect(resolveInitialNodeId(new URLSearchParams('node=syntinel'), [])).toBeNull();
    });
  });

  describe('formatDisplayLabel', () => {
    it('prettifies mixed-case and lowercase hyphenated markdown slugs', () => {
      expect(formatDisplayLabel({ id: '1', label: 'monaco-GP.mdx' })).toBe('Monaco GP');
      expect(formatDisplayLabel({ id: '2', label: 'musk-leaves-DOGE.mdx' })).toBe('Musk Leaves DOGE');
      expect(formatDisplayLabel({ id: '3', label: 'WGU.mdx' })).toBe('WGU');
      expect(formatDisplayLabel({ id: '4', label: 'ai-chat.mdx' })).toBe('AI Chat');
      expect(formatDisplayLabel({ id: '5', label: 'home-lab-guide.md' })).toBe('Home Lab Guide');
    });

    it('preserves non-markdown labels and falls back to id when label is empty', () => {
      expect(formatDisplayLabel({ id: 'proj_1', label: 'sYntinel' })).toBe('sYntinel');
      expect(formatDisplayLabel({ id: 'ai-notes.mdx', label: '' })).toBe('AI Notes');
      expect(formatDisplayLabel({ id: 'spaced', label: 'My Custom Title.mdx' })).toBe('My Custom Title');
    });
  });
});

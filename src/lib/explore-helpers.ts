export type GraphNodeKind =
  | 'blog'
  | 'project'
  | 'concept'
  | 'code'
  | 'image'
  | 'system'
  | 'tool';

export interface ExploreNode {
  id: string;
  label: string;
  file_type?: string;
  source_file?: string;
  community?: number;
  communityName?: string;
  isSystem?: boolean;
  isTool?: boolean;
  url?: string;
  kind?: GraphNodeKind;
  description?: string;
  tags?: string[];
  degree?: number;
  x?: number;
  y?: number;
}

export type LinkEndpoint = string | { id: string };

export interface ExploreLink {
  source: LinkEndpoint;
  target: LinkEndpoint;
  relation?: string;
  confidence?: string;
  confidence_score?: number;
  weight?: number;
}

export interface ExploreGraphPayload<
  N extends ExploreNode = ExploreNode,
  L extends ExploreLink = ExploreLink,
> {
  nodes: N[];
  links: L[];
  directed?: boolean;
}

export interface ExploreFilters {
  blogs: boolean;
  projects: boolean;
  concepts: boolean;
  code: boolean;
  images: boolean;
  system: boolean;
  tools: boolean;
}

export interface PathHop<L extends ExploreLink = ExploreLink> {
  id: string;
  link: L | null;
}

export function getLinkEndpointId(endpoint: LinkEndpoint): string {
  if (typeof endpoint === 'object' && endpoint !== null) {
    return endpoint.id;
  }
  return endpoint;
}

const DOCUMENT_TYPES = new Set(['document', 'paper']);

function resolveDocumentKind(url?: string): GraphNodeKind {
  if (!url) return 'concept';
  if (url.includes('/blog/')) return 'blog';
  if (url.includes('/portfolio/')) return 'project';
  return 'concept';
}

export function getNodeKind(node: ExploreNode): GraphNodeKind {
  if (node.kind) return node.kind;
  if (node.isSystem) return 'system';
  if (node.isTool) return 'tool';
  if (node.file_type === 'image') return 'image';
  if (node.file_type === 'code') return 'code';
  if (DOCUMENT_TYPES.has(node.file_type ?? '')) {
    return resolveDocumentKind(node.url);
  }
  return 'concept';
}

function getDistinctEndpoints(link: ExploreLink | null | undefined): [string, string] | null {
  if (!link) return null;
  const s = getLinkEndpointId(link.source);
  if (!s) return null;
  const t = getLinkEndpointId(link.target);
  if (!t) return null;
  if (s === t) return null;
  return [s, t];
}

function addNeighbor(neighbors: Map<string, Set<string>>, from: string, to: string): void {
  let set = neighbors.get(from);
  if (!set) {
    set = new Set<string>();
    neighbors.set(from, set);
  }
  set.add(to);
}

/**
 * Builds bidirectional adjacency sets in a single O(L) pass
 * so hover/selection neighbor checks are O(1).
 */
export function getNeighborMap(links: readonly ExploreLink[]): Map<string, Set<string>> {
  const neighbors = new Map<string, Set<string>>();

  for (const link of links) {
    const pair = getDistinctEndpoints(link);
    if (!pair) continue;
    addNeighbor(neighbors, pair[0], pair[1]);
    addNeighbor(neighbors, pair[1], pair[0]);
  }

  return neighbors;
}

/**
 * BFS shortest path between two nodes in an undirected view of the graph.
 * Returns ordered hops `{ id, link }[]` or `null` if unreachable or missing.
 */
export function findShortestPath<N extends ExploreNode, L extends ExploreLink>(
  nodes: readonly N[],
  links: readonly L[],
  startId: string,
  endId: string,
): PathHop<L>[] | null {
  if (!startId || !endId) return null;

  const adj = new Map<string, Array<{ target: string; link: L }>>();
  for (const node of nodes) {
    adj.set(node.id, []);
  }

  if (!adj.has(startId) || !adj.has(endId)) return null;
  if (startId === endId) {
    return [{ id: startId, link: null }];
  }

  for (const link of links) {
    if (!link) continue;
    const s = getLinkEndpointId(link.source);
    const t = getLinkEndpointId(link.target);
    if (!s || !t || s === t) continue;

    const sAdj = adj.get(s);
    const tAdj = adj.get(t);
    if (sAdj && tAdj) {
      sAdj.push({ target: t, link });
      tAdj.push({ target: s, link });
    }
  }

  const queue: PathHop<L>[][] = [[{ id: startId, link: null }]];
  const visited = new Set<string>([startId]);
  let head = 0;

  while (head < queue.length) {
    const path = queue[head++];
    const curr = path[path.length - 1].id;

    if (curr === endId) {
      return path;
    }

    const edges = adj.get(curr);
    if (!edges) continue;

    for (const edge of edges) {
      if (!visited.has(edge.target)) {
        visited.add(edge.target);
        queue.push([...path, { id: edge.target, link: edge.link }]);
      }
    }
  }

  return null;
}

/**
 * Filters graph nodes by active category toggles and prunes dangling links.
 */
export function filterGraphPayload<N extends ExploreNode, L extends ExploreLink>(
  payload: ExploreGraphPayload<N, L>,
  filters: ExploreFilters,
): { nodes: N[]; links: L[] } {
  const safeNodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
  const safeLinks = Array.isArray(payload?.links) ? payload.links : [];

  const visibleNodes = safeNodes.filter((node) => {
    const kind = getNodeKind(node);
    switch (kind) {
      case 'system':
        return filters.system;
      case 'tool':
        return filters.tools;
      case 'code':
        return filters.code;
      case 'image':
        return filters.images;
      case 'blog':
        return filters.blogs;
      case 'project':
        return filters.projects;
      case 'concept':
      default:
        return filters.concepts;
    }
  });

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleLinks = safeLinks.filter((link) => {
    if (!link) return false;
    const s = getLinkEndpointId(link.source);
    const t = getLinkEndpointId(link.target);
    return visibleIds.has(s) && visibleIds.has(t);
  });

  return { nodes: visibleNodes, links: visibleLinks };
}

/**
 * Parses `?node=<id>` from URL search params and returns a matching node ID
 * (exact ID match first, then case-insensitive label match) or `null`.
 */
export function resolveInitialNodeId(
  searchParams: URLSearchParams,
  nodes: readonly ExploreNode[],
): string | null {
  const query = searchParams.get('node')?.trim();
  if (!query) return null;
  if (!Array.isArray(nodes) || nodes.length === 0) return null;

  const exactMatch = nodes.find((node) => node.id === query);
  if (exactMatch) return exactMatch.id;

  const lower = query.toLowerCase();
  const labelMatch = nodes.find((node) => (node.label ?? '').toLowerCase() === lower);
  return labelMatch ? labelMatch.id : null;
}

/**
 * Formats a node label for display, prettifying `.mdx`/`.md` slugs while
 * preserving existing uppercase acronyms (e.g. `monaco-GP.mdx` -> `Monaco GP`,
 * `musk-leaves-DOGE.mdx` -> `Musk Leaves DOGE`, `WGU.mdx` -> `WGU`, `ai-chat.mdx` -> `AI Chat`).
 */
export function formatDisplayLabel(node: ExploreNode): string {
  const raw = node.label || node.id;
  if (!/\.(mdx|md)$/i.test(raw)) return raw;
  const stripped = raw.replace(/\.(mdx|md)$/i, '');
  if (/^[a-zA-Z0-9-]+$/.test(stripped)) {
    return stripped
      .split('-')
      .filter((word) => word.length > 0)
      .map((word) => {
        if (/[A-Z]/.test(word)) return word;
        if (word.length <= 2) return word.toUpperCase();
        return word[0].toUpperCase() + word.slice(1);
      })
      .join(' ');
  }
  return stripped;
}

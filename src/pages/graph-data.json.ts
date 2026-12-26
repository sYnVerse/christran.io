import fs from 'node:fs';
import path from 'node:path';
import { getCollection } from 'astro:content';

export type GraphNodeKind =
  | 'blog'
  | 'project'
  | 'concept'
  | 'code'
  | 'image'
  | 'system'
  | 'tool';

interface ContentMeta {
  id: string;
  description: string;
  tags: string[];
}

interface RawGraphData {
  nodes?: any[];
  links?: any[];
  directed?: boolean;
}

interface ContentMaps {
  blogMap: Map<string, ContentMeta>;
  portfolioMap: Map<string, ContentMeta>;
}

interface ContentResolution {
  url: string;
  description?: string;
  tags?: string[];
}

const SYSTEM_SOURCE_FILES = new Set(['tsconfig.json', 'package.json']);
const DOCUMENT_FILE_TYPES = new Set(['document', 'paper']);

function loadJsonFile<T>(relativePath: string, fallback: T): T {
  try {
    const filePath = path.resolve(relativePath);
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch (error) {
    console.error(`Failed to read ${relativePath}`, error);
    return fallback;
  }
}

function buildContentMetaMap(
  entries: Array<{ id: string; data: { description: string; tags?: unknown } }>
): Map<string, ContentMeta> {
  const map = new Map<string, ContentMeta>();
  for (const entry of entries) {
    map.set(entry.id.toLowerCase(), {
      id: entry.id,
      description: entry.data.description,
      tags: Array.isArray(entry.data.tags) ? entry.data.tags.slice(0, 5) : [],
    });
  }
  return map;
}

async function loadContentMaps(): Promise<ContentMaps> {
  try {
    const [blogEntries, portfolioEntries] = await Promise.all([
      getCollection('blog'),
      getCollection('portfolio'),
    ]);
    return {
      blogMap: buildContentMetaMap(blogEntries),
      portfolioMap: buildContentMetaMap(portfolioEntries),
    };
  } catch (error) {
    console.error('Failed to load Astro content collections for graph enrichment', error);
    return {
      blogMap: new Map(),
      portfolioMap: new Map(),
    };
  }
}

function isSystemSourcePath(src: string): boolean {
  if (SYSTEM_SOURCE_FILES.has(src)) return true;
  if (src.endsWith('.d.ts')) return true;
  if (src.startsWith('.agents/')) return true;
  return src.includes('node_modules');
}

function isPackageNodeId(nodeId: string): boolean {
  if (nodeId === 'package') return true;
  return nodeId.startsWith('package_');
}

function isSystemNode(input: { src: string; nodeId: string }): boolean {
  if (isSystemSourcePath(input.src)) return true;
  return isPackageNodeId(input.nodeId);
}

interface ContentEntryInput {
  src: string;
  urlPrefix: string;
  map: Map<string, ContentMeta>;
}

function resolveContentEntry({ src, urlPrefix, map }: ContentEntryInput): ContentResolution {
  const rawSlug = path.basename(src).replace(/\.(mdx|md)$/, '');
  const meta = map.get(rawSlug.toLowerCase());
  const slug = meta ? meta.id : rawSlug.toLowerCase();
  return {
    url: `${urlPrefix}${slug}/`,
    description: meta?.description,
    tags: meta?.tags,
  };
}

function resolveNodeContent(input: { src: string; maps: ContentMaps }): ContentResolution {
  if (input.src.startsWith('src/content/blog/')) {
    return resolveContentEntry({ src: input.src, urlPrefix: '/blog/', map: input.maps.blogMap });
  }
  if (input.src.startsWith('src/content/portfolio/')) {
    return resolveContentEntry({
      src: input.src,
      urlPrefix: '/portfolio/',
      map: input.maps.portfolioMap,
    });
  }
  return { url: '' };
}

function resolveNodeKind(input: {
  isSystem: boolean;
  isTool: boolean;
  fileType: string;
  url: string;
}): GraphNodeKind {
  if (input.isSystem) return 'system';
  if (input.isTool) return 'tool';
  if (input.fileType === 'image') return 'image';
  if (input.fileType === 'code') return 'code';
  if (DOCUMENT_FILE_TYPES.has(input.fileType)) {
    if (input.url.startsWith('/blog/')) return 'blog';
    if (input.url.startsWith('/portfolio/')) return 'project';
  }
  return 'concept';
}

function processNode(
  node: any,
  maps: ContentMaps,
  labels: Record<string, string>
): Record<string, unknown> {
  const src = node.source_file || '';
  const isSystem = isSystemNode({ src, nodeId: node.id });
  const isTool = !isSystem && src.startsWith('tools/');
  const content = resolveNodeContent({ src, maps });
  const fileType = node.file_type || 'concept';
  const kind = resolveNodeKind({ isSystem, isTool, fileType, url: content.url });
  const commId = String(node.community);

  const result: Record<string, unknown> = {
    id: node.id,
    label: node.label,
    file_type: fileType,
    source_file: src,
    community: node.community,
    communityName: labels[commId] || `Community ${commId}`,
    isSystem,
    isTool,
    url: content.url,
    kind,
  };

  if (content.description !== undefined) result.description = content.description;
  if (content.tags !== undefined) result.tags = content.tags;
  return result;
}

function extractEndpointId(endpoint: any): string {
  return typeof endpoint === 'object' && endpoint !== null ? endpoint.id : endpoint;
}

function processLinks(rawLinks: any[], validNodeIds: Set<unknown>) {
  const processed = [];
  for (const link of rawLinks) {
    const source = extractEndpointId(link.source);
    const target = extractEndpointId(link.target);
    if (!validNodeIds.has(source) || !validNodeIds.has(target)) continue;
    processed.push({
      source,
      target,
      relation: link.relation || '',
      confidence: link.confidence || 'EXTRACTED',
      confidence_score: link.confidence_score || 1.0,
      weight: link.weight || 1.0,
    });
  }
  return processed;
}

export async function GET() {
  const graphData = loadJsonFile<RawGraphData>('graphify-out/graph.json', {
    nodes: [],
    links: [],
    directed: false,
  });
  const labels = loadJsonFile<Record<string, string>>('graphify-out/.graphify_labels.json', {});
  const maps = await loadContentMaps();

  const processedNodes = (graphData.nodes || []).map((node: any) =>
    processNode(node, maps, labels)
  );
  const nodeIds = new Set(processedNodes.map((n) => n.id));
  const processedLinks = processLinks(graphData.links || [], nodeIds);

  return new Response(
    JSON.stringify({
      nodes: processedNodes,
      links: processedLinks,
      directed: Boolean(graphData.directed),
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=0, must-revalidate',
      },
    }
  );
}

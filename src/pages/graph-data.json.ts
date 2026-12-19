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

export async function GET() {
  let graphData: { nodes: any[]; links: any[]; directed?: boolean } = {
    nodes: [],
    links: [],
    directed: false,
  };
  let labels: Record<string, string> = {};

  try {
    const graphPath = path.resolve('graphify-out/graph.json');
    if (fs.existsSync(graphPath)) {
      const content = fs.readFileSync(graphPath, 'utf-8');
      graphData = JSON.parse(content);
    }
  } catch (error) {
    console.error('Failed to read graph.json', error);
  }

  try {
    const labelsPath = path.resolve('graphify-out/.graphify_labels.json');
    if (fs.existsSync(labelsPath)) {
      const content = fs.readFileSync(labelsPath, 'utf-8');
      labels = JSON.parse(content);
    }
  } catch (error) {
    console.error('Failed to read .graphify_labels.json', error);
  }

  const blogMap = new Map<string, ContentMeta>();
  const portfolioMap = new Map<string, ContentMeta>();

  try {
    const [blogEntries, portfolioEntries] = await Promise.all([
      getCollection('blog'),
      getCollection('portfolio'),
    ]);

    for (const entry of blogEntries) {
      blogMap.set(entry.id.toLowerCase(), {
        id: entry.id,
        description: entry.data.description,
        tags: Array.isArray(entry.data.tags) ? entry.data.tags.slice(0, 5) : [],
      });
    }

    for (const entry of portfolioEntries) {
      portfolioMap.set(entry.id.toLowerCase(), {
        id: entry.id,
        description: entry.data.description,
        tags: Array.isArray(entry.data.tags) ? entry.data.tags.slice(0, 5) : [],
      });
    }
  } catch (error) {
    console.error('Failed to load Astro content collections for graph enrichment', error);
  }

  // Optimize and process nodes
  const processedNodes = (graphData.nodes || []).map((node: any) => {
    const src = node.source_file || '';

    // Determine category / flags
    let isSystem = false;
    let isTool = false;
    let url = '';
    let description: string | undefined;
    let tags: string[] | undefined;

    if (
      src.endsWith('.d.ts') ||
      src === 'tsconfig.json' ||
      src === 'package.json' ||
      src.startsWith('.agents/') ||
      node.id === 'package' ||
      node.id.startsWith('package_') ||
      src.includes('node_modules')
    ) {
      isSystem = true;
    } else if (src.startsWith('tools/')) {
      isTool = true;
    }

    // Map content source file to a public URL and attach real metadata
    if (src.startsWith('src/content/blog/')) {
      const basename = path.basename(src);
      const rawSlug = basename.replace(/\.(mdx|md)$/, '');
      const meta = blogMap.get(rawSlug.toLowerCase());
      url = `/blog/${meta ? meta.id : rawSlug.toLowerCase()}/`;
      if (meta) {
        description = meta.description;
        tags = meta.tags;
      }
    } else if (src.startsWith('src/content/portfolio/')) {
      const basename = path.basename(src);
      const rawSlug = basename.replace(/\.(mdx|md)$/, '');
      const meta = portfolioMap.get(rawSlug.toLowerCase());
      url = `/portfolio/${meta ? meta.id : rawSlug.toLowerCase()}/`;
      if (meta) {
        description = meta.description;
        tags = meta.tags;
      }
    }

    const fileType = node.file_type || 'concept';
    let kind: GraphNodeKind = 'concept';
    if (isSystem) {
      kind = 'system';
    } else if (isTool) {
      kind = 'tool';
    } else if (fileType === 'image') {
      kind = 'image';
    } else if (fileType === 'code') {
      kind = 'code';
    } else if ((fileType === 'document' || fileType === 'paper') && url.startsWith('/blog/')) {
      kind = 'blog';
    } else if ((fileType === 'document' || fileType === 'paper') && url.startsWith('/portfolio/')) {
      kind = 'project';
    } else {
      kind = 'concept';
    }

    const commId = String(node.community);
    const commName = labels[commId] || `Community ${commId}`;

    const result: Record<string, unknown> = {
      id: node.id,
      label: node.label,
      file_type: fileType,
      source_file: src,
      community: node.community,
      communityName: commName,
      isSystem,
      isTool,
      url,
      kind,
    };

    if (description !== undefined) {
      result.description = description;
    }
    if (tags !== undefined) {
      result.tags = tags;
    }

    return result;
  });

  // Make sure we only return valid links
  const nodeIds = new Set(processedNodes.map((n) => n.id));
  const processedLinks = (graphData.links || [])
    .filter((link: any) => {
      const sourceId = typeof link.source === 'object' ? link.source.id : link.source;
      const targetId = typeof link.target === 'object' ? link.target.id : link.target;
      return nodeIds.has(sourceId) && nodeIds.has(targetId);
    })
    .map((link: any) => {
      const sourceId = typeof link.source === 'object' ? link.source.id : link.source;
      const targetId = typeof link.target === 'object' ? link.target.id : link.target;
      return {
        source: sourceId,
        target: targetId,
        relation: link.relation || '',
        confidence: link.confidence || 'EXTRACTED',
        confidence_score: link.confidence_score || 1.0,
        weight: link.weight || 1.0,
      };
    });

  return new Response(
    JSON.stringify({
      nodes: processedNodes,
      links: processedLinks,
      directed: graphData.directed || false,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=0, must-revalidate',
      },
    }
  );
}

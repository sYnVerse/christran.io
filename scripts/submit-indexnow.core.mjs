export const INDEXNOW_MAX_URLS_PER_BATCH = 10_000;
export const INDEXNOW_KEY_PATTERN = /^[a-zA-Z0-9-]{8,128}$/;

const NAMED_XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * Validate a key against the IndexNow specification.
 * @param {string} key
 * @returns {boolean}
 */
export function isValidIndexNowKey(key) {
  return typeof key === 'string' && INDEXNOW_KEY_PATTERN.test(key);
}

/**
 * Resolve the canonical public URL for the IndexNow key verification file.
 * @param {string} siteUrl
 * @param {string} key
 * @returns {string}
 */
export function resolveKeyLocation(siteUrl, key) {
  if (!isValidIndexNowKey(key)) {
    throw new Error('Invalid IndexNow key format.');
  }
  const normalizedBase = siteUrl.replace(/\/+$/, '');
  return `${normalizedBase}/${key}.txt`;
}

/**
 * Check whether a decoded XML numeric character reference is a valid Unicode code point.
 * @param {number} codePoint
 * @returns {boolean}
 */
function isValidCodePoint(codePoint) {
  return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff;
}

/**
 * Decode standard XML character entities in a single pass.
 * @param {string} raw
 * @returns {string}
 */
export function unescapeXmlEntities(raw) {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    if (entity in NAMED_XML_ENTITIES) {
      return NAMED_XML_ENTITIES[/** @type {keyof typeof NAMED_XML_ENTITIES} */ (entity)];
    }
    const isHex = entity.startsWith('#x');
    const digits = isHex ? entity.slice(2) : entity.slice(1);
    const codePoint = Number.parseInt(digits, isHex ? 16 : 10);
    return isValidCodePoint(codePoint) ? String.fromCodePoint(codePoint) : match;
  });
}

/**
 * Strip XML comments before scanning tags.
 * @param {string} xml
 * @returns {string}
 */
function stripXmlComments(xml) {
  let result = '';
  let cursor = 0;

  while (cursor < xml.length) {
    const start = xml.indexOf('<!--', cursor);
    if (start === -1) {
      result += xml.slice(cursor);
      break;
    }
    result += xml.slice(cursor, start);
    const end = xml.indexOf('-->', start + 4);
    if (end === -1) {
      break;
    }
    cursor = end + 3;
  }

  return result;
}

/**
 * Clean a raw `<loc>` element body (handling CDATA without entity unescaping).
 * @param {string} rawLoc
 * @returns {string}
 */
function normalizeLocText(rawLoc) {
  const trimmed = rawLoc.trim();
  if (trimmed.startsWith('<![CDATA[') && trimmed.endsWith(']]>')) {
    return trimmed.slice(9, -3).trim();
  }
  return unescapeXmlEntities(trimmed).trim();
}

/**
 * Check whether an opening tag match is bounded by whitespace or `>`.
 * @param {string} xml
 * @param {number} afterNameIndex
 * @returns {boolean}
 */
function hasTagBoundary(xml, afterNameIndex) {
  const nextChar = xml[afterNameIndex];
  return nextChar === '>' || nextChar === '/' || (nextChar !== undefined && /\s/.test(nextChar));
}

/**
 * Locate the next exact element span starting at `cursor`.
 * @param {string} lowerXml
 * @param {string} openToken
 * @param {string} closeToken
 * @param {number} cursor
 * @returns {{ bodyStart: number, bodyEnd: number, nextCursor: number } | null}
 */
function findNextElementSpan(lowerXml, openToken, closeToken, cursor) {
  const start = lowerXml.indexOf(openToken, cursor);
  if (start === -1) {
    return null;
  }
  const afterName = start + openToken.length;
  if (!hasTagBoundary(lowerXml, afterName)) {
    return { bodyStart: -1, bodyEnd: -1, nextCursor: afterName };
  }
  const openEnd = lowerXml.indexOf('>', afterName);
  if (openEnd === -1) {
    return null;
  }
  if (lowerXml[openEnd - 1] === '/') {
    return { bodyStart: -1, bodyEnd: -1, nextCursor: openEnd + 1 };
  }
  const closeStart = lowerXml.indexOf(closeToken, openEnd + 1);
  if (closeStart === -1) {
    return null;
  }
  return {
    bodyStart: openEnd + 1,
    bodyEnd: closeStart,
    nextCursor: closeStart + closeToken.length,
  };
}

/**
 * Extract raw inner text of exact (non-namespaced) XML elements using linear scanning.
 * @param {string} xml
 * @param {string} tagName
 * @returns {string[]}
 */
function extractTagBodies(xml, tagName) {
  const lowerXml = xml.toLowerCase();
  const openToken = `<${tagName.toLowerCase()}`;
  const closeToken = `</${tagName.toLowerCase()}>`;
  const bodies = [];
  let span = findNextElementSpan(lowerXml, openToken, closeToken, 0);

  while (span !== null) {
    if (span.bodyStart !== -1) {
      bodies.push(xml.slice(span.bodyStart, span.bodyEnd));
    }
    span = findNextElementSpan(lowerXml, openToken, closeToken, span.nextCursor);
  }

  return bodies;
}

/**
 * Check if the XML contains an exact opening tag for the given element name.
 * @param {string} xml
 * @param {string} tagName
 * @returns {boolean}
 */
function hasOpeningTag(xml, tagName) {
  const lowerXml = xml.toLowerCase();
  const token = `<${tagName.toLowerCase()}`;
  let cursor = 0;

  while (cursor < lowerXml.length) {
    const idx = lowerXml.indexOf(token, cursor);
    if (idx === -1) {
      return false;
    }
    if (hasTagBoundary(lowerXml, idx + token.length)) {
      return true;
    }
    cursor = idx + token.length;
  }

  return false;
}

/**
 * Extract trimmed, entity-unescaped `<loc>` values from parent XML blocks.
 * @param {string} xml
 * @param {string} blockTag
 * @returns {string[]}
 */
function extractBlockLocs(xml, blockTag) {
  return extractTagBodies(xml, blockTag)
    .flatMap((block) => extractTagBodies(block, 'loc'))
    .map(normalizeLocText)
    .filter(Boolean);
}

/**
 * Parse a sitemap XML document (either `<sitemapindex>` or `<urlset>`).
 * @param {string} xml
 * @returns {{ type: 'sitemapindex' | 'urlset' | 'unknown', locs: string[] }}
 */
export function parseSitemapXml(xml) {
  const sanitized = stripXmlComments(xml);

  if (hasOpeningTag(sanitized, 'sitemapindex')) {
    return {
      type: 'sitemapindex',
      locs: extractBlockLocs(sanitized, 'sitemap'),
    };
  }

  if (hasOpeningTag(sanitized, 'urlset')) {
    return {
      type: 'urlset',
      locs: extractBlockLocs(sanitized, 'url'),
    };
  }

  return { type: 'unknown', locs: [] };
}

/**
 * Check whether a parsed URL is an unauthenticated HTTPS URL on the target host.
 * @param {URL} parsed
 * @param {string} targetHost
 * @returns {boolean}
 */
function isAllowedUrl(parsed, targetHost) {
  if (parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.hostname.toLowerCase() !== targetHost) {
    return false;
  }
  return !parsed.username && !parsed.password;
}

/**
 * Try parsing a raw URL string, returning null for empty or malformed values.
 * @param {unknown} raw
 * @returns {URL | null}
 */
function tryParseUrl(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return null;
  }
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

/**
 * Keep only valid HTTPS URLs matching the expected host and deduplicate preserving order.
 * @param {string[]} urls
 * @param {string} expectedHost
 * @returns {string[]}
 */
export function filterAndDeduplicateUrls(urls, expectedHost) {
  const targetHost = expectedHost.trim().toLowerCase();
  const validUrls = urls
    .map(tryParseUrl)
    .filter((parsed) => parsed !== null && isAllowedUrl(parsed, targetHost))
    .map((parsed) => parsed.href);

  return [...new Set(validUrls)];
}

/**
 * Split an array into contiguous chunks of at most `chunkSize` items.
 * @template T
 * @param {T[]} items
 * @param {number} chunkSize
 * @returns {T[][]}
 */
export function chunkArray(items, chunkSize) {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new Error(`Invalid chunk size: ${chunkSize}`);
  }
  const chunks = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Build a single IndexNow submission payload object.
 * @param {{ host: string, key: string, keyLocation: string, urlList: string[] }} params
 * @returns {{ host: string, key: string, keyLocation: string, urlList: string[] }}
 */
export function buildIndexNowPayload({ host, key, keyLocation, urlList }) {
  if (!isValidIndexNowKey(key)) {
    throw new Error('Invalid IndexNow key format.');
  }
  if (!host || typeof host !== 'string') {
    throw new Error('Missing IndexNow host.');
  }
  if (!keyLocation || typeof keyLocation !== 'string') {
    throw new Error('Missing IndexNow keyLocation.');
  }
  return {
    host,
    key,
    keyLocation,
    urlList,
  };
}

/**
 * Filter, deduplicate, and batch URLs into IndexNow submission payloads.
 * @param {{
 *   host: string,
 *   key: string,
 *   keyLocation: string,
 *   urls: string[],
 *   batchSize?: number,
 * }} params
 * @returns {Array<{ host: string, key: string, keyLocation: string, urlList: string[] }>}
 */
export function buildIndexNowBatches({
  host,
  key,
  keyLocation,
  urls,
  batchSize = INDEXNOW_MAX_URLS_PER_BATCH,
}) {
  const validUrls = filterAndDeduplicateUrls(urls, host);
  const chunks = chunkArray(validUrls, batchSize);
  return chunks.map((urlList) =>
    buildIndexNowPayload({ host, key, keyLocation, urlList }),
  );
}

/** @type {Record<string, 'dryRun' | 'strict'>} */
const BOOLEAN_FLAGS = {
  '--dry-run': 'dryRun',
  '--strict': 'strict',
};

/** @type {Record<string, 'dir' | 'sitemapUrl' | 'key'>} */
const VALUE_FLAGS = {
  '--dir': 'dir',
  '--sitemap': 'sitemapUrl',
  '--key': 'key',
};

/**
 * Split an `--flag=value` token into flag name and inline value.
 * @param {string} arg
 * @returns {{ flag: string, inlineValue: string | null }}
 */
function splitCliFlag(arg) {
  const eqIndex = arg.indexOf('=');
  if (eqIndex === -1) {
    return { flag: arg, inlineValue: null };
  }
  return {
    flag: arg.slice(0, eqIndex),
    inlineValue: arg.slice(eqIndex + 1),
  };
}

/**
 * Read a required value for a CLI option flag from inline syntax or the next arg.
 * @param {string[]} argv
 * @param {number} index
 * @param {string} flag
 * @param {string | null} inlineValue
 * @returns {{ value: string, advance: number }}
 */
function readOptionValue(argv, index, flag, inlineValue) {
  const value = inlineValue ?? argv[index + 1];
  const isMissingNext = inlineValue === null && Boolean(value?.startsWith('--'));
  if (!value || isMissingNext) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value, advance: inlineValue === null ? 1 : 0 };
}

/**
 * Parse CLI arguments for `scripts/submit-indexnow.mjs`.
 * @param {string[]} argv
 * @returns {{
 *   dir: string | null,
 *   sitemapUrl: string | null,
 *   key: string | null,
 *   dryRun: boolean,
 *   strict: boolean,
 * }}
 */
export function parseCliArgs(argv) {
  const options = {
    dir: null,
    sitemapUrl: null,
    key: null,
    dryRun: false,
    strict: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const { flag, inlineValue } = splitCliFlag(argv[i]);
    if (inlineValue === null && flag in BOOLEAN_FLAGS) {
      options[BOOLEAN_FLAGS[flag]] = true;
      continue;
    }
    if (flag in VALUE_FLAGS) {
      const { value, advance } = readOptionValue(argv, i, flag, inlineValue);
      options[VALUE_FLAGS[flag]] = value;
      i += advance;
      continue;
    }
    throw new Error(`Unknown argument: ${argv[i]}`);
  }

  return options;
}

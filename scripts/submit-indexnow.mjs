import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildIndexNowBatches,
  filterAndDeduplicateUrls,
  isValidIndexNowKey,
  parseCliArgs,
  parseSitemapXml,
  resolveKeyLocation,
} from './submit-indexnow.core.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const CONFIG_PATH = path.join(REPO_ROOT, 'indexnow.config.json');

const FETCH_TIMEOUT_MS = 15_000;
const SUBMIT_TIMEOUT_MS = 30_000;
const KEY_VERIFY_MAX_WAIT_MS = 180_000;
const KEY_VERIFY_INITIAL_DELAY_MS = 5_000;
const KEY_VERIFY_BACKOFF_FACTOR = 1.5;
const KEY_VERIFY_MAX_DELAY_MS = 20_000;
const SAMPLE_URL_LIMIT = 5;
const ERROR_SNIPPET_LIMIT = 300;

class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Load and validate `indexnow.config.json`.
 * @returns {Promise<{
 *   host: string,
 *   siteUrl: string,
 *   key: string,
 *   sitemapPath: string,
 *   endpoint: string,
 * }>}
 */
async function loadConfig() {
  const raw = await fs.readFile(CONFIG_PATH, 'utf-8');
  const config = JSON.parse(raw);

  for (const field of ['host', 'siteUrl', 'key', 'sitemapPath', 'endpoint']) {
    if (typeof config[field] !== 'string' || !config[field].trim()) {
      throw new ConfigError(`indexnow.config.json is missing required field "${field}".`);
    }
  }

  return config;
}

/**
 * Delay execution for the specified duration.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Fetch a URL as text with a timeout.
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
  return fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent': 'christran-io-indexnow/1.0',
    },
  });
}

/**
 * Verify that a URL belongs to the configured HTTPS host.
 * @param {string} url
 * @param {string} expectedHost
 * @returns {URL | null}
 */
function parseSameHostHttpsUrl(url, expectedHost) {
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === expectedHost.toLowerCase()
    ) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolve a child sitemap `<loc>` URL to a safe local file path within `baseDir`.
 * @param {string} baseDir
 * @param {string} loc
 * @param {string} expectedHost
 * @returns {string | null}
 */
function resolveLocalChildPath(baseDir, loc, expectedHost) {
  const parsed = parseSameHostHttpsUrl(loc, expectedHost);
  if (!parsed) {
    console.warn(`Skipping out-of-host child sitemap reference: ${loc}`);
    return null;
  }
  const fileName = path.basename(parsed.pathname);
  if (!fileName || !fileName.endsWith('.xml')) {
    console.warn(`Skipping non-XML child sitemap reference: ${loc}`);
    return null;
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);
  if (!resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    console.warn(`Skipping unsafe child sitemap path: ${loc}`);
    return null;
  }
  return resolvedTarget;
}

/**
 * Find the entry sitemap XML file inside a local build directory.
 * @param {string} dir
 * @param {string} preferredName
 * @returns {Promise<string>}
 */
async function findLocalSitemapEntry(dir, preferredName) {
  const candidates = [preferredName, 'sitemap.xml', 'sitemap-0.xml'];
  for (const name of candidates) {
    const candidatePath = path.join(dir, name);
    try {
      const stat = await fs.stat(candidatePath);
      if (stat.isFile()) {
        return candidatePath;
      }
    } catch {
      // Try next candidate
    }
  }
  throw new ConfigError(`No sitemap XML file found in ${dir} (checked: ${candidates.join(', ')}).`);
}

/**
 * Collect URLs recursively from local built sitemap XML files.
 * @param {string} dir
 * @param {{ host: string, sitemapPath: string }} config
 * @returns {Promise<string[]>}
 */
async function collectUrlsFromLocalDir(dir, config) {
  const resolvedDir = path.resolve(dir);
  const entryPath = await findLocalSitemapEntry(resolvedDir, config.sitemapPath);
  const visited = new Set();
  const collected = [];

  /** @param {string} filePath */
  async function readSitemapFile(filePath) {
    if (visited.has(filePath)) {
      return;
    }
    visited.add(filePath);
    const xml = await fs.readFile(filePath, 'utf-8');
    const parsed = parseSitemapXml(xml);

    if (parsed.type === 'sitemapindex') {
      for (const childLoc of parsed.locs) {
        const childPath = resolveLocalChildPath(resolvedDir, childLoc, config.host);
        if (childPath) {
          await readSitemapFile(childPath);
        }
      }
      return;
    }

    if (parsed.type === 'urlset') {
      collected.push(...parsed.locs);
      return;
    }

    throw new ConfigError(`Unrecognized sitemap XML format in ${filePath}.`);
  }

  await readSitemapFile(entryPath);
  return filterAndDeduplicateUrls(collected, config.host);
}

/**
 * Collect URLs recursively from a live sitemap index or urlset URL.
 * @param {string} entryUrl
 * @param {string} expectedHost
 * @returns {Promise<string[]>}
 */
async function collectUrlsFromLiveSite(entryUrl, expectedHost) {
  const visited = new Set();
  const collected = [];

  /** @param {string} sitemapUrl */
  async function fetchSitemap(sitemapUrl) {
    if (visited.has(sitemapUrl)) {
      return;
    }
    visited.add(sitemapUrl);
    const response = await fetchWithTimeout(sitemapUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch sitemap ${sitemapUrl}: HTTP ${response.status}`);
    }
    const xml = await response.text();
    const parsed = parseSitemapXml(xml);

    if (parsed.type === 'sitemapindex') {
      for (const childLoc of parsed.locs) {
        const childUrl = parseSameHostHttpsUrl(childLoc, expectedHost);
        if (childUrl) {
          await fetchSitemap(childUrl.href);
        } else {
          console.warn(`Skipping out-of-host child sitemap URL: ${childLoc}`);
        }
      }
      return;
    }

    if (parsed.type === 'urlset') {
      collected.push(...parsed.locs);
      return;
    }

    throw new Error(`Unrecognized sitemap XML format at ${sitemapUrl}.`);
  }

  await fetchSitemap(entryUrl);
  return filterAndDeduplicateUrls(collected, expectedHost);
}

/**
 * Check the live key verification file once.
 * @param {string} keyLocation
 * @param {string} expectedKey
 * @returns {Promise<{ ok: boolean, detail: string }>}
 */
async function checkKeyFileOnce(keyLocation, expectedKey) {
  try {
    const response = await fetchWithTimeout(keyLocation);
    if (response.status !== 200) {
      return { ok: false, detail: `HTTP ${response.status}` };
    }
    const body = (await response.text()).trim();
    if (body !== expectedKey) {
      return { ok: false, detail: 'response body did not match expected key' };
    }
    return { ok: true, detail: 'HTTP 200 and key matched' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: message };
  }
}

/**
 * Wait for the live IndexNow key file to return HTTP 200 with the expected key.
 * @param {string} keyLocation
 * @param {string} expectedKey
 * @returns {Promise<void>}
 */
async function verifyKeyFileWithRetry(keyLocation, expectedKey) {
  const startTime = Date.now();
  let delayMs = KEY_VERIFY_INITIAL_DELAY_MS;
  let attempt = 1;

  while (true) {
    const result = await checkKeyFileOnce(keyLocation, expectedKey);
    if (result.ok) {
      console.log(`Verified IndexNow key file at ${keyLocation} (attempt ${attempt}).`);
      return;
    }

    const elapsedMs = Date.now() - startTime;
    const remainingMs = KEY_VERIFY_MAX_WAIT_MS - elapsedMs;
    if (remainingMs <= 0) {
      throw new Error(
        `Timed out verifying ${keyLocation} after ${attempt} attempts (${result.detail}).`,
      );
    }

    const waitMs = Math.min(delayMs, remainingMs);
    console.log(
      `Key file not ready at ${keyLocation} (${result.detail}); retrying in ${Math.round(waitMs / 1000)}s...`,
    );
    await sleep(waitMs);
    delayMs = Math.min(Math.round(delayMs * KEY_VERIFY_BACKOFF_FACTOR), KEY_VERIFY_MAX_DELAY_MS);
    attempt += 1;
  }
}

/**
 * Submit a single batch payload to the IndexNow API.
 * @param {string} endpoint
 * @param {{ host: string, key: string, keyLocation: string, urlList: string[] }} payload
 * @param {number} batchIndex
 * @param {number} totalBatches
 * @returns {Promise<void>}
 */
async function submitBatch(endpoint, payload, batchIndex, totalBatches) {
  const response = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(payload),
  });

  if (response.status === 200 || response.status === 202) {
    console.log(
      `IndexNow batch ${batchIndex}/${totalBatches} succeeded: HTTP ${response.status} (${payload.urlList.length} URLs submitted).`,
    );
    return;
  }

  const responseText = (await response.text()).trim().slice(0, ERROR_SNIPPET_LIMIT);
  const detail = responseText ? ` - ${responseText}` : '';
  throw new Error(
    `IndexNow batch ${batchIndex}/${totalBatches} failed: HTTP ${response.status} (${payload.urlList.length} URLs)${detail}`,
  );
}

/**
 * Print a dry-run preview without calling the IndexNow API.
 * @param {{ host: string, endpoint: string }} config
 * @param {string} keyLocation
 * @param {string[]} urls
 * @param {Array<{ host: string, key: string, keyLocation: string, urlList: string[] }>} batches
 */
function printDryRunPreview(config, keyLocation, urls, batches) {
  const firstBatch = batches[0];
  const samplePayload = firstBatch
    ? {
        ...firstBatch,
        urlList: firstBatch.urlList.slice(0, SAMPLE_URL_LIMIT),
      }
    : null;

  console.log('IndexNow dry run');
  console.log(`Host: ${config.host}`);
  console.log(`Endpoint: ${config.endpoint}`);
  console.log(`Key location: ${keyLocation}`);
  console.log(`URL count: ${urls.length}`);
  console.log(`Batch count: ${batches.length}`);
  if (samplePayload) {
    console.log('Sample payload:');
    console.log(JSON.stringify(samplePayload, null, 2));
    if (firstBatch.urlList.length > SAMPLE_URL_LIMIT) {
      console.log(`...and ${firstBatch.urlList.length - SAMPLE_URL_LIMIT} more URL(s) in batch 1.`);
    }
  }
}

/**
 * Report a runtime failure according to `--strict`.
 * @param {unknown} error
 * @param {boolean} strict
 */
function handleRuntimeFailure(error, strict) {
  const message = error instanceof Error ? error.message : String(error);
  if (strict) {
    console.error(`IndexNow submission failed: ${message}`);
    process.exitCode = 1;
    return;
  }
  console.warn(`IndexNow submission skipped/failed (non-strict mode): ${message}`);
}

/**
 * Resolve validated CLI options, config, key, keyLocation, and sitemap URL.
 * @param {string[]} argv
 */
async function resolveRuntimeContext(argv) {
  const options = parseCliArgs(argv);
  const config = await loadConfig();
  const key = options.key ?? process.env.INDEXNOW_KEY ?? config.key;

  if (!isValidIndexNowKey(key)) {
    throw new ConfigError('Resolved IndexNow key does not match ^[a-zA-Z0-9-]{8,128}$.');
  }

  const keyLocation = resolveKeyLocation(config.siteUrl, key);
  const baseSiteUrl = config.siteUrl.replace(/\/+$/, '');
  const cleanSitemapPath = config.sitemapPath.replace(/^\/+/, '');
  const sitemapUrl = options.sitemapUrl ?? `${baseSiteUrl}/${cleanSitemapPath}`;

  return { options, config, key, keyLocation, sitemapUrl };
}

/**
 * Submit all prepared IndexNow batches sequentially.
 * @param {string} endpoint
 * @param {Array<{ host: string, key: string, keyLocation: string, urlList: string[] }>} batches
 */
async function submitAllBatches(endpoint, batches) {
  if (batches.length === 0) {
    throw new Error('No valid HTTPS URLs found to submit to IndexNow.');
  }
  for (let i = 0; i < batches.length; i += 1) {
    await submitBatch(endpoint, batches[i], i + 1, batches.length);
  }
}

/**
 * Identify errors caused by invalid configuration or CLI usage.
 * @param {unknown} error
 * @returns {boolean}
 */
function isConfigurationError(error) {
  if (error instanceof ConfigError) {
    return true;
  }
  if (!(error instanceof Error)) {
    return false;
  }
  return error.message.startsWith('Unknown argument:') || error.message.startsWith('Missing value for ');
}

/**
 * Execute the IndexNow submission CLI.
 * @param {string[]} argv
 * @returns {Promise<void>}
 */
async function main(argv) {
  const { options, config, key, keyLocation, sitemapUrl } = await resolveRuntimeContext(argv);

  if (!options.dir && !options.dryRun) {
    await verifyKeyFileWithRetry(keyLocation, key);
  }

  const urls = options.dir
    ? await collectUrlsFromLocalDir(options.dir, config)
    : await collectUrlsFromLiveSite(sitemapUrl, config.host);

  const batches = buildIndexNowBatches({ host: config.host, key, keyLocation, urls });

  if (options.dryRun) {
    printDryRunPreview(config, keyLocation, urls, batches);
    return;
  }

  await submitAllBatches(config.endpoint, batches);
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const strict = process.argv.slice(2).includes('--strict');
  main(process.argv.slice(2)).catch((error) => {
    if (isConfigurationError(error)) {
      console.error(`Configuration error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
      return;
    }
    handleRuntimeFailure(error, strict);
  });
}

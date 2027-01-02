import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  INDEXNOW_KEY_PATTERN,
  INDEXNOW_MAX_URLS_PER_BATCH,
  buildIndexNowBatches,
  buildIndexNowPayload,
  chunkArray,
  filterAndDeduplicateUrls,
  isValidIndexNowKey,
  parseCliArgs,
  parseSitemapXml,
  resolveKeyLocation,
  unescapeXmlEntities,
} from '../scripts/submit-indexnow.core.mjs';

const TEST_HOST = 'christran.io';
const TEST_SITE_URL = 'https://christran.io';
const TEST_KEY = '0123456789abcdef0123456789abcdef';
const TEST_KEY_LOCATION = `${TEST_SITE_URL}/${TEST_KEY}.txt`;

describe('IndexNow key configuration and static verification file', () => {
  it('commits a valid key in indexnow.config.json matching public/<key>.txt', () => {
    const configPath = path.resolve('indexnow.config.json');
    expect(fs.existsSync(configPath)).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    expect(config.host).toBe(TEST_HOST);
    expect(config.siteUrl).toBe(TEST_SITE_URL);
    expect(config.endpoint).toBe('https://api.indexnow.org/indexnow');
    expect(config.sitemapPath).toBe('sitemap-index.xml');
    expect(config.key).toMatch(/^[a-f0-9]{32}$/);
    expect(config.key).toMatch(INDEXNOW_KEY_PATTERN);
    expect(isValidIndexNowKey(config.key)).toBe(true);

    const keyFilePath = path.resolve('public', `${config.key}.txt`);
    expect(fs.existsSync(keyFilePath)).toBe(true);

    const keyFileContent = fs.readFileSync(keyFilePath, 'utf-8');
    expect(keyFileContent).toBe(config.key);
    expect(keyFileContent.trim()).toBe(config.key);
  });

  it('does not exclude key verification text files in public/.assetsignore', () => {
    const ignoreLines = fs
      .readFileSync(path.resolve('public/.assetsignore'), 'utf-8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    expect(ignoreLines).not.toContain('*.txt');
    const config = JSON.parse(fs.readFileSync(path.resolve('indexnow.config.json'), 'utf-8'));
    expect(ignoreLines).not.toContain(`${config.key}.txt`);
  });

  it('validates IndexNow key format boundaries', () => {
    expect(isValidIndexNowKey('a'.repeat(8))).toBe(true);
    expect(isValidIndexNowKey('a-B-0-9-'.repeat(16))).toBe(true);
    expect(isValidIndexNowKey('a'.repeat(7))).toBe(false);
    expect(isValidIndexNowKey('a'.repeat(129))).toBe(false);
    expect(isValidIndexNowKey('invalid_key_chars!')).toBe(false);
  });

  it('resolves keyLocation without double slashes', () => {
    expect(resolveKeyLocation('https://christran.io///', TEST_KEY)).toBe(TEST_KEY_LOCATION);
    expect(() => resolveKeyLocation(TEST_SITE_URL, 'short')).toThrow('Invalid IndexNow key format.');
  });
});

describe('parseSitemapXml', () => {
  it('parses sitemapindex XML with whitespace, comments, and entities', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <!-- <urlset><url><loc>https://christran.io/ignored/</loc></url></urlset> -->
      <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <sitemap>
          <loc>
            https://christran.io/sitemap-0.xml?v=1&amp;lang=en
          </loc>
        </sitemap>
        <sitemap>
          <loc>https://christran.io/sitemap-1.xml</loc>
        </sitemap>
      </sitemapindex>`;

    expect(parseSitemapXml(xml)).toEqual({
      type: 'sitemapindex',
      locs: [
        'https://christran.io/sitemap-0.xml?v=1&lang=en',
        'https://christran.io/sitemap-1.xml',
      ],
    });
  });

  it('parses urlset XML, unescapes entities, handles CDATA, and ignores image:loc', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
              xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
        <url>
          <loc>  https://christran.io/blog/test/?a=1&amp;b=2  </loc>
          <image:image>
            <image:loc>https://christran.io/img/cover.png</image:loc>
          </image:image>
        </url>
        <url>
          <loc><![CDATA[https://christran.io/blog/cdata/?x=1&amp;y=2]]></loc>
        </url>
        <url>
          <loc>https://christran.io/search?q=a&#39;b&#x21;</loc>
        </url>
      </urlset>`;

    expect(parseSitemapXml(xml)).toEqual({
      type: 'urlset',
      locs: [
        'https://christran.io/blog/test/?a=1&b=2',
        'https://christran.io/blog/cdata/?x=1&amp;y=2',
        "https://christran.io/search?q=a'b!",
      ],
    });
  });

  it('returns unknown for non-sitemap XML', () => {
    expect(parseSitemapXml('<html><body>not a sitemap</body></html>')).toEqual({
      type: 'unknown',
      locs: [],
    });
  });

  it('unescapes XML entities in a single pass without double-unescaping', () => {
    expect(unescapeXmlEntities('&amp;lt;&gt;&quot;&apos;&#65;&#x42;')).toBe('&lt;>"\'AB');
    expect(unescapeXmlEntities('&#99999999;')).toBe('&#99999999;');
  });
});

describe('filterAndDeduplicateUrls', () => {
  it('keeps only unique valid https://christran.io URLs', () => {
    const input = [
      'https://christran.io/',
      '  https://christran.io/blog/hello/  ',
      'https://christran.io/blog/hello/',
      'http://christran.io/insecure/',
      'https://synx.christran.io/app',
      'https://example.com/other',
      'https://user:pass@christran.io/secret',
      'not-a-valid-url',
      '   ',
      'https://christran.io/portfolio/',
    ];

    expect(filterAndDeduplicateUrls(input, TEST_HOST)).toEqual([
      'https://christran.io/',
      'https://christran.io/blog/hello/',
      'https://christran.io/portfolio/',
    ]);
  });
});

describe('IndexNow payload and batching', () => {
  it('uses 10,000 URLs as the default maximum batch size', () => {
    expect(INDEXNOW_MAX_URLS_PER_BATCH).toBe(10_000);
  });

  it('builds a valid IndexNow payload', () => {
    const payload = buildIndexNowPayload({
      host: TEST_HOST,
      key: TEST_KEY,
      keyLocation: TEST_KEY_LOCATION,
      urlList: ['https://christran.io/'],
    });

    expect(payload).toEqual({
      host: TEST_HOST,
      key: TEST_KEY,
      keyLocation: TEST_KEY_LOCATION,
      urlList: ['https://christran.io/'],
    });
  });

  it('splits URLs into batches when count exceeds batch size', () => {
    const urls = Array.from({ length: 10_002 }, (_, i) => `https://christran.io/p/${i}/`);
    urls.push('https://christran.io/p/0/');
    urls.push('https://other.example/skip');

    const batches = buildIndexNowBatches({
      host: TEST_HOST,
      key: TEST_KEY,
      keyLocation: TEST_KEY_LOCATION,
      urls,
    });

    expect(batches).toHaveLength(2);
    expect(batches[0].urlList).toHaveLength(10_000);
    expect(batches[1].urlList).toEqual([
      'https://christran.io/p/10000/',
      'https://christran.io/p/10001/',
    ]);
    expect(batches[0].keyLocation).toBe(TEST_KEY_LOCATION);
    expect(batches[1].host).toBe(TEST_HOST);
  });

  it('chunks arrays cleanly and rejects invalid chunk sizes', () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(() => chunkArray([1], 0)).toThrow('Invalid chunk size');
  });
});

describe('parseCliArgs', () => {
  it('parses supported flags and values', () => {
    expect(
      parseCliArgs(['--dir', 'out', '--dry-run', '--strict', '--key=abcdef123456']),
    ).toEqual({
      dir: 'out',
      sitemapUrl: null,
      key: 'abcdef123456',
      dryRun: true,
      strict: true,
    });
  });

  it('rejects unknown flags and missing flag values', () => {
    expect(() => parseCliArgs(['--unknown'])).toThrow('Unknown argument: --unknown');
    expect(() => parseCliArgs(['--dir'])).toThrow('Missing value for --dir');
    expect(() => parseCliArgs(['--sitemap='])).toThrow('Missing value for --sitemap');
  });
});

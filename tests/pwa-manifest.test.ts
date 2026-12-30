import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import sharp from 'sharp';

interface ManifestImageEntry {
	src: string;
	sizes: string;
	type: string;
	purpose?: string;
	form_factor?: 'wide' | 'narrow';
	label?: string;
}

interface WebManifest {
	name: string;
	short_name: string;
	description?: string;
	id: string;
	start_url: string;
	scope: string;
	display: string;
	theme_color?: string;
	background_color?: string;
	icons: ManifestImageEntry[];
	screenshots: ManifestImageEntry[];
}

const isCi = Boolean(process.env.CI);
const publicDir = path.resolve('public');
const builtAssetsDir = path.resolve('.cloudflare/output/v1/workers/default/assets');
const builtIndexPath = path.join(builtAssetsDir, 'index.html');
const hasBuiltAssets = fs.existsSync(builtIndexPath);
const MIME_TO_SHARP_FORMAT: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpeg',
	'image/webp': 'webp',
};

function readManifest(): WebManifest {
	const raw = fs.readFileSync(path.join(publicDir, 'manifest.webmanifest'), 'utf-8');
	return JSON.parse(raw) as WebManifest;
}

function parseSize(sizes: string): { width: number; height: number } {
	const match = sizes.match(/^(\d+)x(\d+)$/);
	expect(match, `invalid sizes value: ${sizes}`).toBeTruthy();
	return {
		width: Number(match![1]),
		height: Number(match![2]),
	};
}

async function assertAssetMatchesManifestEntry(rootDir: string, entry: ManifestImageEntry, label: string) {
	expect(entry.src.startsWith('/'), `${label} src must be root-relative: ${entry.src}`).toBe(true);
	const filePath = path.join(rootDir, entry.src.replace(/^\/+/, ''));
	expect(fs.existsSync(filePath), `missing ${label} file: ${filePath}`).toBe(true);

	const expectedFormat = MIME_TO_SHARP_FORMAT[entry.type];
	expect(expectedFormat, `unsupported ${label} MIME type: ${entry.type}`).toBeDefined();

	const { width: expectedWidth, height: expectedHeight } = parseSize(entry.sizes);
	const meta = await sharp(filePath).metadata();
	expect(meta.format, `${label} format for ${entry.src}`).toBe(expectedFormat);
	expect(meta.width, `${label} width for ${entry.src}`).toBe(expectedWidth);
	expect(meta.height, `${label} height for ${entry.src}`).toBe(expectedHeight);
}

function loadServiceWorkerHarness() {
	const swSource = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf-8');
	const listeners = new Map<string, (event: unknown) => void>();
	const calls = {
		skipWaiting: 0,
		clientsClaim: 0,
		fetchedUrls: [] as string[],
	};

	const context = {
		URL,
		fetch: async (request: { url: string }) => {
			calls.fetchedUrls.push(request.url);
			return { ok: true, url: request.url };
		},
		self: {
			location: { origin: 'https://christran.io' },
			addEventListener: (type: string, handler: (event: unknown) => void) => {
				listeners.set(type, handler);
			},
			skipWaiting: () => {
				calls.skipWaiting += 1;
				return Promise.resolve();
			},
			clients: {
				claim: () => {
					calls.clientsClaim += 1;
					return Promise.resolve();
				},
			},
		},
	};

	vm.runInNewContext(swSource, context, { filename: 'public/sw.js' });
	return { swSource, listeners, calls };
}

function createFetchEvent(
	url: string,
	options: {
		method?: string;
		cache?: string;
		mode?: string;
		headers?: Record<string, string>;
	} = {},
) {
	const headerMap = new Map(
		Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
	);
	let responsePromise: Promise<unknown> | null = null;
	return {
		event: {
			request: {
				url,
				method: options.method ?? 'GET',
				cache: options.cache ?? 'default',
				mode: options.mode ?? 'cors',
				headers: {
					has: (name: string) => headerMap.has(name.toLowerCase()),
					get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
				},
			},
			respondWith: (promise: Promise<unknown>) => {
				responsePromise = promise;
			},
		},
		getResponse: () => responsePromise,
	};
}

describe('PWA manifest and service worker', () => {
	it('defines complete install metadata in public/manifest.webmanifest', () => {
		const manifest = readManifest();
		expect(manifest.name).toBe('sYnVerse');
		expect(manifest.short_name).toBe('sYnVerse');
		expect(manifest.id).toBe('/');
		expect(manifest.start_url).toBe('/');
		expect(manifest.scope).toBe('/');
		expect(manifest.display).toBe('standalone');
		expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
		expect(manifest.screenshots.length).toBeGreaterThanOrEqual(2);

		const wideShots = manifest.screenshots.filter((shot) => shot.form_factor === 'wide');
		const narrowShots = manifest.screenshots.filter((shot) => shot.form_factor === 'narrow');
		expect(wideShots.length, 'must include at least one wide screenshot').toBeGreaterThanOrEqual(1);
		expect(narrowShots.length, 'must include at least one narrow screenshot').toBeGreaterThanOrEqual(1);

		for (const shot of manifest.screenshots) {
			const { width, height } = parseSize(shot.sizes);
			expect(width).toBeGreaterThanOrEqual(320);
			expect(height).toBeGreaterThanOrEqual(320);
			expect(width).toBeLessThanOrEqual(3840);
			expect(height).toBeLessThanOrEqual(3840);
			const ratio = Math.max(width, height) / Math.min(width, height);
			expect(ratio, `${shot.src} aspect ratio must be <= 2.3`).toBeLessThanOrEqual(2.3);
		}
	});

	it('ships every referenced icon and screenshot with matching format and dimensions', async () => {
		const manifest = readManifest();
		for (const icon of manifest.icons) {
			await assertAssetMatchesManifestEntry(publicDir, icon, 'icon');
		}
		for (const shot of manifest.screenshots) {
			await assertAssetMatchesManifestEntry(publicDir, shot, 'screenshot');
		}
	});

	it('registers install, activate, and non-caching pass-through fetch handlers in public/sw.js', async () => {
		const { swSource, listeners, calls } = loadServiceWorkerHarness();
		expect(swSource).not.toContain('\r\n');
		expect(swSource).not.toContain('caches.');
		expect(swSource).not.toContain('importScripts');
		expect(listeners.has('install')).toBe(true);
		expect(listeners.has('activate')).toBe(true);
		expect(listeners.has('fetch')).toBe(true);

		const waitUntilPromises: Promise<unknown>[] = [];
		const waitUntil = (promise: Promise<unknown>) => {
			waitUntilPromises.push(promise);
		};
		listeners.get('install')!({ waitUntil });
		listeners.get('activate')!({ waitUntil });
		await Promise.all(waitUntilPromises);
		expect(calls.skipWaiting).toBe(1);
		expect(calls.clientsClaim).toBe(1);

		const fetchHandler = listeners.get('fetch')!;
		const pageReq = createFetchEvent('https://christran.io/blog/');
		fetchHandler(pageReq.event);
		expect(pageReq.getResponse()).not.toBeNull();
		await pageReq.getResponse();
		expect(calls.fetchedUrls).toEqual(['https://christran.io/blog/']);

		const skippedCases = [
			createFetchEvent('https://christran.io/api/reactions', { method: 'POST' }),
			createFetchEvent('https://christran.io/api/homelab/status'),
			createFetchEvent('https://christran.io/_server-islands/HomelabStatusIsland'),
			createFetchEvent('https://example.com/resource.js'),
			createFetchEvent('https://christran.io/video.mp4', { headers: { range: 'bytes=0-100' } }),
			createFetchEvent('https://christran.io/events', { headers: { accept: 'text/event-stream' } }),
			createFetchEvent('https://christran.io/cached', { cache: 'only-if-cached', mode: 'no-cors' }),
		];
		for (const skipped of skippedCases) {
			fetchHandler(skipped.event);
			expect(skipped.getResponse()).toBeNull();
		}
		expect(calls.fetchedUrls).toEqual(['https://christran.io/blog/']);
	});

	it('serves /sw.js with Cache-Control: no-cache in public/_headers', () => {
		const headers = fs.readFileSync(path.join(publicDir, '_headers'), 'utf-8');
		expect(headers).toMatch(/^\/sw\.js\s*\n\s+Cache-Control:\s*no-cache$/m);
	});

	it.skipIf(!hasBuiltAssets && !isCi)(
		'emits /sw.js, manifest assets, manifest link, and deferred registration in built output',
		async () => {
			expect(hasBuiltAssets, `expected built index at ${builtIndexPath}`).toBe(true);
			expect(fs.existsSync(path.join(builtAssetsDir, 'sw.js'))).toBe(true);
			expect(fs.existsSync(path.join(builtAssetsDir, 'manifest.webmanifest'))).toBe(true);

			const manifest = readManifest();
			for (const icon of manifest.icons) {
				await assertAssetMatchesManifestEntry(builtAssetsDir, icon, 'built icon');
			}
			for (const shot of manifest.screenshots) {
				await assertAssetMatchesManifestEntry(builtAssetsDir, shot, 'built screenshot');
			}

			const html = fs.readFileSync(builtIndexPath, 'utf-8');
			expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
			expect(html).toContain("'serviceWorker' in navigator");
			expect(html).toContain("navigator.serviceWorker.register('/sw.js'");
			expect(html).toContain("addEventListener('load'");
			expect(html).toContain('requestIdleCallback');
			expect(html).toContain('setTimeout');
			expect(html).toContain('catch');
		},
	);
});

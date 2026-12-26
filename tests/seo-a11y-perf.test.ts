import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

async function assertPngDimensions(filePath: string, expectedWidth: number, expectedHeight: number) {
	const { format, width, height } = await sharp(path.resolve(filePath)).metadata();
	expect(format, `${filePath} format`).toBe('png');
	expect(width, `${filePath} width`).toBe(expectedWidth);
	expect(height, `${filePath} height`).toBe(expectedHeight);
}

async function assertOpaqueFullBleedPng(filePath: string, size: number) {
	await assertPngDimensions(filePath, size, size);
	const { data, info } = await sharp(path.resolve(filePath))
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	expect(info.width, `${filePath} width`).toBe(size);
	expect(info.height, `${filePath} height`).toBe(size);
	for (let i = 3; i < data.length; i += 4) {
		if (data[i] !== 255) {
			throw new Error(`${filePath} has transparent pixel at alpha byte ${i}: ${data[i]}`);
		}
	}
}

describe('SEO, Discovery, A11y & Perf Polish', () => {
	it('configures robots.txt for sitemap-index.xml without static sitemap.xml', () => {
		const robots = fs.readFileSync(path.resolve('public/robots.txt'), 'utf-8');
		expect(robots).toContain('User-agent: *');
		expect(robots).toContain('Allow: /');
		expect(robots).toContain('Sitemap: https://christran.io/sitemap-index.xml');
		expect(fs.existsSync(path.resolve('public/sitemap.xml'))).toBe(false);
	});

	it('provides llms.txt covering portfolio, blog, and all sYnVerse apps', () => {
		const llms = fs.readFileSync(path.resolve('public/llms.txt'), 'utf-8');
		expect(llms).toContain('Chris Tran');
		expect(llms).toContain('https://christran.io/portfolio');
		expect(llms).toContain('https://christran.io/blog');
		for (const app of ['sYnX', 'sYnFi', 'sYnapse', 'sYntinel', 'sYnID', 'sYnTools', 'sYnaxis']) {
			expect(llms).toContain(app);
		}
		expect(llms).toContain('https://synaxis.christran.io');
		expect(llms).toContain('https://christran.io/portfolio/synaxis');
		expect(llms).not.toContain('llm.christran.io');
	});

	it('ships the canonical 10-file brand bundle and valid manifest.webmanifest', () => {
		const expectedBundleFiles = [
			'favicon.svg', 'favicon.ico', 'favicon-16x16.png', 'favicon-32x32.png',
			'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-512-maskable.png',
			'safari-pinned-tab.svg', 'manifest.webmanifest',
		];
		for (const file of expectedBundleFiles) {
			expect(fs.existsSync(path.resolve('public', file)), `missing public/${file}`).toBe(true);
		}

		const manifest = JSON.parse(fs.readFileSync(path.resolve('public/manifest.webmanifest'), 'utf-8')) as {
			name: string;
			short_name: string;
			start_url: string;
			display: string;
			background_color: string;
			theme_color: string;
			icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
		};
		expect(manifest.name).toBe('sYnVerse');
		expect(manifest.short_name).toBe('sYnVerse');
		expect(manifest.start_url).toBe('/');
		expect(manifest.display).toBe('standalone');
		expect(manifest.background_color).toBe('#0F172A');
		expect(manifest.theme_color).toBe('#0B1021');
		expect(manifest.icons.some((icon) => icon.src === '/icon-192.png' && icon.sizes === '192x192')).toBe(true);
		expect(manifest.icons.some((icon) => icon.src === '/icon-512.png' && icon.sizes === '512x512' && !icon.purpose)).toBe(true);
		expect(manifest.icons.some((icon) => icon.src === '/icon-512-maskable.png' && icon.sizes === '512x512' && icon.purpose === 'maskable')).toBe(true);
	});

	it('ships valid PNG icon dimensions, opaque full-bleed icons, and OG image under 100 KB', async () => {
		for (const [icon, width, height] of [
			['public/favicon-16x16.png', 16, 16],
			['public/favicon-32x32.png', 32, 32],
			['public/icon-192.png', 192, 192],
			['public/icon-512.png', 512, 512],
		] as const) {
			await assertPngDimensions(icon, width, height);
		}
		await assertOpaqueFullBleedPng('public/apple-touch-icon.png', 180);
		await assertOpaqueFullBleedPng('public/icon-512-maskable.png', 512);

		const ogPath = path.resolve('public/og-image.png');
		expect(fs.existsSync(ogPath)).toBe(true);
		expect(fs.statSync(ogPath).size).toBeLessThan(100 * 1024);
		await assertPngDimensions('public/og-image.png', 1200, 630);
	});

	it('updates BaseHead.astro with canonical icon tags, OG metadata, name="twitter:*", manifest, and woff2 preloads', () => {
		const baseHead = fs.readFileSync(path.resolve('src/components/BaseHead.astro'), 'utf-8');
		expect(baseHead).toContain("image = '/og-image.png'");
		expect(baseHead).not.toContain('blog-placeholder-1.jpg');
		expect(baseHead).toContain('rel="icon" type="image/svg+xml" href="/favicon.svg"');
		expect(baseHead).toContain('rel="icon" href="/favicon.ico" sizes="any"');
		expect(baseHead).toContain('rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png"');
		expect(baseHead).toContain('rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png"');
		expect(baseHead).toContain('rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"');
		expect(baseHead).toContain('rel="mask-icon" href="/safari-pinned-tab.svg" color="#39FF14"');
		expect(baseHead).toContain('rel="manifest" href="/manifest.webmanifest"');
		expect(baseHead).toContain('name="theme-color" content="#0B1021"');
		expect(baseHead).toContain('property="og:site_name"');
		expect(baseHead).toContain('property="og:image:width" content="1200"');
		expect(baseHead).toContain('property="og:image:height" content="630"');
		expect(baseHead).toContain('name="twitter:card"');
		expect(baseHead).toContain('name="twitter:image"');
		expect(baseHead).not.toContain('property="twitter:');
		expect(baseHead).toContain('/fonts/atkinson-regular.woff2');
		expect(baseHead).toContain('/fonts/atkinson-bold.woff2');
		expect(baseHead).toContain('type="font/woff2"');
	});

	it('uses woff2 fonts in global.css and removes legacy woff files', () => {
		const css = fs.readFileSync(path.resolve('src/styles/global.css'), 'utf-8');
		expect(css).toContain('url("/fonts/atkinson-regular.woff2") format("woff2")');
		expect(css).toContain('url("/fonts/atkinson-bold.woff2") format("woff2")');
		expect(css).not.toContain('format("woff")');
		expect(fs.existsSync(path.resolve('public/fonts/atkinson-regular.woff2'))).toBe(true);
		expect(fs.existsSync(path.resolve('public/fonts/atkinson-bold.woff2'))).toBe(true);
		for (const fontPath of ['public/fonts/atkinson-regular.woff2', 'public/fonts/atkinson-bold.woff2']) {
			const header = fs.readFileSync(path.resolve(fontPath)).subarray(0, 4).toString('ascii');
			expect(header, `${fontPath} must start with wOF2 magic header`).toBe('wOF2');
		}
		expect(fs.existsSync(path.resolve('public/fonts/atkinson-regular.woff'))).toBe(false);
		expect(fs.existsSync(path.resolve('public/fonts/atkinson-bold.woff'))).toBe(false);
	});

	it('fixes aria-allowed-role in FeaturedShowcase and label-content-name-mismatch on homepage', () => {
		const showcase = fs.readFileSync(path.resolve('src/components/home/FeaturedShowcase.astro'), 'utf-8');
		expect(showcase).not.toMatch(/<article[^>]*role="tabpanel"/);
		expect(showcase).toMatch(/<div[^>]*role="tabpanel"/);

		const indexPage = fs.readFileSync(path.resolve('src/pages/index.astro'), 'utf-8');
		expect(indexPage).not.toContain('class="scroll-cue"');
		expect(indexPage).toContain('aria-label="Page sections"');
		expect(indexPage).toContain('id="scroll-nav-hint"');
		expect(indexPage).toContain('aria-current="location"');
		expect(indexPage.match(/application\/ld\+json/g)?.length).toBe(1);
		const ldJsonMatch = indexPage.match(/<script type="application\/ld\+json" is:inline>([\s\S]*?)<\/script>/);
		expect(ldJsonMatch, 'index.astro must contain JSON-LD block').toBeTruthy();
		const ldJson = JSON.parse(ldJsonMatch![1]) as { '@graph': Array<{ '@type': string }> };
		const graphTypes = ldJson['@graph'].map((item) => item['@type']);
		expect(graphTypes).toContain('WebSite');
		expect(graphTypes).toContain('Person');
	});

	it('bundles Terminal.astro script with init guard and abortable global listeners', () => {
		const terminal = fs.readFileSync(path.resolve('src/components/Terminal.astro'), 'utf-8');
		expect(terminal).toContain('<script>');
		expect(terminal).not.toContain('<script is:inline>');
		expect(terminal).toContain("document.readyState === 'loading'");
		expect(terminal).toContain('dataset.termInitialized');
		expect(terminal).toContain('terminalListenersController?.abort()');
		expect(terminal).toContain('terminalListenersController = new AbortController()');
		expect(terminal).toContain('const { signal: listenerSignal } = terminalListenersController');
		expect(terminal.match(/,\s*\{\s*signal:\s*listenerSignal\s*\}\s*\)/g)?.length).toBe(4);
	});
});

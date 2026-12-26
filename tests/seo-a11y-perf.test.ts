import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function assertPngDimensions(filePath: string, expectedWidth: number, expectedHeight: number) {
	const buf = fs.readFileSync(path.resolve(filePath));
	expect(buf.subarray(0, 8).equals(PNG_SIGNATURE), `${filePath} must have valid PNG signature`).toBe(true);
	expect(buf.readUInt32BE(16), `${filePath} width`).toBe(expectedWidth);
	expect(buf.readUInt32BE(20), `${filePath} height`).toBe(expectedHeight);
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

	it('ships a valid manifest.webmanifest, app icons, and branded OG image under 100 KB', () => {
		const raw = fs.readFileSync(path.resolve('public/manifest.webmanifest'), 'utf-8');
		const manifest = JSON.parse(raw) as {
			name: string;
			start_url: string;
			background_color: string;
			theme_color: string;
			icons: Array<{ src: string; sizes: string; type: string }>;
		};
		expect(manifest.name).toBeTruthy();
		expect(manifest.start_url).toBe('/');
		expect(manifest.background_color).toBe('#0B1021');
		expect(manifest.theme_color).toBe('#0B1021');

		for (const [icon, width, height] of [
			['public/icon-192.png', 192, 192],
			['public/icon-512.png', 512, 512],
			['public/apple-touch-icon.png', 180, 180],
		] as const) {
			expect(fs.existsSync(path.resolve(icon))).toBe(true);
			assertPngDimensions(icon, width, height);
		}

		const ogPath = path.resolve('public/og-image.png');
		expect(fs.existsSync(ogPath)).toBe(true);
		expect(fs.statSync(ogPath).size).toBeLessThan(100 * 1024);
		assertPngDimensions('public/og-image.png', 1200, 630);
	});

	it('updates BaseHead.astro with OG metadata, name="twitter:*", manifest, and woff2 preloads', () => {
		const baseHead = fs.readFileSync(path.resolve('src/components/BaseHead.astro'), 'utf-8');
		expect(baseHead).toContain("image = '/og-image.png'");
		expect(baseHead).not.toContain('blog-placeholder-1.jpg');
		expect(baseHead).toContain('property="og:site_name"');
		expect(baseHead).toContain('property="og:image:width" content="1200"');
		expect(baseHead).toContain('property="og:image:height" content="630"');
		expect(baseHead).toContain('name="twitter:card"');
		expect(baseHead).toContain('name="twitter:image"');
		expect(baseHead).not.toContain('property="twitter:');
		expect(baseHead).toContain('rel="manifest" href="/manifest.webmanifest"');
		expect(baseHead).toContain('rel="apple-touch-icon"');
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

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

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
		for (const app of ['sYnX', 'sYnFi', 'sYnapse', 'sYntinel', 'sYnID', 'sYnTools']) {
			expect(llms).toContain(app);
		}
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

		for (const icon of ['public/icon-192.png', 'public/icon-512.png', 'public/apple-touch-icon.png']) {
			expect(fs.existsSync(path.resolve(icon))).toBe(true);
		}

		const ogPath = path.resolve('public/og-image.png');
		expect(fs.existsSync(ogPath)).toBe(true);
		expect(fs.statSync(ogPath).size).toBeLessThan(100 * 1024);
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
		expect(fs.existsSync(path.resolve('public/fonts/atkinson-regular.woff'))).toBe(false);
		expect(fs.existsSync(path.resolve('public/fonts/atkinson-bold.woff'))).toBe(false);
	});

	it('fixes aria-allowed-role in FeaturedShowcase and label-content-name-mismatch on homepage', () => {
		const showcase = fs.readFileSync(path.resolve('src/components/home/FeaturedShowcase.astro'), 'utf-8');
		expect(showcase).not.toMatch(/<article[^>]*role="tabpanel"/);
		expect(showcase).toMatch(/<div[^>]*role="tabpanel"/);

		const indexPage = fs.readFileSync(path.resolve('src/pages/index.astro'), 'utf-8');
		expect(indexPage).toContain('aria-label="Scroll to explore command center overview"');
		expect(indexPage.match(/application\/ld\+json/g)?.length).toBe(1);
	});
});

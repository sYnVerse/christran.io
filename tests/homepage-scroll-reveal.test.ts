import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

interface CssRule {
	selector: string;
	body: string;
}

function findMatchingBrace(source: string, openIndex: number): number {
	let depth = 0;
	for (let i = openIndex; i < source.length; i++) {
		const char = source[i];
		if (char === '{') depth++;
		else if (char === '}') depth--;
		if (depth === 0) return i;
	}
	return -1;
}

function extractBalancedBlocks(source: string, headerPattern: RegExp): string[] {
	const blocks: string[] = [];
	const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
	const regex = new RegExp(headerPattern.source, flags);
	let match: RegExpExecArray | null;

	while ((match = regex.exec(source)) !== null) {
		const openIndex = source.indexOf('{', match.index);
		if (openIndex === -1) continue;

		const closeIndex = findMatchingBrace(source, openIndex);
		if (closeIndex === -1) break;

		blocks.push(source.slice(openIndex + 1, closeIndex));
		regex.lastIndex = closeIndex + 1;
	}

	return blocks;
}

function parseTopLevelRules(css: string): CssRule[] {
	const rules: CssRule[] = [];
	const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
	let i = 0;

	while (i < cleaned.length) {
		const openIndex = cleaned.indexOf('{', i);
		if (openIndex === -1) break;

		const closeIndex = findMatchingBrace(cleaned, openIndex);
		if (closeIndex === -1) break;

		const selector = cleaned.slice(i, openIndex).replace(/\s+/g, ' ').trim();
		if (selector && !selector.startsWith('@')) {
			rules.push({ selector, body: cleaned.slice(openIndex + 1, closeIndex).trim() });
		}
		i = closeIndex + 1;
	}

	return rules;
}

function isLocalAssetHref(href: string | undefined): href is string {
	if (!href) return false;
	if (href.startsWith('//')) return false;
	return !/^https?:\/\//i.test(href);
}

function readStylesheetIfLocal(assetsRoot: string, tag: string): string | null {
	if (!/\brel\s*=\s*["']stylesheet["']/i.test(tag)) return null;
	const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
	if (!isLocalAssetHref(href)) return null;

	const cleanHref = href.split(/[?#]/)[0].replace(/^\/+/, '');
	const cssPath = path.resolve(assetsRoot, cleanHref);
	if (!cssPath.startsWith(`${assetsRoot}${path.sep}`)) return null;
	return fs.existsSync(cssPath) ? fs.readFileSync(cssPath, 'utf-8') : null;
}

function extractBuiltStyles(html: string, htmlPath: string): string {
	const inlineChunks = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
	const assetsRoot = path.dirname(htmlPath);
	const linkedChunks = [...html.matchAll(/<link\b[^>]*>/gi)]
		.map((match) => readStylesheetIfLocal(assetsRoot, match[0]))
		.filter((css): css is string => css !== null);
	return [...inlineChunks, ...linkedChunks].join('\n');
}

function extractAstroStyle(astroSource: string): string {
	const match = astroSource.match(/<style[^>]*>([\s\S]*?)<\/style>/);
	return match ? match[1] : '';
}

const isCi = Boolean(process.env.CI);
const builtIndexPath = path.resolve('.cloudflare/output/v1/workers/default/assets/index.html');
const hasBuiltIndex = fs.existsSync(builtIndexPath);

describe('homepage scroll-reveal scoping and bento tile transitions', () => {
	it('defines unscoped :global() reveal rules and transitionend cleanup in index.astro', () => {
		const indexSource = fs.readFileSync(path.resolve('src/pages/index.astro'), 'utf-8');
		const style = extractAstroStyle(indexSource);

		const motionBlocks = extractBalancedBlocks(style, /@media\s*\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/g);
		const motionRules = motionBlocks.flatMap(parseTopLevelRules);

		const hiddenRule = motionRules.find((rule) => rule.selector === ':global(html.reveal-ready [data-reveal])');
		expect(hiddenRule, 'missing unscoped :global(html.reveal-ready [data-reveal]) rule').toBeDefined();
		expect(hiddenRule!.body).toMatch(/opacity\s*:\s*0\s*;/);
		expect(hiddenRule!.body).toMatch(/transform\s*:\s*translateY\(\s*22px\s*\)\s*;/);
		expect(hiddenRule!.body).toMatch(/opacity\s+0\.6s\s+cubic-bezier\([^)]+\)\s+var\(--reveal-delay,\s*0ms\)/);
		expect(hiddenRule!.body).toMatch(/transform\s+0\.6s\s+cubic-bezier\([^)]+\)\s+var\(--reveal-delay,\s*0ms\)/);

		const visibleRule = motionRules.find((rule) => rule.selector === ':global(html.reveal-ready [data-reveal].is-visible)');
		expect(visibleRule, 'missing unscoped :global(html.reveal-ready [data-reveal].is-visible) rule').toBeDefined();
		expect(visibleRule!.body).toMatch(/opacity\s*:\s*1\s*;/);
		expect(visibleRule!.body).toMatch(/transform\s*:\s*translateY\(\s*0\s*\)\s*;/);

		const revealedRule = motionRules.find((rule) => rule.selector === ':global(html.reveal-ready [data-reveal].is-revealed)');
		expect(revealedRule, 'missing :global(html.reveal-ready [data-reveal].is-revealed) rule').toBeDefined();
		expect(revealedRule!.body).toMatch(/transition-delay\s*:\s*0ms\s*;/);

		// Ensure the old broken scoped pattern is gone
		expect(style).not.toMatch(/:global\(\s*html\.reveal-ready\s*\)\s+\[data-reveal\]/);

		// Ensure reduced-motion overrides any reveal state immediately
		const reducedBlocks = extractBalancedBlocks(style, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g);
		const reducedRules = reducedBlocks.flatMap(parseTopLevelRules);
		const reducedRevealRule = reducedRules.find((rule) => rule.selector === ':global(html.reveal-ready [data-reveal])');
		expect(reducedRevealRule).toBeDefined();
		expect(reducedRevealRule!.body).toMatch(/opacity\s*:\s*1\s*!important/);
		expect(reducedRevealRule!.body).toMatch(/transform\s*:\s*none\s*!important/);
		expect(reducedRevealRule!.body).toMatch(/transition\s*:\s*none\s*!important/);

		// Ensure the script transitions tiles into .is-revealed on end, cancel, fallback timeout, or reduced-motion change
		expect(indexSource).toContain("event.propertyName !== 'transform'");
		expect(indexSource).toContain("el.addEventListener('transitionend', onTransitionFinish, { signal })");
		expect(indexSource).toContain("el.addEventListener('transitioncancel', onTransitionFinish, { signal })");
		expect(indexSource).toContain("el.removeEventListener('transitionend', onTransitionFinish)");
		expect(indexSource).toContain("el.removeEventListener('transitioncancel', onTransitionFinish)");
		expect(indexSource).toContain('window.setTimeout(finish, parseRevealDelayMs(el) + 750)');
		expect(indexSource).toContain("signal.addEventListener('abort', clearFallbackTimer, { once: true })");
		expect(indexSource).toContain("el.classList.add('is-revealed')");
		expect(indexSource).toContain("el.classList.add('is-visible', 'is-revealed')");
		expect(indexSource).toMatch(/reducedMotionMq\.addEventListener\(\s*'change'/);
	});

	it('preserves reveal timing and restores snappy hover transitions in BentoGrid.astro', () => {
		const bentoSource = fs.readFileSync(path.resolve('src/components/home/BentoGrid.astro'), 'utf-8');
		const style = extractAstroStyle(bentoSource);

		const motionBlocks = extractBalancedBlocks(style, /@media\s*\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/g);
		const motionRules = motionBlocks.flatMap(parseTopLevelRules);

		const revealingRule = motionRules.find((rule) =>
			rule.selector === ':global(html.reveal-ready) .bento-tile[data-reveal]:not(.is-revealed)',
		);
		expect(revealingRule, 'missing revealing transition rule for .bento-tile').toBeDefined();
		expect(revealingRule!.body).toMatch(/opacity\s+0\.6s\s+cubic-bezier\([^)]+\)\s+var\(--reveal-delay,\s*0ms\)/);
		expect(revealingRule!.body).toMatch(/transform\s+0\.6s\s+cubic-bezier\([^)]+\)\s+var\(--reveal-delay,\s*0ms\)/);
		expect(revealingRule!.body).toMatch(/border-color\s+0\.25s\s+ease\s+0ms/);
		expect(revealingRule!.body).toMatch(/box-shadow\s+0\.25s\s+ease\s+0ms/);

		const revealedRule = motionRules.find((rule) =>
			rule.selector === ':global(html.reveal-ready) .bento-tile[data-reveal].is-revealed',
		);
		expect(revealedRule, 'missing post-reveal transition reset for .bento-tile').toBeDefined();
		expect(revealedRule!.body).toMatch(/transition\s*:\s*border-color\s+0\.25s\s+ease,\s*transform\s+0\.25s\s+ease,\s*box-shadow\s+0\.25s\s+ease\s*;/);

		const hoverBlocks = extractBalancedBlocks(style, /@media\s*\(\s*hover\s*:\s*hover\s*\)\s*and\s*\(\s*pointer\s*:\s*fine\s*\)/g);
		const hoverRules = hoverBlocks.flatMap(parseTopLevelRules);
		const hoverLiftRule = hoverRules.find((rule) =>
			rule.selector.includes(':global(html.reveal-ready) .bento-tile[data-reveal].is-visible:hover'),
		);
		expect(hoverLiftRule, 'missing hover lift override for revealed .bento-tile').toBeDefined();
		expect(hoverLiftRule!.body).toMatch(/transform\s*:\s*translateY\(\s*-2px\s*\)\s*;/);
	});

	it.skipIf(!hasBuiltIndex && !isCi)(
		'compiles unscoped [data-reveal] selectors that match BentoGrid tiles in built index.html',
		() => {
			expect(
				fs.existsSync(builtIndexPath),
				`expected built homepage at ${builtIndexPath} when CI=true`,
			).toBe(true);
			const html = fs.readFileSync(builtIndexPath, 'utf-8');
			const bentoTags = [...html.matchAll(/<article[^>]*class="[^"]*\bbento-tile\b[^"]*"[^>]*>/g)].map((m) => m[0]);
			expect(bentoTags.length).toBe(5);

			const bentoCids = new Set(
				bentoTags.map((tag) => tag.match(/data-astro-cid-[a-z0-9]+/)?.[0]).filter((cid): cid is string => Boolean(cid)),
			);
			expect(bentoCids.size).toBe(1);
			const [bentoCid] = [...bentoCids];
			for (const tag of bentoTags) {
				expect(tag).toContain('data-reveal');
				expect(tag).toContain(bentoCid);
			}

			const css = extractBuiltStyles(html, builtIndexPath);
			const motionBlocks = extractBalancedBlocks(css, /@media\s*\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/g);
			const motionRules = motionBlocks.flatMap(parseTopLevelRules);

			const hiddenRule = motionRules.find((rule) => rule.selector === 'html.reveal-ready [data-reveal]');
			expect(hiddenRule, 'compiled CSS must contain unscoped html.reveal-ready [data-reveal]').toBeDefined();
			expect(hiddenRule!.body).toMatch(/opacity\s*:\s*0(?:\D|$)/);
			expect(hiddenRule!.body).toMatch(/transform\s*:\s*translateY\(\s*22px\s*\)/);
			expect(hiddenRule!.body).toMatch(/opacity\s+(?:0)?\.6s\s+cubic-bezier\([^)]+\)\s+var\(--reveal-delay,\s*0(?:ms|s)\)/);
			expect(hiddenRule!.body).toMatch(/transform\s+(?:0)?\.6s\s+cubic-bezier\([^)]+\)\s+var\(--reveal-delay,\s*0(?:ms|s)\)/);

			const visibleRule = motionRules.find((rule) => rule.selector === 'html.reveal-ready [data-reveal].is-visible');
			expect(visibleRule, 'compiled CSS must contain unscoped html.reveal-ready [data-reveal].is-visible').toBeDefined();
			expect(visibleRule!.body).toMatch(/opacity\s*:\s*1(?:\D|$)/);
			expect(visibleRule!.body).toMatch(/transform\s*:\s*translateY\(\s*0\s*\)/);

			// Every compiled [data-reveal] rule in motionBlocks must either be unscoped or target BentoGrid's own cid
			const scopedForeignRevealRules = motionRules.filter(
				(rule) =>
					rule.selector.includes('[data-reveal]') &&
					rule.selector.includes('data-astro-cid-') &&
					!rule.selector.includes(bentoCid),
			);
			expect(scopedForeignRevealRules).toEqual([]);

			const bentoRevealingRule = motionRules.find((rule) =>
				rule.selector === `html.reveal-ready .bento-tile[${bentoCid}][data-reveal]:not(.is-revealed)`,
			);
			expect(bentoRevealingRule).toBeDefined();
			expect(bentoRevealingRule!.body).toMatch(/border-color\s+(?:0)?\.25s\s+ease\s+0(?:ms|s)/);
			expect(bentoRevealingRule!.body).toMatch(/box-shadow\s+(?:0)?\.25s\s+ease\s+0(?:ms|s)/);

			const bentoRevealedRule = motionRules.find((rule) =>
				rule.selector === `html.reveal-ready .bento-tile[${bentoCid}][data-reveal].is-revealed`,
			);
			expect(bentoRevealedRule).toBeDefined();
			expect(bentoRevealedRule!.body).toMatch(/transition\s*:\s*border-color\s+(?:0)?\.25s,\s*transform\s+(?:0)?\.25s,\s*box-shadow\s+(?:0)?\.25s/);

			const reducedBlocks = extractBalancedBlocks(css, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g);
			const reducedRules = reducedBlocks.flatMap(parseTopLevelRules);
			const reducedRevealRule = reducedRules.find((rule) => rule.selector === 'html.reveal-ready [data-reveal]');
			expect(reducedRevealRule).toBeDefined();
			expect(reducedRevealRule!.body).toMatch(/opacity\s*:\s*1\s*!important/);
			expect(reducedRevealRule!.body).toMatch(/transform\s*:\s*none\s*!important/);
			expect(reducedRevealRule!.body).toMatch(/transition\s*:\s*none\s*!important/);
		},
	);
});

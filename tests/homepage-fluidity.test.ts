import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getViewTransitionStyle, sanitizeViewTransitionName } from '../src/lib/view-transitions';

function collectFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath));
    } else {
      files.push(fullPath);
    }
  }
  return files;
}

describe('view-transitions helpers', () => {
  describe('sanitizeViewTransitionName', () => {
    it('preserves lowercase alphanumeric slugs and internal hyphens', () => {
      expect(sanitizeViewTransitionName('synapse')).toBe('synapse');
      expect(sanitizeViewTransitionName('zero-ports-open')).toBe('zero-ports-open');
    });

    it('lowercases uppercase characters and collapses special characters', () => {
      expect(sanitizeViewTransitionName('monaco-GP')).toBe('monaco-gp');
      expect(sanitizeViewTransitionName('WGU')).toBe('wgu');
      expect(sanitizeViewTransitionName('posts/My Post.mdx')).toBe('posts-my-post-mdx');
      expect(sanitizeViewTransitionName('a___b   c!!d')).toBe('a-b-c-d');
    });

    it('trims leading and trailing hyphens and handles empty/symbol-only input', () => {
      expect(sanitizeViewTransitionName('---edge---')).toBe('edge');
      expect(sanitizeViewTransitionName('')).toBe('');
      expect(sanitizeViewTransitionName('///...***')).toBe('');
    });
  });

  describe('getViewTransitionStyle', () => {
    it('formats prefix and sanitized id into a view-transition-name declaration', () => {
      expect(getViewTransitionStyle('project-img', 'synapse')).toBe(
        'view-transition-name: project-img-synapse',
      );
      expect(getViewTransitionStyle('project-title', 'sYnX')).toBe(
        'view-transition-name: project-title-synx',
      );
      expect(getViewTransitionStyle('blog-img', 'monaco-GP', true)).toBe(
        'view-transition-name: blog-img-monaco-gp',
      );
    });

    it('returns undefined when enabled is false', () => {
      expect(getViewTransitionStyle('project-img', 'synapse', false)).toBeUndefined();
      expect(getViewTransitionStyle('blog-title', 'wgu', false)).toBeUndefined();
    });

    it('returns undefined for empty or symbol-only IDs', () => {
      expect(getViewTransitionStyle('project-img', '')).toBeUndefined();
      expect(getViewTransitionStyle('blog-img', '!!!///---')).toBeUndefined();
      expect(getViewTransitionStyle('blog-title', '   ')).toBeUndefined();
    });
  });
});

describe('LoaderOverlay removal guard', () => {
  it('deletes LoaderOverlay.astro and leaves no references anywhere in src/', () => {
    expect(fs.existsSync(path.resolve('src/components/LoaderOverlay.astro'))).toBe(false);

    const srcFiles = collectFiles(path.resolve('src')).filter((file) =>
      /\.(astro|ts|tsx|js|mjs|cjs|css|md|mdx)$/.test(file),
    );
    const offenders = srcFiles.filter((file) => {
      const content = fs.readFileSync(file, 'utf-8');
      return content.includes('LoaderOverlay') || content.includes('loader-overlay');
    });

    expect(offenders).toEqual([]);
  });
});

describe('homepage glowing pill CTAs', () => {
  it('defines shared .view-all-wrapper / .view-all-link styles with reduced-motion handling in global.css', () => {
    const globalCss = fs.readFileSync(path.resolve('src/styles/global.css'), 'utf-8');
    expect(globalCss).toContain('.cta-container');
    expect(globalCss).toContain('.view-all-wrapper');
    expect(globalCss).toContain('.view-all-wrapper::before');
    expect(globalCss).toContain('.view-all-wrapper::after');
    expect(globalCss).toContain('.view-all-link');
    expect(globalCss).toContain('.view-all-link:focus-visible');
    expect(globalCss).toContain('@keyframes pill-gradient-flow');
    expect(globalCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.view-all-wrapper::before[\s\S]*?animation:\s*none\s*!important/,
    );
  });

  it('uses shared glowing pill markup without duplicating styles in index.astro and FeaturedShowcase.astro', () => {
    const indexAstro = fs.readFileSync(path.resolve('src/pages/index.astro'), 'utf-8');
    const showcaseAstro = fs.readFileSync(
      path.resolve('src/components/home/FeaturedShowcase.astro'),
      'utf-8',
    );

    // No duplicated keyframe or pseudo-element styles in index.astro
    expect(indexAstro).not.toContain('@keyframes pill-gradient-flow');
    expect(indexAstro).not.toContain('.view-all-wrapper::before');

    // View Resume uses the glowing pill wrapper + link
    expect(indexAstro).toMatch(
      /class="view-all-wrapper[^"]*"[\s\S]*?href="\/resume"[^>]*class="view-all-link[^"]*"[\s\S]*?View Resume/,
    );
    // View all posts uses the glowing pill wrapper + link
    expect(indexAstro).toMatch(
      /class="view-all-wrapper"[\s\S]*?href="\/blog"[^>]*class="view-all-link"[\s\S]*?View all posts/,
    );

    // FeaturedShowcase uses centered .cta-container > .view-all-wrapper > a.view-all-link
    expect(showcaseAstro).not.toContain('showcase-all-link');
    expect(showcaseAstro).not.toContain('showcase-footer');
    expect(showcaseAstro).toMatch(
      /class="cta-container"[\s\S]*?class="view-all-wrapper"[\s\S]*?href="\/portfolio"[^>]*class="view-all-link"[\s\S]*?View all \{totalCount\} projects/,
    );
  });

  it('suppresses hover and active spatial transforms under prefers-reduced-motion: reduce', () => {
    const globalCss = fs.readFileSync(path.resolve('src/styles/global.css'), 'utf-8');
    const indexAstro = fs.readFileSync(path.resolve('src/pages/index.astro'), 'utf-8');
    const showcaseAstro = fs.readFileSync(
      path.resolve('src/components/home/FeaturedShowcase.astro'),
      'utf-8',
    );
    const bentoAstro = fs.readFileSync(
      path.resolve('src/components/home/BentoGrid.astro'),
      'utf-8',
    );

    expect(globalCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.view-all-wrapper:hover[\s\S]*?\.view-all-wrapper:active[\s\S]*?transform:\s*none\s*!important/,
    );
    expect(indexAstro).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.scroll-nav-line::after[\s\S]*?\.mouse-wheel-mini[\s\S]*?\.chevron-mini[\s\S]*?animation:\s*none\s*!important/,
    );
    expect(indexAstro).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.cmd-chip:hover[\s\S]*?\.hero-pill-primary:hover[\s\S]*?\.hero-pill-glass:hover[\s\S]*?\.scroll-nav-dot\.active[\s\S]*?\.scroll-nav-dot:hover[\s\S]*?\.scroll-nav-dot:focus-visible[\s\S]*?transform:\s*none\s*!important/,
    );
    expect(indexAstro).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.scroll-nav-hint[\s\S]*?\.scroll-nav-hint\.is-visible[\s\S]*?transform:\s*translateX\(-50%\)\s*!important/,
    );
    expect(showcaseAstro).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.showcase-tab:hover[\s\S]*?\.panel-media:hover img[\s\S]*?\.action-primary:hover[\s\S]*?\.action-secondary:hover[\s\S]*?\.action-ghost:hover[\s\S]*?transform:\s*none\s*!important/,
    );
    expect(bentoAstro).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.bento-tile:hover[\s\S]*?\.stack-pill:hover[\s\S]*?\.tile-link:hover[\s\S]*?transform:\s*none\s*!important/,
    );
  });
});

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

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeViewTransitionName } from '../src/lib/view-transitions';

describe('Homepage Fluidity Pass', () => {
  it('sanitizes slugs and IDs into valid CSS view-transition-name suffixes', () => {
    expect(sanitizeViewTransitionName('synapse')).toBe('synapse');
    expect(sanitizeViewTransitionName('monaco-GP')).toBe('monaco-gp');
    expect(sanitizeViewTransitionName('WGU')).toBe('wgu');
    expect(sanitizeViewTransitionName('posts/My Post.mdx')).toBe('posts-my-post-mdx');
    expect(sanitizeViewTransitionName('---edge---')).toBe('edge');
  });

  it('removes LoaderOverlay splash screen from Header and components', () => {
    expect(fs.existsSync(path.resolve('src/components/LoaderOverlay.astro'))).toBe(false);
    const header = fs.readFileSync(path.resolve('src/components/Header.astro'), 'utf-8');
    expect(header).not.toContain('LoaderOverlay');
    expect(header).not.toContain('loader-overlay');
  });

  it('replaces scroll-jacking and static background images on homepage with NetworkCanvas and fluid flow', () => {
    const index = fs.readFileSync(path.resolve('src/pages/index.astro'), 'utf-8');
    expect(index).toContain('<NetworkCanvas />');
    expect(index).toContain('IntersectionObserver');
    expect(index).not.toContain('journey-stage');
    expect(index).not.toContain('stage-tagline-');
    expect(index).not.toContain('scroll-nav');
    expect(index).not.toContain('handleScrollEnd');
    expect(index).not.toContain('network-bg-');
    expect(index).not.toContain(':global(.card-description)');
    expect(index).not.toContain(':global(.tech-stack)');
  });

  it('enables native View Transitions with reduced-motion fallback in global.css', () => {
    const css = fs.readFileSync(path.resolve('src/styles/global.css'), 'utf-8');
    expect(css).toContain('@view-transition');
    expect(css).toContain('navigation: auto');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('navigation: none');
  });

  it('wires matching view-transition-name attributes across cards and detail layouts', () => {
    const projectCard = fs.readFileSync(path.resolve('src/components/ProjectCard.astro'), 'utf-8');
    const portfolioPost = fs.readFileSync(path.resolve('src/layouts/PortfolioPost.astro'), 'utf-8');
    const blogCard = fs.readFileSync(path.resolve('src/components/BlogCard.astro'), 'utf-8');
    const blogPost = fs.readFileSync(path.resolve('src/layouts/BlogPost.astro'), 'utf-8');

    expect(projectCard).toContain('project-img-');
    expect(projectCard).toContain('project-title-');
    expect(portfolioPost).toContain('project-img-');
    expect(portfolioPost).toContain('project-title-');

    expect(blogCard).toContain('blog-img-');
    expect(blogCard).toContain('blog-title-');
    expect(blogPost).toContain('blog-img-');
    expect(blogPost).toContain('blog-title-');

    expect(projectCard).toContain('--mouse-x');
    expect(projectCard).toContain('--mouse-y');
    expect(blogCard).toContain('--mouse-x');
    expect(blogCard).toContain('--mouse-y');
  });
});

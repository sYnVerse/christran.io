import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Support and Privacy Pages (#102)', () => {
	it('provides a public /support page using BlogPost layout with required links and FAQ', () => {
		const supportPath = path.resolve('src/pages/support.astro');
		expect(fs.existsSync(supportPath)).toBe(true);

		const content = fs.readFileSync(supportPath, 'utf-8');
		expect(content).toContain("import Layout from '../layouts/BlogPost.astro';");
		expect(content).toContain('sYnX');
		expect(content).toContain('sYnID');
		expect(content).toContain('mailto:support@christran.io');
		expect(content).toContain('https://github.com/sYnVerse/sYnX/issues');
		expect(content).toContain('href="/privacy"');
		expect(content).toContain('href="/terms"');
		expect(content).toContain('30-day');
		expect(content).toMatch(/push notifications/i);
		expect(content).not.toContain('\r\n');
	});

	it('updates /privacy for mobile apps, push tokens, calendar access, and 30-day account deletion', () => {
		const privacy = fs.readFileSync(path.resolve('src/pages/privacy.astro'), 'utf-8');
		expect(privacy).toContain('web and mobile applications');
		expect(privacy).not.toContain('Last updated: June 13, 2026');
		expect(privacy).toContain('FCM');
		expect(privacy).toContain('APNs');
		expect(privacy).toMatch(/calendar/i);
		expect(privacy).toContain('30-day scheduled permanent deletion');
		expect(privacy).toContain('sYnID');
		expect(privacy).not.toContain('\r\n');
	});

	it('links /support alongside /privacy and /terms in Footer.astro', () => {
		const footer = fs.readFileSync(path.resolve('src/components/Footer.astro'), 'utf-8');
		expect(footer).toContain('href="/support"');
		expect(footer).toContain('href="/privacy"');
		expect(footer).toContain('href="/terms"');
		expect(footer).not.toContain('\r\n');
	});
});

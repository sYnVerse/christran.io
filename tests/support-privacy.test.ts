import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const builtAssetsDir = path.resolve('.cloudflare/output/v1/workers/default/assets');
const builtPrivacyPath = path.join(builtAssetsDir, 'privacy', 'index.html');
const builtTermsPath = path.join(builtAssetsDir, 'terms', 'index.html');
const hasBuiltLegalPages = fs.existsSync(builtPrivacyPath) && fs.existsSync(builtTermsPath);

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

describe('Legal Pages: Sentry Disclosure & Terms Refresh (#154)', () => {
	it('discloses Sentry error monitoring, opaque sYnID UUID, scrubbing, and retention in /privacy', () => {
		const privacy = fs.readFileSync(path.resolve('src/pages/privacy.astro'), 'utf-8');
		expect(privacy).toContain('Last updated: December 30, 2026');
		expect(privacy).toContain('4. Error Monitoring &amp; Diagnostics (Sentry)');
		expect(privacy).toContain('Functional Software, Inc.');
		expect(privacy).toContain('https://sentry.io/privacy/');
		expect(privacy).toContain('user.id');
		expect(privacy).toContain('opaque internal sYnID account UUID');
		expect(privacy).toContain('Guest and unauthenticated sessions do not attach a user ID');
		expect(privacy).toContain('https://synx.christran.io/privacy');
		expect(privacy).toContain('5. How We Use Your Information');
		expect(privacy).toContain('Diagnose errors, monitor service reliability, and fix bugs.');
		expect(privacy).toContain('6. Account Deletion &amp; Data Retention');
		expect(privacy).toContain("Sentry's operational retention window");
		expect(privacy).toContain('7. Contact Us');
		expect(privacy).toContain('Third-Party OAuth &amp; MCP Clients (sYnID)');
		expect(privacy).toContain('Claude or ChatGPT');
		expect(privacy).toContain('review and revoke authorized clients');
		expect(privacy).toContain('https://auth.christran.io/');
		expect(privacy).not.toContain('\r\n');
	});

	it('updates /terms for web, mobile, and API/MCP apps, illusYn casing, and /privacy cross-reference', () => {
		const terms = fs.readFileSync(path.resolve('src/pages/terms.astro'), 'utf-8');
		expect(terms).toContain('Last updated: December 30, 2026');
		expect(terms).toContain('web, mobile, and API/MCP applications');
		expect(terms).toContain('href="/privacy"');
		expect(terms).toContain('illusYn');
		expect(terms).not.toContain('IllusYn');
		expect(terms).toContain('sYnID');
		expect(terms).toContain('sYnX');
		expect(terms).toContain('sYnFi');
		expect(terms).toContain('sYnaxis');
		expect(terms).toContain('sYnapse');
		expect(terms).toContain('sYntinel');
		expect(terms).toContain('sYnTools');
		expect(terms).toContain('at: <a href="mailto:support@christran.io">support@christran.io</a>.');
		expect(terms).not.toContain('\r\n');
	});

	it.runIf(hasBuiltLegalPages)('renders updated legal disclosures and links in built HTML', () => {
		const privacyHtml = fs.readFileSync(builtPrivacyPath, 'utf-8');
		expect(privacyHtml).toContain('Last updated: December 30, 2026');
		expect(privacyHtml).toContain('Error Monitoring &amp; Diagnostics (Sentry)');
		expect(privacyHtml).toContain('https://sentry.io/privacy/');
		expect(privacyHtml).toContain('https://synx.christran.io/privacy');
		expect(privacyHtml).toContain('7. Contact Us');
		expect(privacyHtml).toContain('Third-Party OAuth &amp; MCP Clients (sYnID)');
		expect(privacyHtml).toContain('review and revoke authorized clients');

		const termsHtml = fs.readFileSync(builtTermsPath, 'utf-8');
		expect(termsHtml).toContain('Last updated: December 30, 2026');
		expect(termsHtml).toContain('href="/privacy"');
		expect(termsHtml).toContain('illusYn');
		expect(termsHtml).not.toContain('IllusYn');
		expect(termsHtml).toContain('at: <a href="mailto:support@christran.io">support@christran.io</a>.');
	});
});

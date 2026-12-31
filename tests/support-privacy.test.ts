import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const builtAssetsDir = path.resolve('.cloudflare/output/v1/workers/default/assets');
const builtPrivacyPath = path.join(builtAssetsDir, 'privacy', 'index.html');
const builtTermsPath = path.join(builtAssetsDir, 'terms', 'index.html');
const builtSupportPath = path.join(builtAssetsDir, 'support', 'index.html');
const hasBuiltLegalPages = fs.existsSync(builtPrivacyPath) && fs.existsSync(builtTermsPath);
const hasBuiltSupportPage = fs.existsSync(builtSupportPath);

function stripTags(html: string): string {
	const chars: string[] = [];
	let inTag = false;
	for (const ch of html) {
		if (ch === '<') {
			inTag = true;
		} else if (ch === '>') {
			inTag = false;
		} else if (!inTag) {
			chars.push(ch);
		}
	}
	return chars.join('');
}

const COLLAPSED_SUPPORT_PATTERNS = [
	'forsYnX',
	',sYnID',
	'Email:support@christran.io',
	'Requests:github.com/',
	'Policies:Privacy Policy',
	'contactsupport@',
	'yoursYnIDaccount',
	'emailsupport@',
	'ourPrivacy Policy',
	'ourTerms of Service',
	'a30-day',
];

const COLLAPSED_SUPPORT_HTML_SNIPPETS = [
	'Email:<a',
	'Email:</strong><a',
	'Requests:<a',
	'Requests:</strong><a',
	'Policies:<a',
	'Policies:</strong><a',
	'contact<a',
	'your<a',
	'email<a',
	'our<a',
	'</a>account',
];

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

describe('Support Page Inline Spacing & auth.christran.io URLs (#156)', () => {
	it('uses auth.christran.io and preserves inline spacing in src/pages/support.astro', () => {
		const content = fs.readFileSync(path.resolve('src/pages/support.astro'), 'utf-8');
		expect(content).toContain('Last updated: December 30, 2026');
		expect(content).toContain('https://auth.christran.io/');
		expect(content).toContain('>auth.christran.io</a>');
		expect(content).not.toContain('synid.christran.io');
		expect(content).toContain('for <a href="https://synx.christran.io/"');
		expect(content).toContain('</a>, <a href="https://auth.christran.io/"');
		expect(content).toContain('<strong>Email:</strong> <a href="mailto:support@christran.io">');
		expect(content).toContain('<strong>Bug Reports &amp; Feature Requests:</strong> <a href="https://github.com/sYnVerse/sYnX/issues"');
		expect(content).toContain('<strong>Policies:</strong> <a href="/privacy">');
		expect(content).toContain('contact <a href="mailto:support@christran.io">');
		expect(content).toContain('your <a href="https://auth.christran.io/"');
		expect(content).toContain('sYnID</a> account settings');
		expect(content).toContain('after a <strong>30-day grace period</strong>');
		expect(content).toContain('email <a href="mailto:support@christran.io">');
		expect(content).toContain('in our <a href="/privacy">');
		expect(content).toContain('in our <a href="/terms">');
		for (const snippet of COLLAPSED_SUPPORT_HTML_SNIPPETS) {
			expect(content).not.toContain(snippet);
		}
		expect(content).not.toContain('\r\n');
	});

	it.runIf(hasBuiltSupportPage)('renders auth.christran.io and preserved inline spaces in built /support HTML', () => {
		const html = fs.readFileSync(builtSupportPath, 'utf-8');
		expect(html).toContain('Last updated: December 30, 2026');
		expect(html).toContain('https://auth.christran.io/');
		expect(html).toContain('>auth.christran.io</a>');
		expect(html).not.toContain('synid.christran.io');

		const text = stripTags(html);
		for (const collapsed of COLLAPSED_SUPPORT_PATTERNS) {
			expect(text).not.toContain(collapsed);
		}
		for (const snippet of COLLAPSED_SUPPORT_HTML_SNIPPETS) {
			expect(html).not.toContain(snippet);
		}
		expect(text).toContain('questions for sYnX, sYnID, and other apps');
		expect(text).toContain('Email: support@christran.io');
		expect(text).toContain('Bug Reports &amp; Feature Requests: github.com/sYnVerse/sYnX/issues');
		expect(text).toContain('Policies: Privacy Policy');
		expect(text).toContain('contact support@christran.io');
		expect(text).toContain('through your sYnID account settings');
		expect(text).toContain('after a 30-day grace period');
		expect(text).toContain('email support@christran.io');
		expect(text).toContain('in our Privacy Policy');
		expect(text).toContain('in our Terms of Service');
	});
});

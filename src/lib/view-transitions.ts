/**
 * Sanitizes a content slug or entry ID into a valid CSS <custom-ident> suffix
 * for native cross-document View Transitions (`view-transition-name`).
 */
export function sanitizeViewTransitionName(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

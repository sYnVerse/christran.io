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

/**
 * Returns an inline `view-transition-name` style declaration when enabled and
 * the sanitized identifier is non-empty; otherwise returns `undefined`.
 */
export function getViewTransitionStyle(
	prefix: string,
	id: string,
	enabled = true,
): string | undefined {
	if (!enabled) return undefined;
	const sanitized = sanitizeViewTransitionName(id);
	if (!sanitized) return undefined;
	return `view-transition-name: ${prefix}-${sanitized}`;
}

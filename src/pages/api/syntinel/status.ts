import type { APIRoute } from 'astro';
import { fetchSyntinelStatus } from '../../../lib/syntinel-status';

export const prerender = false;

export const GET: APIRoute = async ({ locals }) => {
	const waitUntil = locals.cfContext?.waitUntil
		? (promise: Promise<unknown>) => locals.cfContext.waitUntil(promise)
		: undefined;

	const status = await fetchSyntinelStatus({ waitUntil });

	return new Response(JSON.stringify(status), {
		status: 200,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'public, max-age=30, stale-while-revalidate=60',
		},
	});
};

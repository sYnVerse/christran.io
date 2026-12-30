import type { APIRoute } from 'astro';
import { extractEdgeTelemetry, type CfRequestLike } from '../../../lib/edge-telemetry';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
	const requestWithCf = request as Request & { cf?: CfRequestLike };
	const telemetry = extractEdgeTelemetry(requestWithCf.cf, request.headers);

	return new Response(JSON.stringify(telemetry), {
		status: 200,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
		},
	});
};

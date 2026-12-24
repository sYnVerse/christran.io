import type { APIRoute } from 'astro';
import { getWorkerEnv } from '../../../lib/cf-env';
import { readHomelabStatus } from '../../../lib/homelab-telemetry';

export const prerender = false;

export const GET: APIRoute = async () => {
	const env = await getWorkerEnv();
	const status = await readHomelabStatus(env.DB);

	return new Response(JSON.stringify(status), {
		status: 200,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'public, max-age=60, stale-while-revalidate=120',
		},
	});
};

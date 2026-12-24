import type { APIRoute } from 'astro';
import { getWorkerEnv, type WorkerEnvBindings } from '../../../lib/cf-env';
import {
	homelabHeartbeatSchema,
	upsertHomelabSnapshot,
	verifyBearerToken,
	type HomelabHeartbeatPayload,
} from '../../../lib/homelab-telemetry';

export const prerender = false;

const JSON_HEADERS = {
	'Content-Type': 'application/json; charset=utf-8',
	'Cache-Control': 'no-store',
} as const;

type ParsedBodyResult =
	| { ok: true; data: HomelabHeartbeatPayload }
	| { ok: false; response: Response };

function jsonResponse(body: unknown, status: number): Response {
	return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function authorizeHeartbeatRequest(request: Request, env: WorkerEnvBindings): Response | null {
	if (!env.HOMELAB_HEARTBEAT_SECRET) {
		return jsonResponse({ error: 'Heartbeat secret is not configured' }, 503);
	}
	if (!verifyBearerToken(request.headers.get('authorization'), env.HOMELAB_HEARTBEAT_SECRET)) {
		return jsonResponse({ error: 'Unauthorized' }, 401);
	}
	if (!env.DB) {
		return jsonResponse({ error: 'Telemetry database binding is not configured' }, 503);
	}
	return null;
}

async function parseHeartbeatBody(request: Request): Promise<ParsedBodyResult> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return { ok: false, response: jsonResponse({ error: 'Invalid JSON body' }, 400) };
	}

	const parsed = homelabHeartbeatSchema.safeParse(body);
	if (!parsed.success) {
		const issues = parsed.error.issues.map((issue) => ({
			path: issue.path.join('.'),
			message: issue.message,
		}));
		return { ok: false, response: jsonResponse({ error: 'Invalid heartbeat payload', issues }, 400) };
	}

	return { ok: true, data: parsed.data };
}

export const POST: APIRoute = async ({ request }) => {
	const env = await getWorkerEnv();
	const authError = authorizeHeartbeatRequest(request, env);
	if (authError) return authError;

	const parsed = await parseHeartbeatBody(request);
	if (!parsed.ok) return parsed.response;

	const saved = await upsertHomelabSnapshot(env.DB!, parsed.data);
	return jsonResponse({ ok: true, updatedAt: saved.updatedAt, expiresAt: saved.expiresAt }, 200);
};

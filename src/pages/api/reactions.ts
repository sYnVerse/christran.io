import type { APIRoute } from 'astro';
import { getWorkerEnv } from '../../lib/cf-env';
import {
	hashVoterIdentity,
	reactInputSchema,
	recordReaction,
	resolveSafeBlogRedirect,
	type RecordReactionResult,
} from '../../lib/blog-reactions';

export const prerender = false;

type ParsedReactionBody =
	| { ok: true; postSlug: string; reactionType: string }
	| { ok: false; error: string };

const STATUS_CODE_MAP: Record<RecordReactionResult['status'], number> = {
	recorded: 200,
	duplicate: 200,
	rate_limited: 429,
	unavailable: 503,
};

function jsonResponse(body: unknown, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
		},
	});
}

function redirectResponse(location: string): Response {
	return new Response(null, {
		status: 303,
		headers: {
			Location: location,
			'Cache-Control': 'no-store',
		},
	});
}

async function parseJsonReaction(request: Request): Promise<ParsedReactionBody> {
	try {
		const json = (await request.json()) as Record<string, unknown>;
		return {
			ok: true,
			postSlug: typeof json?.postSlug === 'string' ? json.postSlug : '',
			reactionType: typeof json?.reactionType === 'string' ? json.reactionType : '',
		};
	} catch {
		return { ok: false, error: 'Invalid JSON body' };
	}
}

async function parseFormReaction(request: Request): Promise<ParsedReactionBody> {
	const formData = await request.formData();
	return {
		ok: true,
		postSlug: String(formData.get('postSlug') ?? ''),
		reactionType: String(formData.get('reactionType') ?? ''),
	};
}

function parseReactionRequest(request: Request): Promise<ParsedReactionBody> {
	const contentType = request.headers.get('content-type') ?? '';
	return contentType.includes('application/json')
		? parseJsonReaction(request)
		: parseFormReaction(request);
}

function invalidReactionResponse(postSlug: string, wantsJson: boolean): Response {
	if (wantsJson) {
		return jsonResponse({ error: 'Invalid reaction payload' }, 400);
	}
	return redirectResponse(resolveSafeBlogRedirect(postSlug, 'invalid'));
}

function formatReactionResponse(options: {
	result: RecordReactionResult;
	postSlug: string;
	wantsJson: boolean;
}): Response {
	if (options.wantsJson) {
		return jsonResponse(options.result, STATUS_CODE_MAP[options.result.status]);
	}
	return redirectResponse(resolveSafeBlogRedirect(options.postSlug, options.result.status));
}

export const POST: APIRoute = async ({ request }) => {
	const wantsJson = (request.headers.get('accept') ?? '').includes('application/json');
	const body = await parseReactionRequest(request);
	if (!body.ok) {
		return jsonResponse({ error: body.error }, 400);
	}

	const parsed = reactInputSchema.safeParse({
		postSlug: body.postSlug,
		reactionType: body.reactionType,
	});
	if (!parsed.success) {
		return invalidReactionResponse(body.postSlug, wantsJson);
	}

	const env = await getWorkerEnv();
	const voterHash = await hashVoterIdentity(
		request.headers.get('cf-connecting-ip'),
		request.headers.get('user-agent'),
	);
	const result = await recordReaction(env.DB, {
		postSlug: parsed.data.postSlug,
		reactionType: parsed.data.reactionType,
		voterHash,
	});

	return formatReactionResponse({
		result,
		postSlug: parsed.data.postSlug,
		wantsJson,
	});
};

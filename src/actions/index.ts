import { ActionError, defineAction } from 'astro:actions';
import {
	createRateLimiter,
	hashClientKey,
	inspectVisitorNetwork,
	lookupAllowlistedDns,
	probeSyntinelTarget,
	terminalDnsInputSchema,
	terminalPingInputSchema,
	terminalWhoamiNetInputSchema,
	type CfMetadataLike,
} from '../lib/terminal-net';

// Lightweight per-isolate rate limit (no Workers KV usage on Free tier).
// Enforce globally at the edge with a Cloudflare WAF Rate Limiting rule if desired.
const terminalRateLimiter = createRateLimiter({ limit: 15, windowMs: 60_000 });

async function enforceRateLimit(request: Request): Promise<void> {
	const key = await hashClientKey(request.headers.get('cf-connecting-ip'));
	const check = terminalRateLimiter.check(key);
	if (!check.allowed) {
		throw new ActionError({
			code: 'TOO_MANY_REQUESTS',
			message: `Rate limit exceeded. Try again in ${check.retryAfterSeconds}s.`,
		});
	}
}

export const server = {
	terminalPing: defineAction({
		input: terminalPingInputSchema,
		handler: async (input, context) => {
			await enforceRateLimit(context.request);
			return probeSyntinelTarget(input.target);
		},
	}),
	terminalWhoamiNet: defineAction({
		input: terminalWhoamiNetInputSchema,
		handler: async (_input, context) => {
			await enforceRateLimit(context.request);
			const reqWithCf = context.request as Request & { cf?: CfMetadataLike };
			return inspectVisitorNetwork(reqWithCf.cf, context.request.headers);
		},
	}),
	terminalDns: defineAction({
		input: terminalDnsInputSchema,
		handler: async (input, context) => {
			await enforceRateLimit(context.request);
			return lookupAllowlistedDns(input.host);
		},
	}),
};

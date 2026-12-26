export interface D1PreparedStatementLike {
	bind(...values: unknown[]): D1PreparedStatementLike;
	first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
	all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
	run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1DatabaseLike {
	prepare(query: string): D1PreparedStatementLike;
}

export interface WorkerEnvBindings {
	DB?: D1DatabaseLike;
	HOMELAB_HEARTBEAT_SECRET?: string;
}

/**
 * Lazily loads Cloudflare Worker bindings from `cloudflare:workers`.
 * Using a dynamic import keeps `astro build` with `prerenderEnvironment: "node"`
 * and Vitest Node tests working cleanly while resolving real bindings on Cloudflare Workers.
 */
export async function getWorkerEnv(): Promise<WorkerEnvBindings> {
	try {
		const mod = (await import('cloudflare:workers')) as { env?: WorkerEnvBindings };
		return mod?.env ?? {};
	} catch {
		return {};
	}
}

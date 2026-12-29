export interface DirectTarget { url: string; secret: string; timeoutMs?: number }
export interface BusTarget { installationId: string; address: string; direct?: DirectTarget }
export function publishFromReplica(config: {httpsProxy?: string}, transport: Parameters<typeof publishToTarget>[0], target: BusTarget, frames: unknown[]): ReturnType<typeof publishToTarget>;
export function publishWithJournal(target: BusTarget, frames: unknown[], primary: typeof fetch, alternate?: typeof fetch): Promise<{route:"direct"|"none"}>;
export function publishDirect(target: DirectTarget, frames: unknown[], fetcher?: typeof fetch): Promise<void>;
export function publishToTarget(transport: { publish(address: string, frames: any[]): Promise<unknown> }, target: BusTarget, frames: any[], fetcher?: typeof fetch): Promise<{ route: "direct" | "broker" | "none" }>;

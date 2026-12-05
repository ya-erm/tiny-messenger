export interface DirectTarget { url: string; secret: string; timeoutMs?: number }
export interface BusTarget { installationId: string; address: string; direct?: DirectTarget }
export function publishDirect(target: DirectTarget, frames: unknown[], fetcher?: typeof fetch): Promise<void>;
export function publishToTarget(transport: { publish(address: string, frames: any[]): Promise<unknown> }, target: BusTarget, frames: any[], fetcher?: typeof fetch): Promise<{ route: "direct" | "broker" | "none" }>;

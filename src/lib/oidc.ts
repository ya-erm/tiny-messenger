import "server-only";
import { createHash, createPublicKey, randomBytes, verify, type JsonWebKey } from "node:crypto";
import { ApiError } from "@/lib/api";
import { sha256url, webGeneration } from "@/lib/yandex/protocol";
import type { UserRecord } from "@/lib/types";

const random = () => randomBytes(32).toString("base64url");
type Config = { issuer: string; clientId: string; secret: string; origins: string[] };
export function oidcConfig(origins: string[]): Config | undefined {
  const issuer = process.env.OIDC_ISSUER?.trim();
  const clientId = process.env.OIDC_CLIENT_ID, secret = process.env.OIDC_CLIENT_SECRET;
  if (!issuer || !clientId || !secret || !origins.length || !URL.canParse(issuer)) return;
  const url = new URL(issuer);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return;
  return { issuer, clientId, secret, origins };
}
type Flow = { origin: string; nonce: string; challenge: string; expires: number; actor?: string; generation?: string };
// Start and finish are served by the same primary installation. A restart invalidates
// only pending logins. Neither the verifier nor the user's credential is stored here.
const pending = new Map<string, Flow>();
const callback = (origin: string) => origin + "/auth/oidc/callback/";
const invalid = () => new ApiError(400, "invalid_oidc_flow", "Подтверждение входа недействительно. Начните заново.");

type Metadata = { authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
let metadata: { issuer: string; endpoints: Metadata; expires: number } | undefined;
async function discover(issuer: string): Promise<Metadata> {
  if (metadata?.issuer === issuer && metadata.expires > Date.now()) return metadata.endpoints;
  const data = await provider(issuer.replace(/\/$/, "") + "/.well-known/openid-configuration");
  if (data?.issuer !== issuer || ![data.authorization_endpoint, data.token_endpoint, data.jwks_uri].every(value => {
    if (typeof value !== "string" || !URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  })) throw invalid();
  metadata = { issuer, endpoints: data, expires: Date.now() + 3600_000 };
  return data;
}

export async function startOidc(config: Config, origin: string, challenge: unknown, actor?: UserRecord) {
  if (!config.origins.includes(origin) || typeof challenge !== "string" || !/^[\w-]{43}$/.test(challenge)) throw invalid();
  const url = new URL((await discover(config.issuer)).authorization_endpoint);
  const now = Date.now();
  for (const [key, flow] of pending) if (flow.expires <= now) pending.delete(key);
  if (pending.size >= 2048) throw new ApiError(429, "busy", "Повторите вход через несколько минут.");
  const state = random(), nonce = random();
  pending.set(state, { origin, nonce, challenge, expires: now + 300_000, actor: actor?.id,
    generation: actor && webGeneration(actor.tokenHash) });
  for (const [name, value] of Object.entries({
    client_id: config.clientId, redirect_uri: callback(origin), response_type: "code", scope: "openid",
    state, nonce, code_challenge: challenge, code_challenge_method: "S256",
  })) url.searchParams.set(name, value);
  return { url: url.href, state };
}

async function provider(url: string, init?: RequestInit) {
  try {
    const response = await fetch(url, {
      ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(9000),
    });
    if (response.ok) return await response.json();
    if (response.status === 400) throw invalid();
  } catch (error) {
    if (error instanceof ApiError) throw error;
  }
  throw new ApiError(502, "oidc_unavailable", "Сервис входа недоступен. Попробуйте позже.");
}

async function subject(token: unknown, nonce: string, { issuer, clientId }: Config) {
  if (typeof token !== "string" || token.length > 16384) throw invalid();
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some(part => !/^[\w-]+$/.test(part))) throw invalid();
  const [header, payload, signature] = parts;
  const { alg, kid, crit } = JSON.parse(Buffer.from(header, "base64url").toString());
  if (alg !== "RS256" || typeof kid !== "string" || !kid || crit !== undefined) throw invalid();
  const { keys } = await provider((await discover(issuer)).jwks_uri);
  const key = keys.find((k: JsonWebKey & { kid?: string }) => k.kid === kid && k.kty === "RSA" &&
    (!k.use || k.use === "sig") && (!k.alg || k.alg === alg));
  if (!key || !verify("RSA-SHA256", Buffer.from(header + "." + payload),
    createPublicKey({ key, format: "jwk" }), Buffer.from(signature, "base64url"))) throw invalid();
  const c = JSON.parse(Buffer.from(payload, "base64url").toString()), now = Date.now() / 1000;
  const audience = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (c.iss !== issuer || audience.length !== 1 || audience[0] !== clientId ||
    (c.azp !== undefined && c.azp !== clientId) || c.nonce !== nonce ||
    !Number.isSafeInteger(c.exp) || c.exp <= now || !Number.isSafeInteger(c.iat) || c.iat > now + 60 ||
    (c.nbf !== undefined && (!Number.isSafeInteger(c.nbf) || c.nbf > now + 60)) ||
    typeof c.sub !== "string" || !c.sub || c.sub.length > 255) throw invalid();
  return createHash("sha256").update(issuer + "\0" + c.sub).digest("hex");
}

export async function exchangeOidc(config: Config, origin: string, body: Record<string, unknown>, actor?: UserRecord) {
  const { code, state, verifier } = body;
  if (typeof state !== "string") throw invalid();
  const flow = pending.get(state);
  if (!flow || flow.origin !== origin || flow.expires <= Date.now() || flow.actor !== actor?.id ||
    (actor && flow.generation !== webGeneration(actor.tokenHash)) ||
    typeof code !== "string" || !code || code.length > 4096 ||
    typeof verifier !== "string" || !/^[\w-]{43}$/.test(verifier) || sha256url(verifier) !== flow.challenge) throw invalid();
  pending.delete(state);
  const basic = Buffer.from(config.clientId + ":" + config.secret).toString("base64");
  const tokens = await provider((await discover(config.issuer)).token_endpoint, {
    method: "POST", headers: { Authorization: "Basic " + basic },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: callback(origin), code_verifier: verifier }),
  });
  try {
    return await subject(tokens?.id_token, flow.nonce, config);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalid();
  }
}

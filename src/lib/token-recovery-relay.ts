import "server-only";
import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { ApiError } from "@/lib/api";
import { hashToken } from "@/lib/auth";
import { write } from "@/lib/db";
import { identityStore } from "@/lib/replication/identity";
import { applyIdentityOperation, parseIdentityOperation } from "@/lib/replication/identity-protocol";
import { parseRecoveryRequest, redeemTokenRecovery } from "@/lib/token-recovery";
import { directReplicationFetch, replicationFetch } from "../../scripts/replication-bus/http.mjs";

type Peer = {
  installationId: string;
  url?: string;
  ip?: string;
  incomingSecret?: string;
  outgoingSecret?: string;
};

async function relaySettings() {
  const file = process.env.TM_REPLICATION_CONFIG;
  if (!file) return undefined;
  return JSON.parse(await readFile(file, "utf8")) as {
    peerId: string;
    url: string;
    secret: string;
    httpsProxy?: string;
    fastPeers?: Peer[];
  };
}

function relayUnavailable(): never {
  throw new ApiError(503, "recovery_peer_unavailable", "Сервер, выпустивший ссылку, временно недоступен. Попробуйте позже.");
}

function peerAuthorized(expected: string | undefined, actual: string) {
  const key = Buffer.from(expected || "");
  const supplied = Buffer.from(actual);
  return key.length >= 32 && supplied.length === key.length && timingSafeEqual(key, supplied);
}

export async function recoverThroughInstallation(request: Request, body: Record<string, unknown>) {
  const input = parseRecoveryRequest(body);
  const local = process.env.TM_INSTALLATION_ID || "vps-1";
  const source = request.headers.get("x-tm-recovery-peer");
  const suppliedKey = request.headers.get("x-tm-replication-key") || "";
  const installation = input.installationId || local;

  if (source !== null || suppliedKey) {
    const settings = await relaySettings();
    const expected = source === settings?.peerId ? settings?.secret
      : settings?.fastPeers?.find(peer => peer.installationId === source)?.incomingSecret;
    if (installation !== local || !peerAuthorized(expected, suppliedKey)) {
      throw new ApiError(401, "peer_unauthorized", "Недоступно");
    }
    return redeemTokenRecovery(input);
  }

  if (installation === local) {
    const { userId } = await redeemTokenRecovery(input);
    return { userId };
  }

  const settings = await relaySettings();
  const cloud = installation === settings?.peerId;
  const peer = settings?.fastPeers?.find(candidate => candidate.installationId === installation);
  const address = cloud ? settings?.url : peer?.url;
  const secret = cloud ? settings?.secret : peer?.outgoingSecret;
  if (!address || !secret || secret.length < 32) relayUnavailable();

  const url = new URL("/api/auth/recovery", address);
  const send = cloud ? replicationFetch(settings?.httpsProxy) : peer?.ip ? directReplicationFetch(peer.ip) : fetch;
  let response: Response;
  try {
    response = await send(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-tm-recovery-peer": local, "x-tm-replication-key": secret },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(6000),
      redirect: "error",
      cache: "no-store",
    });
  } catch { relayUnavailable(); }
  if (response.headers.get("X-TM-Installation-Id") !== installation) relayUnavailable();
  const value = await response.json().catch(() => undefined);
  if (!response.ok || !value?.ok) {
    if (value?.error?.code === "invalid_recovery" || value?.error?.code === "token_taken") {
      throw new ApiError(response.status, value.error.code, value.error.message);
    }
    relayUnavailable();
  }

  const operation = parseIdentityOperation(value.data?.operation);
  if (operation.kind !== "token" || operation.userId !== input.userId || operation.tokenHash !== hashToken(input.replacementToken)) relayUnavailable();
  await write(async tx => {
    const user = await tx.user.findUnique({ where: { id: input.userId } });
    if (!user || user.deactivatedAt) relayUnavailable();
    await applyIdentityOperation(identityStore(tx), operation);
    const updated = await tx.user.findUnique({ where: { id: input.userId } });
    if (!updated || updated.tokenHash !== operation.tokenHash) relayUnavailable();
  });
  return { userId: input.userId };
}

import { API_CHANNELS, fetchChannel, type ApiChannel } from "@/lib/client-transport";

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RECOVERY_CODE = /^[A-Za-z0-9_-]{43}$/;
const NATIVE_TOKEN = /^msg_[A-Za-z0-9_-]{16}$/;

type RecoveryLink = { userId: string; installationId: string; code: string; channel?: string };

function recoveryChannels(installationId: string, preferred?: string): ApiChannel[] {
  const channels = API_CHANNELS.filter(channel => channel.id !== "default" &&
    (channel.id === installationId || installationId === "vps-1" && channel.id === "vps-direct"));
  return channels.sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
}

export function recoveryLinkFromReceipt(receipt: RecoveryLink, responseUrl: string) {
  const possible = recoveryChannels(receipt.installationId);
  if (!possible.length) throw Error("Канал восстановления недоступен на этом сайте.");
  const origin = responseUrl ? new URL(responseUrl).origin : "";
  const channel = possible.find(candidate => [candidate.origin, candidate.gateway].includes(origin));
  const params = new URLSearchParams({ u: receipt.userId, i: receipt.installationId, c: receipt.code });
  if (channel) params.set("ch", channel.id);
  const url = new URL("/auth/recover/", window.location.origin);
  url.hash = params.toString();
  return url.href;
}

export function parseRecoveryLink(hash: string): RecoveryLink | undefined {
  const params = new URLSearchParams(hash.slice(1));
  const userId = params.get("u") ?? "", installationId = params.get("i") ?? "", code = params.get("c") ?? "";
  if (USER_ID.test(userId) && RECOVERY_CODE.test(code) && recoveryChannels(installationId).length) {
    return { userId, installationId, code, channel: params.get("ch") ?? undefined };
  }
}

const PENDING_RECOVERY = "tiny-messenger:pending-recovery";

export async function prepareRecoveryToken(code: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  const key = btoa(String.fromCharCode(...digest));
  const cached = sessionStorage.getItem(PENDING_RECOVERY);
  const pending = cached ? JSON.parse(cached) : undefined;
  if (pending?.key === key && typeof pending.token === "string" && NATIVE_TOKEN.test(pending.token)) {
    return pending.token as string;
  }
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const token = "msg_" + btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
  sessionStorage.setItem(PENDING_RECOVERY, JSON.stringify({ key, token }));
  return token;
}

export function forgetPendingRecovery() {
  sessionStorage.removeItem(PENDING_RECOVERY);
}

export async function recoverToken(link: RecoveryLink, replacementToken: string) {
  const channels = recoveryChannels(link.installationId, link.channel);
  let error = "Канал восстановления недоступен. Попробуйте ещё раз.";
  for (const channel of channels) {
    let response: Response;
    try {
      response = await fetchChannel("/api/auth/recovery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: link.userId, code: link.code, replacementToken }),
        cache: "no-store",
      }, channel.id);
    } catch { continue; }
    if (response.headers.get("X-TM-Installation-Id") !== link.installationId) continue;
    const value = await response.json().catch(() => undefined);
    if (response.ok && value?.ok && value.data?.userId === link.userId) return channel.id;
    if (value?.error?.message) error = value.error.message;
    if (response.status < 500) break;
  }
  throw Error(error);
}

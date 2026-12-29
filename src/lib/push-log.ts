import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { endpointId } from "@/lib/push-delivery";

export function pushContext(userId: string, revision?: number) {
  return { user: endpointId(userId).slice(0, 16), revision };
}

export function logPush(stage: string, fields: Record<string, unknown>) {
  console.info(JSON.stringify({ event: "push", at: new Date().toISOString(), stage, ...fields }));
}

// A sleeping worker has no login token. Authorize only a short-lived receipt
// for this random attempt. Never put the signature in logs or request URLs.
function sign(id: string, secret: string) {
  return createHmac("sha256", secret).update("push-receipt:" + id).digest("base64url");
}

export function createPushAttempt() {
  const attempt = Date.now() + "." + randomBytes(12).toString("hex");
  const secret = process.env.MESSENGER_INTERNAL_TOKEN;
  return { attempt, receipt: secret ? attempt + "." + sign(attempt, secret) : undefined };
}

export function verifyPushReceipt(value: unknown) {
  const secret = process.env.MESSENGER_INTERNAL_TOKEN;
  if (!secret || typeof value !== "string" || !/^\d{13}\.\w{24}\.[\w-]{43}$/.test(value)) return;
  const [time, nonce, signature] = value.split(".");
  const age = Date.now() - Number(time);
  const attempt = time + "." + nonce;
  if (age >= 0 && age <= 2 * 3600_000 && timingSafeEqual(Buffer.from(signature), Buffer.from(sign(attempt, secret)))) return attempt;
}

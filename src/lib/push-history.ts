import "server-only";
import { write } from "@/lib/db";
import { endpointId } from "@/lib/push-delivery";

export function pushProvider(endpoint: string) {
  if (endpoint.startsWith("https://web.push.apple.com/")) return "Apple";
  if (endpoint.startsWith("https://fcm.googleapis.com/")) return "Google";
  if (endpoint.startsWith("https://updates.push.services.mozilla.com/")) return "Mozilla";
  if (/^https:\/\/[\w.-]+\.notify\.windows\.com\//.test(endpoint)) return "Microsoft";
  return "Web Push";
}

// Diagnostic writes must not cause a delivery retry or swallow provider errors.
export async function recordPush(attempt: string, stage: string, status?: number, start?: {
  userId: string; provider: string; device: string; kind: string;
}) {
  const at = new Date().toISOString();
  try {
    await write(async tx => {
      if (start) {
        await tx.pushAttempt.create({ data: { attempt, ...start, sentAt: at } });
        await tx.pushAttempt.deleteMany({ where: { sentAt: { lt: new Date(Date.now() - 90 * 86400000).toISOString() } } });
      } else if (stage === "received") {
        await tx.pushAttempt.updateMany({ where: { attempt, receivedAt: null }, data: { receivedAt: at } });
      } else if (["shown", "shown_silent", "show_failed"].includes(stage)) {
        await tx.pushAttempt.updateMany({ where: { attempt, displayAt: null }, data: { displayAt: at, display: stage } });
      } else {
        await tx.pushAttempt.updateMany({ where: { attempt, responseAt: null },
          data: { responseAt: at, result: stage, status: status || null } });
      }
    });
  } catch {
    console.error(JSON.stringify({ event: "push-history", attempt, stage, error: "write_failed" }));
  }
}

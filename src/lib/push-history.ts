import "server-only";
import { read, write } from "@/lib/db";
import { endpointId } from "@/lib/push-delivery";
import type { AdminRange } from "@/lib/admin/time";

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

export async function adminSubscriptions() {
  const rows = await read(db => db.pushSubscription.findMany({
    where: { user: { deactivatedAt: null } },
    select: { userId: true, endpoint: true, updatedAt: true, lastActiveAt: true },
    orderBy: { updatedAt: "desc" },
  }));
  return { subscriptions: rows.map(({ endpoint, ...row }) => ({
    ...row, device: endpointId(endpoint).slice(0, 16), provider: pushProvider(endpoint),
  })) };
}

export async function adminPushHistory(ids: string[], range: AdminRange) {
  const interval = { gte: range.from, lte: range.to };
  const limit = 200;
  return read(async db => {
    const users = [];
    for (const userId of ids) {
      const attempts = await db.pushAttempt.findMany({
        where: { userId, OR: [{ sentAt: interval }, { responseAt: interval }, { receivedAt: interval }, { displayAt: interval }] },
        orderBy: [{ sentAt: "desc" }, { attempt: "desc" }], take: limit + 1,
        select: { device: true, kind: true, provider: true, sentAt: true, responseAt: true,
          status: true, result: true, receivedAt: true, displayAt: true, display: true },
      });
      users.push({ userId, attempts: attempts.slice(0, limit), truncated: attempts.length > limit });
    }
    return { users };
  });
}

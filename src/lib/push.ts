import "server-only";

import webpush from "web-push";
import { createPushAttempt, logPush, pushContext } from "@/lib/push-log";
import { endpointId } from "@/lib/push-delivery";
import { pushProvider, recordPush } from "@/lib/push-history";
import { read, write } from "@/lib/db";
import { toPushSubscriptionRecord } from "@/lib/store";

export interface PushPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
  kind?: "message" | "voice_invite" | "message_summary" | "test";
  userId?: string;
  revision?: number;
  unreadCount?: number;
  silent?: boolean;
  messages?: Array<{ id: string; title: string; body: string; url: string; alert: boolean }>;
  sessionId?: string;
  fromUserId?: string;
}

let configuredFor = "";

export function pushConfiguration() {
  const publicKey = process.env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim() || "";
  const privateKey = process.env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim() || "";
  const subject = process.env.WEB_PUSH_VAPID_SUBJECT?.trim() || "mailto:admin@example.com";
  return {
    configured: Boolean(publicKey && privateKey),
    publicKey,
    privateKey,
    subject,
  };
}

function configureWebPush() {
  const configuration = pushConfiguration();
  if (!configuration.configured) return false;

  const fingerprint = `${configuration.subject}:${configuration.publicKey}:${configuration.privateKey}`;
  if (configuredFor !== fingerprint) {
    webpush.setVapidDetails(
      configuration.subject,
      configuration.publicKey,
      configuration.privateKey,
    );
    configuredFor = fingerprint;
  }
  return true;
}

export async function sendPushToUser(userId: string, payload: PushPayload, options: { topic?: string; endpoint?: string } = {}) {
  const context = { ...pushContext(userId, payload.revision), kind: payload.kind };
  if (!configureWebPush()) {
    logPush("skipped", { ...context, reason: "unconfigured" });
    return { sent: 0, failed: 0 };
  }

  const rows = await read((db) => db.pushSubscription.findMany({ where: { userId, ...(options.endpoint ? { endpoint: options.endpoint } : {}) } }));
  const subscriptions = rows.map(toPushSubscriptionRecord);
  if (!subscriptions.length) {
    logPush("skipped", { ...context, reason: "no_subscription" });
    return { sent: 0, failed: 0 };
  }
  let sent = 0;
  let failed = 0;

  const expiredEndpoints: string[] = [];
  await Promise.allSettled(subscriptions.map(async (subscription) => {
    const { attempt, receipt } = createPushAttempt();
    const trace = { ...context, attempt, device: endpointId(subscription.endpoint).slice(0, 16),
      provider: subscription.endpoint.startsWith("https://web.push.apple.com/") ? "apple" : "other" };
    logPush("sending", trace);
    await recordPush(attempt, "sending", undefined, { userId, device: trace.device,
      provider: pushProvider(subscription.endpoint), kind: payload.kind || "answer" });
    try {
      const response = await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          expirationTime: subscription.expirationTime ?? null,
          keys: subscription.keys,
        },
        JSON.stringify({ ...payload, receipt }),
        { TTL: payload.kind === "message_summary" || payload.kind === "test" ? 60 : 60 * 60, urgency: payload.silent ? "normal" : "high", timeout: 5000, ...(options.topic ? { topic: options.topic } : {}) },
      );
      sent++;
      logPush("accepted", { ...trace, status: response.statusCode });
      await recordPush(attempt, "accepted", response.statusCode);
    } catch (error) {
      const statusCode = typeof error === "object" && error && "statusCode" in error
        ? Number(error.statusCode)
        : 0;
      if (statusCode === 404 || statusCode === 410) {
        logPush("expired", { ...trace, status: statusCode });
        await recordPush(attempt, "expired", statusCode);
        expiredEndpoints.push(subscription.endpoint);
        return;
      }
      failed++;
      await recordPush(attempt, "failed", statusCode);
      console.error(JSON.stringify({ event: "web-push", at: new Date().toISOString(), ...trace, stage: "failed", status: statusCode || "unavailable" }));
    }
  }));

  if (expiredEndpoints.length) {
    await write((tx) => tx.pushSubscription.deleteMany({ where: { userId, endpoint: { in: expiredEndpoints } } }));
  }
  return { sent, failed };
}

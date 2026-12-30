import { timingSafeEqual } from "node:crypto";
import { ApiError, ok, route } from "@/lib/api";
import { dispatchMessagePushes } from "@/lib/message-push";
import { dispatchProbe } from "@/lib/push-probe";
export const POST = route(async (request) => {
  const expected = Buffer.from(process.env.MESSENGER_INTERNAL_TOKEN || "");
  const actual = Buffer.from(request.headers.get("x-messenger-internal-token") || "");
  if (!expected.length || expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new ApiError(401, "unauthorized", "Недоступно");
  const result = await dispatchMessagePushes();
  await dispatchProbe().catch(() => console.error(JSON.stringify({event:"push-probe",status:"failed"})));
  return ok(result);
});

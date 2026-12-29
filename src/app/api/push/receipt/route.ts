import { ApiError, ok, readJson, route } from "@/lib/api";
import { logPush, verifyPushReceipt } from "@/lib/push-log";
import { assertRateLimit } from "@/lib/rate-limit";

export const POST = route(async (request) => {
  assertRateLimit(request);
  const { receipt, stage } = await readJson(request, 512);
  const attempt = verifyPushReceipt(receipt);
  if (!attempt || typeof stage !== "string" || !["received", "shown", "shown_silent", "show_failed"].includes(stage)) {
    throw new ApiError(400, "invalid_push_receipt", "Некорректное подтверждение");
  }
  logPush(stage, { attempt });
  return ok({});
});

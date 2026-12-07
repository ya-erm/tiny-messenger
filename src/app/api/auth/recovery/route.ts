import { ok, readJson, route } from "@/lib/api";
import { assertRateLimit } from "@/lib/rate-limit";
import { redeemTokenRecovery } from "@/lib/token-recovery";

export const POST = route(async request => {
  assertRateLimit(request);
  return ok(await redeemTokenRecovery(await readJson(request, 1024)));
});

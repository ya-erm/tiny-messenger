import { ok, readJson, route } from "@/lib/api";
import { assertRateLimit } from "@/lib/rate-limit";
import { recoverThroughInstallation } from "@/lib/token-recovery-relay";

export const POST = route(async request => {
  assertRateLimit(request);
  return ok(await recoverThroughInstallation(request, await readJson(request, 1024)));
});

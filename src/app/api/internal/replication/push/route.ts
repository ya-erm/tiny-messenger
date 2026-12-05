import { timingSafeEqual } from "node:crypto";
import { ApiError, ok, readJson, route } from "@/lib/api";
import { receiveBusFrame } from "@/lib/replication/bus";

export const POST = route(async (request) => {
  const peer = process.env.TM_REPLICATION_PUSH_SOURCE;
  const expected = Buffer.from(process.env.TM_REPLICATION_PUSH_SECRET || "");
  const actual = Buffer.from(request.headers.get("x-tm-replication-key") || "");
  if (!peer || expected.length < 32 || actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
    throw new ApiError(401, "peer_unauthorized", "Недоступно");
  }
  await receiveBusFrame(await readJson(request, 256 * 1024), peer);
  return ok({ processed: 1 });
});

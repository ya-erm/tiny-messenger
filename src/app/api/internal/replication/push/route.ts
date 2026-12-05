import { readFastPeer } from "@/lib/replication/fast-peer";
import { timingSafeEqual } from "node:crypto";
import { ApiError, ok, readJson, route } from "@/lib/api";
import { receiveBusFrame } from "@/lib/replication/bus";

export const POST = route(async (request) => {
  const actual = Buffer.from(request.headers.get("x-tm-replication-key") || "");
  const matches = (secret?: string) => {
    const expected = Buffer.from(secret || "");
    return expected.length >= 32 && actual.length === expected.length && timingSafeEqual(expected, actual);
  };
  let peer = matches(process.env.TM_REPLICATION_PUSH_SECRET) ? process.env.TM_REPLICATION_PUSH_SOURCE : undefined;
  if (!peer && actual.length >= 32 && actual.length <= 256) {
    const config = await readFastPeer();
    if (config && matches(config.incomingSecret)) peer = config.installationId;
  }
  if (!peer) {
    throw new ApiError(401, "peer_unauthorized", "Недоступно");
  }
  await receiveBusFrame(await readJson(request, 256 * 1024), peer);
  return ok({ processed: 1 });
});

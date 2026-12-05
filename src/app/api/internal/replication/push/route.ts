import { readFastPeerConfig } from "@/lib/replication/fast-peer";
import { timingSafeEqual } from "node:crypto";
import { ApiError, ok, readJson, route } from "@/lib/api";
import { receiveBusFrame } from "@/lib/replication/bus";

export const POST = route(async (request) => {
  const actual = Buffer.from(request.headers.get("x-tm-replication-key") || "");
  const matches = (secret?: string) => {
    const expected = Buffer.from(secret || "");
    return expected.length >= 32 && actual.length === expected.length && timingSafeEqual(expected, actual);
  };
  let peer: string | undefined;
  if (actual.length >= 32 && actual.length <= 256) {
    const { peers, registryMode } = await readFastPeerConfig();
    peer = peers.find(config => matches(config.incomingSecret))?.installationId;
    if (!peer && !registryMode && matches(process.env.TM_REPLICATION_PUSH_SECRET)) {
      peer = process.env.TM_REPLICATION_PUSH_SOURCE;
    }
  }
  if (!peer) {
    throw new ApiError(401, "peer_unauthorized", "Недоступно");
  }
  await receiveBusFrame(await readJson(request, 256 * 1024), peer);
  return ok({ processed: 1 });
});

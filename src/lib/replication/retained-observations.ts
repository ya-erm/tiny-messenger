import { createHash } from "node:crypto";
import { observationEnvelope, type ChannelObservation, type StoredChannelChecks } from "./telemetry-protocol";

export type DeviceHistory = {
  current: ChannelObservation;
  history: ChannelObservation[];
  sessions: ChannelObservation[];
  receipts?: { observation: ChannelObservation }[];
  checkHistory?: StoredChannelChecks[];
};

// Heartbeats and channel measurements can outlive one another in different
// bounded windows. Replay each retained observation once, including its checks.
export function retainedObservations(device: DeviceHistory, target: string) {
  const byId = new Map<string, ChannelObservation>();
  const checks = new Map(device.checkHistory?.map(item => [item.observation.id, item.checks]));
  for (const event of [
    ...device.history, ...device.sessions, device.current,
    ...(device.receipts ?? []).map(item => item.observation),
    ...(device.checkHistory ?? []).map(item => item.observation),
  ]) {
    const previous = byId.get(event.id);
    if (!previous || event.receivedAt + "|" + event.installationId < previous.receivedAt + "|" + previous.installationId) {
      byId.set(event.id, event);
    }
  }
  return [...byId.values()].filter(event => event.installationId !== target)
    .sort((a, b) => b.sequence - a.sequence || b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    .map(event => {
      const observation = observationEnvelope({ ...event, checks: checks.get(event.id) ?? event.checks });
      const signature = createHash("sha256").update(JSON.stringify(observation)).digest("hex");
      return { observation, signature };
    });
}

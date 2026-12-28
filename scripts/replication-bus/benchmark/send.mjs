import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createYmqTransport } from "./scripts/replication-bus/ymq.mjs";
import { replicationFetch } from "./scripts/replication-bus/http.mjs";

// Run via node --input-type=module -e inside the deployed container.
const config = JSON.parse(readFileSync(process.env.TM_REPLICATION_CONFIG, "utf8"));
const url = new URL(process.argv[1]);
if (url.origin !== "https://message-queue.api.cloud.yandex.net" ||
    !/^\/[a-z0-9]+\/[a-z0-9]+\/tm-shadow-[a-f0-9]+$/.test(url.pathname) ||
    url.search || url.hash || url.username || url.password) throw Error("Expected an isolated benchmark queue");
const transport = createYmqTransport(config.bus, replicationFetch(config.httpsProxy));
console.log("ready");
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (!/^[a-f0-9]{24}$/.test(message.id) || message.pad !== "x".repeat(210)) throw Error("Invalid sample");
  const start = Date.now();
  await transport.request("SendMessage", { QueueUrl: url.href, MessageBody: line });
  console.log(JSON.stringify({ id: message.id, start, confirmed: Date.now() }));
}

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { cloudApi, serviceAccountCredentials } from "./yandex-auth.mjs";
import { replicationFetch } from "./replication-bus/http.mjs";
import { createYmqTransport, xmlValue } from "./replication-bus/ymq.mjs";

const mode = process.argv[2];
if (!["--apply", "--verify", "--smoke"].includes(mode) || process.argv.length !== 3) {
  throw Error("Use --apply, --verify or --smoke");
}

const cloudDir = new URL("../.secrets/yandex-cloud/", import.meta.url);
const readJson = async file => JSON.parse(await readFile(file, "utf8"));
const keyFile = new URL("service-account.json", cloudDir);
const [deployment, runtime, management] = await Promise.all([
  readJson(new URL("deployment.json", cloudDir)),
  readJson(new URL("../data/replication.json", import.meta.url)),
  readJson(keyFile),
]);
const api = cloudApi(serviceAccountCredentials(keyFile));
const config = runtime.bus;
const source = config?.targets.find(target => target.installationId === runtime.peerId)?.address;
if (config?.provider !== "ymq" || !source) throw Error("A cloud inbox on YMQ must be configured");
const transport = createYmqTransport(config, replicationFetch(runtime.httpsProxy));

async function attributes(url, ...names) {
  const request = Object.fromEntries(names.map((name, i) => [`AttributeName.${i + 1}`, name]));
  const xml = await transport.request("GetQueueAttributes", { QueueUrl: url, ...request });
  return Object.fromEntries([...xml.matchAll(/<Attribute>([\s\S]*?)<\/Attribute>/g)]
    .map(([, item]) => [xmlValue(item, "Name"), xmlValue(item, "Value")]));
}

async function withManagementKey(run) {
  const keys = "https://iam.api.cloud.yandex.net/iam/aws-compatibility/v1/accessKeys";
  const issued = await api(keys, { method: "POST", body: { serviceAccountId: management.service_account_id,
    description: "Temporary key for configuring Message Queue redrive" } });
  try {
    const credentials = { accessKeyId: issued.accessKey.keyId, secretAccessKey: issued.secret };
    return await run(createYmqTransport({ ...config, credentials }, replicationFetch(runtime.httpsProxy)));
  } finally {
    await api(keys + "/" + issued.accessKey.id, { method: "DELETE" });
  }
}

const maxReceiveCount = 5;
if (mode === "--smoke") {
  await withManagementKey(async admin => {
    const prefix = "tm-redrive-smoke-" + randomUUID();
    const urls = [];
    async function create(suffix, settings) {
      const fields = Object.fromEntries(Object.entries(settings).flatMap(([name,value],i) =>
        [[`Attribute.${i+1}.Name`,name],[`Attribute.${i+1}.Value`,value]]));
      const response = await admin.request("CreateQueue",{QueueName:prefix+suffix,...fields});
      const url = xmlValue(response,"QueueUrl");
      if (!url) throw Error("Test queue URL missing");
      urls.push(url);
      return url;
    }
    const token = randomUUID();
    try {
      const sink = await create("-dead", {MessageRetentionPeriod:"600"});
      const {QueueArn} = await attributes(sink,"QueueArn");
      const inbox = await create("-source", {MessageRetentionPeriod:"600",VisibilityTimeout:"1",
        RedrivePolicy:JSON.stringify({deadLetterTargetArn:QueueArn,maxReceiveCount})});
      await admin.request("SendMessage",{QueueUrl:inbox,MessageBody:token});
      let received = 0;
      for (let attempt=0; attempt<12; attempt++) {
        const input = await admin.request("ReceiveMessage",{QueueUrl:inbox,MaxNumberOfMessages:"1",WaitTimeSeconds:"1"});
        if (xmlValue(input,"Body")===token) received++;
        const output = await admin.request("ReceiveMessage",{QueueUrl:sink,MaxNumberOfMessages:"1",WaitTimeSeconds:"1"});
        if (xmlValue(output,"Body")===token) {
          if (received!==maxReceiveCount) throw Error("Unexpected number of deliveries before redrive");
          console.log(JSON.stringify({test:"redrive",failedDeliveries:received,bodyPreserved:true}));
          return;
        }
        await delay(1050);
      }
      throw Error("Test message did not reach DLQ");
    } finally {
      for (const url of urls.reverse()) await admin.request("DeleteQueue",{QueueUrl:url});
    }
  });
  process.exit(0);
}

const sourceAttrs = await attributes(source, "QueueArn", "RedrivePolicy");
const sourceArn = sourceAttrs.QueueArn;
const sourceName = sourceArn?.split(":").at(-1);
if (!sourceName || !/^[\w-]{1,76}$/.test(sourceName)) throw Error("Expected a standard queue with room for a DLQ suffix");
const triggerPage = await api("https://serverless-triggers.api.cloud.yandex.net/triggers/v1/triggers?" +
  new URLSearchParams({ folderId: deployment.folderId, pageSize: "100" }));
const trigger = (triggerPage.triggers || []).find(item => item.status === "ACTIVE"
  && item.rule?.messageQueue?.queueId === sourceArn
  && item.rule.messageQueue.invokeFunction?.functionId === deployment.functionId
  && item.rule.messageQueue.invokeFunction.functionTag === "prototype");
if (!trigger) throw Error("Queue does not match the live Cloud Functions trigger");

const queueName = sourceName + "-dlq";
const retention = 14 * 24 * 60 * 60;
const policy = sourceAttrs.RedrivePolicy ? JSON.parse(sourceAttrs.RedrivePolicy) : undefined;
if (policy && (policy.deadLetterTargetArn !== sourceArn.slice(0, -sourceName.length) + queueName
    || Number(policy.maxReceiveCount) !== maxReceiveCount)) {
  throw Error("Cloud inbox already has a different redrive policy");
}
const result = mode === "--apply" && !policy
  ? await transport.request("CreateQueue", { QueueName: queueName,
    "Attribute.1.Name": "MessageRetentionPeriod", "Attribute.1.Value": String(retention) })
  : await transport.request("GetQueueUrl", { QueueName: queueName });
const dlq = xmlValue(result, "QueueUrl");
if (!dlq) throw Error("DLQ URL missing");
const target = await attributes(dlq, "QueueArn", "MessageRetentionPeriod", "RedrivePolicy");
if (target.QueueArn !== sourceArn.slice(0, -sourceName.length) + queueName
    || Number(target.MessageRetentionPeriod) !== retention || target.RedrivePolicy) {
  throw Error("Unexpected DLQ settings");
}
if (mode === "--apply" && !policy) {
  await withManagementKey(admin => admin.request("SetQueueAttributes", { QueueUrl: source, "Attribute.1.Name": "RedrivePolicy",
    "Attribute.1.Value": JSON.stringify({ deadLetterTargetArn: target.QueueArn, maxReceiveCount }) }));
}
let policyVerified = false;
for (let attempt = 0; attempt < (mode === "--apply" ? 13 : 1); attempt++) {
  if (attempt) await delay(5000);
  const configured = await attributes(source, "RedrivePolicy");
  const actual = JSON.parse(configured.RedrivePolicy || "{}");
  if (actual.deadLetterTargetArn === target.QueueArn && Number(actual.maxReceiveCount) === maxReceiveCount) {
    policyVerified = true;
    break;
  }
}
if (!policyVerified) throw Error("Queue redrive settings did not take effect");
const count = await attributes(dlq, "ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible");
console.log(JSON.stringify({ maxReceiveCount, retentionDays: retention / 86400,
  pending: Number(count.ApproximateNumberOfMessages), inFlight: Number(count.ApproximateNumberOfMessagesNotVisible) }));

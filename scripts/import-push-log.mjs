// Import structured diagnostics from the pre-history server. No message or key material.
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const [file, mode] = process.argv.slice(2);
if (!file || !["--check", "--apply"].includes(mode)) throw Error("Expected DATABASE_FILE --check|--apply");
const apply = mode === "--apply";
const db = new DatabaseSync(file, {readOnly: !apply});
const key = value => createHash("sha256").update(value).digest("hex").slice(0, 16);
const users = new Map(db.prepare("SELECT id FROM User").all().map(row => [key(row.id),row.id]));
const devices = new Map(db.prepare("SELECT endpoint FROM PushSubscription").all().map(({endpoint}) =>
  [key(endpoint), endpoint.startsWith("https://web.push.apple.com/") ? "Apple" :
    endpoint.startsWith("https://fcm.googleapis.com/") ? "Google" :
    endpoint.startsWith("https://updates.push.services.mozilla.com/") ? "Mozilla" : "Web Push"]));
const attempts = new Map();
for await (const line of createInterface({input:process.stdin})) {
  if (!line.startsWith('{"event":"push",') && !line.startsWith('{"event":"web-push",')) continue;
  const e = JSON.parse(line);
  if (!/^\d{13}\.[a-f0-9]{24}$/.test(e.attempt) || !Number.isFinite(Date.parse(e.at))) continue;
  const row = attempts.get(e.attempt) || {};
  const at = new Date(e.at).toISOString();
  if (e.stage === "sending" && users.has(e.user) && /^[a-f0-9]{16}$/.test(e.device)) {
    Object.assign(row, {userId:users.get(e.user), device:e.device, sentAt:at,
      kind:["test","message","message_summary","voice_invite"].includes(e.kind) ? e.kind : "answer",
      provider:devices.get(e.device) || (e.provider === "apple" ? "Apple" : "Web Push")});
  } else if (["accepted","expired","failed"].includes(e.stage) && !row.responseAt) {
    Object.assign(row, {responseAt:at, result:e.stage, status:Number.isInteger(e.status) ? e.status : null});
  } else if (e.stage === "received") row.receivedAt ??= at;
  else if (["shown","shown_silent","show_failed"].includes(e.stage) && !row.displayAt) {
    Object.assign(row, {displayAt:at, display:e.stage});
  }
  attempts.set(e.attempt, row);
}
const rows = [...attempts].filter(([,r]) => r.userId);
let inserted = 0;
if (apply) {
  db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  try {
    const insert = db.prepare(`INSERT INTO PushAttempt
      (attempt,userId,device,provider,kind,sentAt,responseAt,result,status,receivedAt,displayAt,display)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(attempt) DO NOTHING`);
    for (const [attempt,r] of rows) {
      inserted += insert.run(attempt,r.userId,r.device,r.provider,r.kind,r.sentAt,r.responseAt??null,
        r.result??null,r.status??null,r.receivedAt??null,r.displayAt??null,r.display??null).changes;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
db.close();
console.log({attempts: rows.length, unmatched: attempts.size - rows.length, inserted,
  confirmed: rows.filter(([,r]) => ["shown","shown_silent"].includes(r.display)).length});

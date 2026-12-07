import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { snapshotDatabase } from "./sqlite-json-backup.mjs";

const { BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY,
  BACKUP_S3_ENDPOINT = "https://storage.yandexcloud.net", BACKUP_S3_REGION = "ru-central1",
  BACKUP_S3_PREFIX = "nightly/vps-1",
} = process.env;
const verify = process.argv[2] === "--verify";
if (process.argv.length > 2 && !(verify && process.argv.length === 3)) {
  throw Error("Usage: node scripts/nightly-s3-backup.mjs [--verify]");
}
if (!BACKUP_S3_BUCKET || !BACKUP_S3_ACCESS_KEY_ID || !BACKUP_S3_SECRET_ACCESS_KEY ||
    !/^[a-z0-9][a-z0-9/_-]*[a-z0-9]$/.test(BACKUP_S3_PREFIX) || new URL(BACKUP_S3_ENDPOINT).protocol !== "https:") {
  throw Error("Private S3 backup destination is not configured");
}

function checkDatabase(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (db.pragma("quick_check", { simple: true }) !== "ok" || db.pragma("foreign_key_check").length) {
      throw Error("Backup integrity check failed");
    }
  } finally {
    db.close();
  }
}

async function checksum(file) {
  const sha256 = createHash("sha256");
  for await (const chunk of createReadStream(file)) sha256.update(chunk);
  return sha256.digest("hex");
}

const client = new S3Client({
  region: BACKUP_S3_REGION,
  endpoint: BACKUP_S3_ENDPOINT,
  credentials: { accessKeyId: BACKUP_S3_ACCESS_KEY_ID, secretAccessKey: BACKUP_S3_SECRET_ACCESS_KEY },
  forcePathStyle: true,
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
  maxAttempts: 2,
});
const workspace = await mkdtemp("/backups/snapshot-");
try {
  const snapshot = path.join(workspace, "backup.db");
  const archive = path.join(workspace, "backup.db.gz");
  await snapshotDatabase("/data/messenger.db", snapshot);
  checkDatabase(snapshot);
  const digest = await checksum(snapshot);
  await pipeline(createReadStream(snapshot), createGzip({ level: 6 }), createWriteStream(archive, { mode: 0o600, flags: "wx" }));
  const size = (await stat(archive)).size;
  const object = { Bucket: BACKUP_S3_BUCKET, Key: BACKUP_S3_PREFIX + "/" + new Date().toISOString().slice(0, 10) + ".db.gz" };
  await client.send(new PutObjectCommand({
    ...object, Body: createReadStream(archive), ContentLength: size, ContentType: "application/gzip",
    Metadata: { "sqlite-sha256": digest },
  }), { abortSignal: AbortSignal.timeout(60000) });
  if (verify) {
    const remote = await client.send(new GetObjectCommand(object), { abortSignal: AbortSignal.timeout(60000) });
    const restore = path.join(workspace, "restore.db");
    await pipeline(remote.Body, createGunzip(), createWriteStream(restore, { mode: 0o600, flags: "wx" }));
    if (await checksum(restore) !== digest) throw Error("Restored SQLite snapshot checksum differs");
    checkDatabase(restore);
  }
  console.info(JSON.stringify({ event: "s3_backup_uploaded", bytes: size, restoreVerified: verify }));
} finally {
  client.destroy();
  await rm(workspace, { recursive: true, force: true });
}

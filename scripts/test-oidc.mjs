// Run with node --conditions=react-server scripts/test-oidc.mjs after prisma generate.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

register("./tasks-test-loader.mjs", import.meta.url);
const directory = mkdtempSync(path.join(tmpdir(), "tm-oidc-"));
const issuer = "https://identity.example/realm", origin = "https://client.example";
Object.assign(process.env, {
  DATABASE_URL: "file:" + directory + "/test.db", TM_AUTH_ALLOWED_ORIGINS: origin,
  TM_WEB_SESSION_SECRET: randomBytes(32).toString("hex"), OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: "test-client", OIDC_CLIENT_SECRET: "test-only",
});
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
let nonce, overrides = {}, corrupt = false, exchanges = 0;
const original = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (url === issuer + "/.well-known/openid-configuration") return Response.json({
    issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", jwks_uri: issuer + "/keys",
  });
  if (url === issuer + "/keys") return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test" }] });
  assert.equal(url, issuer + "/token");
  assert.equal(options.body.get("redirect_uri"), origin + "/auth/oidc/callback/");
  assert.equal(options.body.get("code_verifier"), verifier);
  exchanges++;
  const now = Math.floor(Date.now() / 1000);
  const data = encode({ alg: "RS256", kid: "test" }) + "." + encode({
    iss: issuer, sub: "first", nonce, aud: "test-client", iat: now, exp: now + 60, ...overrides,
  });
  const signature = sign("RSA-SHA256", Buffer.from(data), privateKey);
  if (corrupt) signature[0] ^= 1;
  return Response.json({ id_token: data + "." + signature.toString("base64url") });
};
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
try {
  writeFileSync(directory + "/test.db", "", { flag: "wx", mode: 0o600 });
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"]);
  const { GET, POST } = await import("../src/app/api/auth/oidc/[action]/route.ts");
  const { POST: registerUser } = await import("../src/app/api/auth/register/route.ts");
  const { POST: rotate } = await import("../src/app/api/me/token/route.ts");
  const { authenticateToken } = await import("../src/lib/auth.ts");
  const { prisma } = await import("../src/lib/db.ts");
  async function call(action, token, body, status = 200, from = origin) {
    const handler = action === "register" ? registerUser : action === "rotate" ? rotate : body ? POST : GET;
    const res = await handler(new Request(origin + "/api/auth/oidc/" + action, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { origin: from, ...(token && { authorization: "Bearer " + token }) },
    }), { params: Promise.resolve({ action }) });
    const json = await res.json();
    assert.equal(res.status, status, action + ": " + (json.error?.code || "success"));
    return json.data;
  }
  async function start(token) {
    const mode = token ? "link" : "login";
    const { url, state } = await call("start", token, { mode, challenge });
    const params = new URL(url).searchParams;
    assert.equal(params.get("code_challenge"), challenge);
    assert.equal(params.get("state"), state);
    nonce = params.get("nonce");
    assert.ok(nonce);
    return { state, mode, verifier, code: "test-code" };
  }
  assert.deepEqual(await call("config"), { enabled: true, issuer });
  const alice = await call("register", "", { name: "Alice" }, 201);
  const bob = await call("register", "", { name: "Bob" }, 201);
  await call("start", "tms_test", { mode: "link", challenge }, 403);
  await call("start", "", { mode: "login", challenge }, 403, "https://another.example");
  const flow = await start(alice.token);
  await call("finish", bob.token, flow, 400);
  await call("finish", alice.token, { ...flow, verifier: "x".repeat(43) }, 400);
  assert.equal(exchanges, 0);
  await call("finish", "", await start(), 404);
  assert.equal(await prisma.user.count(), 2);
  for (overrides of [{ iss: origin }, { aud: "other" }, { nonce: "wrong" }, { exp: 1 }, { azp: "other" }]) {
    await call("finish", alice.token, await start(alice.token), 400);
  }
  overrides = {};
  corrupt = true;
  await call("finish", alice.token, await start(alice.token), 400);
  corrupt = false;
  assert.deepEqual(await call("link", alice.token), { linked: false });
  const link = await start(alice.token);
  assert.deepEqual(await call("finish", alice.token, link), { linked: true });
  await call("finish", alice.token, link, 400);
  assert.deepEqual(await call("link", alice.token), { linked: true });
  process.env.OIDC_ISSUER = "https://other.example";
  assert.deepEqual(await call("link", alice.token), { linked: false });
  process.env.OIDC_ISSUER = issuer;
  await call("finish", bob.token, await start(bob.token), 409);
  overrides = { sub: "other" };
  await call("finish", alice.token, await start(alice.token), 409);
  overrides = {};
  const session = await call("finish", "", await start());
  assert.equal(session.user.id, alice.user.id);
  assert.equal(session.user.tokenHash, undefined);
  assert.match(session.token, /^tmw_/);
  assert.equal((await authenticateToken(session.token)).id, alice.user.id);
  const waiting = await start(alice.token);
  const changed = await call("rotate", session.token, {});
  await assert.rejects(authenticateToken(session.token));
  await call("finish", changed.token, waiting, 400);
  assert.equal((await call("finish", "", await start())).user.id, alice.user.id);
  await prisma.user.update({ where: { id: alice.user.id }, data: { deactivatedAt: new Date().toISOString() } });
  await call("finish", "", await start(), 403);
  delete process.env.OIDC_CLIENT_SECRET;
  assert.deepEqual(await call("config"), { enabled: false });
  await prisma.$disconnect();
  console.log("PASS: discovery, PKCE, signed claims, linking, login, replay, conflicts, rotation and deactivation");
} finally {
  globalThis.fetch = original;
  rmSync(directory, { recursive: true, force: true });
}

import { ApiError, ok, readJson, route } from "@/lib/api";
import { authenticate, publicUser, tokenFromRequest } from "@/lib/auth";
import { read, write } from "@/lib/db";
import { exchangeOidc, oidcConfig, startOidc } from "@/lib/oidc";
import { assertRateLimit } from "@/lib/rate-limit";
import { toUserRecord } from "@/lib/store";
import { webSessionConfig } from "@/lib/web-session-config";
import { makeWebSession, sha256url } from "@/lib/yandex/protocol";

type Context = { params: Promise<{ action: string }> };
const bindingKey = (issuer: string, userId: string) => "oidc-user:" + sha256url(issuer) + ":" + userId;

function settings() {
  const web = webSessionConfig();
  const config = /^[a-f0-9]{64,}$/.test(web.sessionKey) && oidcConfig(web.origins);
  return { web, config };
}

async function account(request: Request) {
  if (tokenFromRequest(request).startsWith("tms_")) {
    throw new ApiError(403, "site_login_required", "Для привязки войдите на сайте мессенджера.");
  }
  return authenticate(request);
}

export const GET = route<Context>(async (request, { params }) => {
  assertRateLimit(request);
  const { action } = await params, { config } = settings();
  if (action === "config") return ok(config ? { enabled: true, issuer: config.issuer } : { enabled: false });
  if (action !== "link" || !config) throw new ApiError(404, "not_found", "Не найдено");
  const user = await account(request);
  const key = bindingKey(config.issuer, user.id);
  const entry = await read(db => db.replicationState.findUnique({ where: { key } }));
  return ok({ linked: !!entry });
});

export const POST = route<Context>(async (request, { params }) => {
  assertRateLimit(request);
  const { web, config } = settings(), { action } = await params;
  if (!config) throw new ApiError(503, "oidc_disabled", "Вход не настроен.");
  const origin = request.headers.get("origin");
  if (!origin || !config.origins.includes(origin)) throw new ApiError(403, "invalid_origin", "Источник входа не разрешён.");
  const body = await readJson(request, 8192);
  if (body.mode !== "login" && body.mode !== "link") throw new ApiError(400, "invalid_mode", "Неизвестный способ входа.");
  const actor = body.mode === "link" ? await account(request) : undefined;
  if (action === "start") return ok(await startOidc(config, origin, body.challenge, actor));
  if (action !== "finish") throw new ApiError(404, "not_found", "Не найдено");
  const subject = await exchangeOidc(config, origin, body, actor);

  // This provider has one authoritative binding registry on the primary server.
  // Only the resulting web session is portable across API channels.
  return ok(await write(async tx => {
    const records = tx.replicationState;
    const subjectKey = "oidc-subject:" + subject;
    const owner = await records.findUnique({ where: { key: subjectKey } });
    const userId: string | undefined = owner && JSON.parse(owner.body).userId;
    if (!actor && !userId) {
      throw new ApiError(404, "oidc_not_linked", "Аккаунт ещё не привязан. Войдите другим способом и привяжите его в настройках профиля.");
    }
    const user = await tx.user.findUnique({ where: { id: actor?.id ?? userId } });
    if (!user || user.deactivatedAt || (actor && user.tokenHash !== actor.tokenHash)) {
      throw new ApiError(403, "account_changed", "Аккаунт недоступен или изменился. Войдите заново.");
    }
    const key = bindingKey(config.issuer, user.id);
    const binding = await records.findUnique({ where: { key } });
    if (owner || binding) {
      if (userId !== user.id || !binding || JSON.parse(binding.body).subject !== subject) {
        throw new ApiError(409, "oidc_conflict", "Один из аккаунтов уже связан с другим профилем.");
      }
    } else {
      await records.create({ data: { key: subjectKey, body: JSON.stringify({ userId: user.id }) } });
      await records.create({ data: { key, body: JSON.stringify({ subject }) } });
    }
    if (actor) return { linked: true };
    return { user: publicUser(toUserRecord(user)), token: makeWebSession(user, web) };
  }));
});

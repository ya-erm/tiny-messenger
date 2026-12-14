import { ApiError, ok, readJson, route } from "@/lib/api";
import { authenticate } from "@/lib/auth";
import { pushConfiguration, sendPushToUser } from "@/lib/push";
import { assertPushTestRateLimit, assertRateLimit } from "@/lib/rate-limit";

const PUSH_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
]);

function testEndpoint(input: unknown) {
  if (typeof input !== "string" || input.length > 2048) {
    throw new ApiError(422, "invalid_push_endpoint", "Не найдена push-подписка этого устройства");
  }
  const url = URL.parse(input);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || url.hash
    || (!PUSH_HOSTS.has(url.hostname) && !url.hostname.endsWith(".push.apple.com") && !url.hostname.endsWith(".notify.windows.com"))) {
    throw new ApiError(422, "unsupported_push_endpoint", "Тестовая отправка для этой подписки недоступна");
  }
  return input;
}

export const POST = route(async request => {
  assertRateLimit(request, true);
  const user = await authenticate(request);
  assertPushTestRateLimit(request, user.id);
  if (!pushConfiguration().configured) {
    throw new ApiError(503, "push_not_configured", "Push-уведомления пока не настроены на сервере");
  }
  const endpoint = testEndpoint((await readJson(request)).endpoint);
  const result = await sendPushToUser(user.id, {
    kind: "test",
    title: "Тестовое уведомление",
    body: "Tiny Messenger проверяет доставку на это устройство.",
    tag: "tiny-messenger-test",
    url: "/",
  }, { endpoint });
  if (result.failed) throw new ApiError(502, "push_test_failed", "Не удалось отправить тестовое уведомление. Попробуйте ещё раз.");
  if (!result.sent) {
    throw new ApiError(409, "push_subscription_unavailable", "Подписка этого устройства недоступна. Отключите и снова включите уведомления.");
  }
  return ok({ accepted: true });
});

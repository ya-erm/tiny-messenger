import "server-only";
import type {YandexConfig} from "./protocol";
import { webSessionConfig } from "@/lib/web-session-config";

export function yandexConfig(): YandexConfig {
  return {
    ...webSessionConfig(),
    clientId: process.env.YANDEX_OAUTH_CLIENT_ID || "",
    clientSecret: process.env.YANDEX_OAUTH_CLIENT_SECRET || "",
  };
}

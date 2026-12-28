"use client";

import { useEffect, useRef, useState } from "react";
import { cacheProfile } from "@/lib/client-storage";
import { channelUrl, currentCredential, TOKEN_KEY } from "@/lib/client-transport";
import type { PublicUser } from "@/lib/types";

const FLOW_KEY = "tiny-messenger:v1:oidc-flow";
const LINKED_KEY = "tiny-messenger:v1:oidc-linked";

export function consumeOidcLink() {
  try {
    const linked = sessionStorage.getItem(LINKED_KEY) === "1";
    sessionStorage.removeItem(LINKED_KEY);
    return linked;
  } catch { return false; }
}

type Flow = { state: string; verifier: string; mode: "login" | "link"; issuer: string; returnUrl: string };
type Config = { enabled: boolean; issuer?: string };

async function call<T>(action: string, token = "", body?: object): Promise<T> {
  // Do not distribute the one-use code or provider credentials across replicas.
  const response = await fetch(channelUrl("/api/auth/oidc/" + action, "vps-1"), {
    method: body ? "POST" : "GET", cache: "no-store", redirect: "error",
    headers: { ...(token && { Authorization: "Bearer " + token }), ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(body ? 30000 : 8000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error?.message || "Не удалось выполнить вход.");
  return result.data;
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function start(issuer: string, token: string) {
  const mode = token ? "link" : "login";
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const { state, url } = await call<{ state: string; url: string }>("start", token, { mode, challenge });
  sessionStorage.setItem(FLOW_KEY, JSON.stringify({ state, verifier, mode, issuer, returnUrl: location.href } satisfies Flow));
  location.assign(url);
}

async function complete() {
  const query = new URLSearchParams(location.search);
  history.replaceState(null, "", location.pathname);
  const flow: Flow | null = JSON.parse(sessionStorage.getItem(FLOW_KEY) || "null");
  if (!flow || query.get("state") !== flow.state || (query.has("iss") && query.get("iss") !== flow.issuer)) {
    throw new Error("Запрос входа не найден. Начните заново в этом браузере.");
  }
  sessionStorage.removeItem(FLOW_KEY);
  if (query.has("error") || !query.get("code")) throw new Error("Вход отменён.");
  const token = currentCredential();
  const changed = "Аккаунт в этом браузере изменился. Повторите вход.";
  if (!!token !== (flow.mode === "link")) throw new Error(changed);
  const result = await call<{ user: PublicUser; token: string } | { linked: true }>("finish", token, {
    mode: flow.mode, state: flow.state, verifier: flow.verifier, code: query.get("code"),
  });
  if (currentCredential() !== token) throw new Error(changed);
  if ("token" in result) {
    localStorage.setItem(TOKEN_KEY, result.token);
    await cacheProfile(result.token, result.user).catch(() => {});
  } else {
    sessionStorage.setItem(LINKED_KEY, "1");
  }
  const target = new URL(flow.returnUrl);
  location.replace(target.origin === location.origin && !target.pathname.startsWith("/auth/") ? target.href : "/");
}

function message(error: unknown) {
  return error instanceof Error && error.name === "Error" ? error.message : "Сервис входа недоступен. Попробуйте позже.";
}

export function OidcAccount({ token = "", disabled }: { token?: string; disabled: boolean }) {
  const [issuer, setIssuer] = useState("");
  const [linked, setLinked] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setLinked(undefined);
    setError("");
    if (window.top !== window) return;
    void call<Config>("config").then(async config => {
      if (!active || !config.enabled || !config.issuer) return;
      setIssuer(config.issuer);
      if (token) {
        try {
          const status = await call<{ linked: boolean }>("link", token);
          if (active) setLinked(status.linked);
        } catch {
          if (active) setError("Не удалось проверить привязку. Попробуйте позже.");
        }
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [token]);
  if (!issuer) return null;
  const name = new URL(issuer).host;
  return <div className={token ? "settings-section yandex-section" : "yandex-login-section"}>
    {token && <><span className="field-label">{name}</span>
      <p className="form-hint">{linked ? "Аккаунт привязан. Можно входить без токена." : "Привяжите аккаунт для входа без токена."}</p></>}
    {!linked && <button type="button" className={token ? "secondary-button wide" : "secondary-button oidc-login-button"}
      disabled={disabled || busy || (!!token && linked === undefined)}
      onClick={() => {
        setBusy(true);
        setError("");
        void start(issuer, token).catch(reason => { setBusy(false); setError(message(reason)); });
      }}>
      {busy ? "Открываем…" : (token ? "Привязать " : "Войти через ") + name}
    </button>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>;
}

export function OidcCallback() {
  const started = useRef(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void complete().catch(reason => setError(message(reason)));
  }, []);
  return <main className="welcome-shell"><section className="welcome-card" aria-live="polite">
    <h1>Вход в Tiny Messenger</h1>
    {error ? <><p className="inline-error" role="alert">{error}</p><a href="/">Вернуться в мессенджер</a></> : <p>Проверяем подтверждение…</p>}
  </section></main>;
}

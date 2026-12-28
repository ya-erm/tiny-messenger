"use client";
import { useEffect, useRef } from "react";
import { STATIC_CLIENT } from "@/lib/client-transport";
import { createUpdateChecker } from "@/lib/app-updates";

const CHECK_INTERVAL = 5 * 60_000;
const RELOAD_KEY = "tiny-messenger:v1:update-reload";
const REFRESH_PARAM = "_tm_refresh";
const currentVersion = process.env.NEXT_PUBLIC_APP_VERSION || "";

async function loadVersion(signal: AbortSignal) {
  // Check the origin serving this client, independently of its API channel.
  const path = STATIC_CLIENT ? "/version.json" : "/api/version";
  const response = await fetch(`${path}?check=${Date.now()}`, { cache: "no-store", signal });
  if (!response.ok) return;
  const body = await response.json();
  const version = body.data?.version;
  if (body.ok && typeof version === "string" && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) return version;
}

function refresh(version: string) {
  // A normal reload may still hit an intermediary's cached copy of the HTML.
  const url = new URL(window.location.href);
  url.searchParams.set(REFRESH_PARAM, `${version}:${Date.now()}`);
  window.location.replace(url.href);
}

function hasDraft() {
  return Boolean(document.querySelector('.message-editor[data-empty="false"], .attachment-drafts'))
    || Array.from(document.querySelectorAll("textarea")).some(input => input.value.length > 0);
}

export function useAppUpdates(paused: boolean, notice: (text: string) => void) {
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const checking = useRef(false);
  const applyRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    const url = new URL(window.location.href);
    const target = url.searchParams.get(REFRESH_PARAM);
    if (!target) return;
    url.searchParams.delete(REFRESH_PARAM);
    window.history.replaceState(window.history.state, "", url.href);
    notice(target.split(":")[0] === currentVersion
      ? `Tiny Messenger обновлён · v${currentVersion}`
      : `Загрузилась версия ${currentVersion}. Обновление пока недоступно.`);
  }, [notice]);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    const controller = new AbortController();
    let disposed = false;
    let lastCheck = 0;
    const checker = createUpdateChecker({
      currentVersion,
      loadVersion: () => loadVersion(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])),
      canReload: () => !disposed && !checking.current && !pausedRef.current && document.visibilityState === "visible"
        && !document.querySelector('[role="dialog"], .modal-backdrop') && !hasDraft()
        && !document.activeElement?.matches('input, textarea, [contenteditable="true"]'),
      rememberReload: (version) => {
        try {
          const previous = JSON.parse(sessionStorage.getItem(RELOAD_KEY) || "null");
          if (previous?.version === version && Date.now() - previous.at < CHECK_INTERVAL) return false;
          sessionStorage.setItem(RELOAD_KEY, JSON.stringify({ version, at: Date.now() }));
          return true;
        } catch { return false; }
      },
      reload: refresh,
    });
    const check = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastCheck < 60000) return;
      lastCheck = Date.now(); void checker.check();
    };
    applyRef.current = checker.apply;
    check();
    const poll = window.setInterval(check, CHECK_INTERVAL);
    const idle = window.setInterval(checker.apply, 15000);
    document.addEventListener("visibilitychange", check); window.addEventListener("pageshow", check); window.addEventListener("online", check);
    return () => {
      disposed = true; controller.abort(); applyRef.current = undefined;
      window.clearInterval(poll); window.clearInterval(idle);
      document.removeEventListener("visibilitychange", check); window.removeEventListener("pageshow", check); window.removeEventListener("online", check);
    };
  }, []);
  useEffect(() => { if (!paused) applyRef.current?.(); }, [paused]);

  return async function reloadApplication() {
    if (checking.current) return;
    checking.current = true;
    try {
      if ("serviceWorker" in navigator) {
        void navigator.serviceWorker.getRegistration().then(reg => reg?.update()).catch(() => {});
      }
      const version = await loadVersion(AbortSignal.timeout(10000));
      if (!version) throw Error("Version unavailable");
      if (pausedRef.current || hasDraft()) {
        notice(version === currentVersion ? `Установлена актуальная версия ${currentVersion}`
          : `Доступна версия ${version}. Завершите текущую работу и нажмите на логотип ещё раз.`);
        return;
      }
      refresh(version);
    } catch {
      notice("Не удалось проверить обновления. Проверьте соединение и попробуйте ещё раз.");
    } finally {
      checking.current = false;
    }
  };
}

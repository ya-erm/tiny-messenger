"use client";

import { useEffect, useRef, useState } from "react";
import { chooseChannel } from "@/lib/client-transport";
import { forgetPendingRecovery, parseRecoveryLink, prepareRecoveryToken, recoverToken } from "@/lib/recovery-client";

export default function RecoverAccess() {
  const [link, setLink] = useState<ReturnType<typeof parseRecoveryLink>>();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ token: string; channel: string }>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef("");

  useEffect(() => {
    setLink(parseRecoveryLink(window.location.hash));
    setReady(true);
  }, []);

  async function restore() {
    if (!link || busy) return;
    setBusy(true);
    setError("");
    try {
      const token = pending.current || await prepareRecoveryToken(link.code);
      pending.current = token;
      const channel = await recoverToken(link, token);
      window.history.replaceState(null, "", window.location.pathname);
      setResult({ token, channel });
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function login() {
    if (!result) return;
    try {
      localStorage.setItem("tiny-messenger:v1:token", result.token);
      chooseChannel("auto");
      localStorage.setItem("tiny-messenger:v1:route", JSON.stringify({ mode: "auto", channel: result.channel, at: Date.now() }));
      forgetPendingRecovery();
      window.location.replace("/");
    } catch {
      setError("Браузер не смог сохранить токен. Скопируйте его и войдите по токену.");
    }
  }

  return <main className="welcome-shell recovery-shell">
    <section className="welcome-card" aria-labelledby="recovery-heading">
      <h2 id="recovery-heading">Восстановление доступа</h2>
      {!ready ? <p role="status">Загружаем ссылку…</p> : result ? <>
        <p className="form-hint">Сохраните новый токен для следующего входа.</p>
        <label className="field-label">Новый токен
          <input readOnly value={result.token} onFocus={event => event.currentTarget.select()} />
        </label>
        <button className="secondary-button recovery-copy" type="button" onClick={() => {
          void navigator.clipboard.writeText(result.token).then(() => setCopied(true)).catch(() => setError("Скопируйте токен из поля."));
        }}>{copied ? "Скопировано" : "Скопировать токен"}</button>
        <button className="primary-button wide" type="button" onClick={login}>Войти в Messenger</button>
      </> : link ? <>
        <p className="form-hint">После восстановления старый токен и сессии из предыдущего входа перестанут действовать по мере синхронизации каналов.</p>
        <button className="primary-button wide" type="button" disabled={busy} onClick={() => void restore()}>
          {busy ? "Восстанавливаем…" : "Восстановить доступ"}
        </button>
      </> : <p className="inline-error">Ссылка недействительна. Попросите администратора создать новую.</p>}
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
      {!result ? <p><a href="/">Вернуться в Messenger</a></p> : null}
    </section>
  </main>;
}

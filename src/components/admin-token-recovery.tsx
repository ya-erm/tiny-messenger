"use client";

import { useState } from "react";
import { fetchChannel } from "@/lib/client-transport";
import { recoveryLinkFromReceipt } from "@/lib/recovery-client";

export function AdminTokenRecovery({ userId }: { userId: string }) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  async function generate() {
    setBusy(true);
    setLink("");
    setCopied(false);
    setError("");
    try {
      const token = localStorage.getItem("tiny-messenger:v1:token");
      if (!token) throw Error("Войдите под аккаунтом администратора.");
      const response = await fetchChannel("/api/admin/token-recovery", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
        cache: "no-store",
      });
      const value = await response.json();
      if (!response.ok || !value.ok || value.data?.userId !== userId) {
        throw Error(value.error?.message || "Не удалось создать ссылку.");
      }
      setLink(recoveryLinkFromReceipt(value.data, response.url));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-token-recovery" aria-label="Восстановление доступа">
    <button className="secondary-button" type="button" disabled={busy} onClick={() => void generate()}>
      {busy ? "Создаём ссылку…" : "Создать ссылку восстановления"}
    </button>
    {link ? <>
      <p className="form-hint">Одноразовая ссылка действует 30 минут. Передайте её владельцу аккаунта.</p>
      <div className="admin-recovery-link">
        <input aria-label="Ссылка восстановления" type="text" readOnly value={link} onFocus={event => event.currentTarget.select()} />
        <button className="secondary-button" type="button" onClick={() => {
          void navigator.clipboard.writeText(link).then(() => setCopied(true)).catch(() => setError("Скопируйте ссылку из поля."));
        }}>{copied ? "Скопировано" : "Скопировать"}</button>
      </div>
    </> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
  </section>;
}

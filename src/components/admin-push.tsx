"use client";
import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { currentCredential, fetchChannel } from "@/lib/client-transport";
import type { adminPushHistory, adminSubscriptions } from "@/lib/push-history";
import type { AdminRange } from "@/lib/admin/time";

type Subscriptions = Awaited<ReturnType<typeof adminSubscriptions>>;
type History = Awaited<ReturnType<typeof adminPushHistory>>;
type Attempt = History["users"][number]["attempts"][number];

// The admin overview can come from any replica. Only the push server has receipts.
function usePushData<T extends Subscriptions | History>(path: string, revision: number) {
  const key = path + ":" + revision;
  const [state, setState] = useState<{key: string; data?: T; error?: string}>();
  useEffect(() => {
    const token = currentCredential();
    if (!path || !token) return;
    const controller = new AbortController();
    void fetchChannel("/api/admin/" + path, {
      cache: "no-store", signal: controller.signal, headers: {Authorization: "Bearer " + token},
    }, "vps-1").then(async response => {
      if (!response.ok) throw Error();
      const value = await response.json();
      if (!value.ok) throw Error();
      if (!controller.signal.aborted) setState({key, data: value.data});
    }).catch(() => {
      if (!controller.signal.aborted) setState({key, error: "Не удалось загрузить данные пушей. Попробуйте обновить страницу."});
    });
    return () => controller.abort();
  }, [key, path]);
  return state?.key === key ? state : undefined;
}

export function useSubscriptions(ready: boolean, revision: number) {
  return usePushData<Subscriptions>(ready ? "push-subscriptions" : "", revision);
}

export function usePushHistory(ids: string, range: AdminRange, revision: number) {
  const params = new URLSearchParams({users: ids, from: range.from, to: range.to});
  return usePushData<History>(ids ? "push-history?" + params : "", revision);
}

export function PushBadge({ subscriptions }: { subscriptions: Subscriptions["subscriptions"] }) {
  if (!subscriptions.length) return null;
  return <small className="admin-push-badge"><Bell size={11} aria-hidden/> {Array.from(new Set(subscriptions.map(row => row.provider))).join(", ")} · {subscriptions.length}</small>;
}

export function SubscriptionList({ subscriptions, date }: {
  subscriptions: Subscriptions["subscriptions"]; date: (at: string) => string;
}) {
  return <section className="admin-subscriptions">
    <strong><Bell size={14} aria-hidden/> Подписки на пуши · {subscriptions.length}</strong>
    {subscriptions.map(row => <div key={row.device}>
      <b>{row.provider} · {row.device.slice(0, 6)}</b>
      <span>Обновлена {date(row.updatedAt)}</span>
      {row.lastActiveAt && <span>Активность {date(row.lastActiveAt)}</span>}
    </div>)}
  </section>;
}

const kinds: Record<string, string> = {message_summary: "Сообщения", message: "Сообщение", voice_invite: "Звонок", test: "Тест", answer: "Ответ"};
const labels: Record<string, string> = {sent: "Отправка", accepted: "Принято сервисом", failed: "Ошибка отправки",
  expired: "Подписка истекла", received: "Получено", shown: "Показано", shown_silent: "Тихий показ", show_failed: "Ошибка показа"};

function stages(a: Attempt) {
  return [
    {at: a.sentAt, type: "sent"},
    ...(a.result && a.responseAt ? [{at: a.responseAt, type: a.result}] : []),
    ...(a.receivedAt ? [{at: a.receivedAt, type: "received"}] : []),
    ...(a.display && a.displayAt ? [{at: a.displayAt, type: a.display}] : []),
  ];
}

export function PushLane({ row, from, to, timeZone }: {
  row: History["users"][number]; from: number; to: number; timeZone: string;
}) {
  const [selected, select] = useState<string>();
  const clock = new Intl.DateTimeFormat("ru-RU", { timeZone, day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 });
  const format = (at: string) => clock.format(new Date(at));
  // Separate stages vertically so even a sub-second delivery remains readable at month scale.
  const lanes = [
    {label: "Отправка", types: ["sent"]},
    {label: "Ответ сервиса", types: ["accepted", "expired", "failed"]},
    {label: "Получение", types: ["received"]},
    {label: "Показ", types: ["shown", "shown_silent", "show_failed"]},
  ];
  const marks = row.attempts.flatMap(attempt => stages(attempt).map(stage => ({
    ...stage, attempt, position: (Date.parse(stage.at) - from) / Math.max(1, to - from),
  }))).filter(mark => mark.position >= 0 && mark.position <= 1);
  if (!marks.length && !row.truncated) return null;
  let details: Attempt[] = [];
  const lines = lanes.map(lane => {
    const groups: (typeof marks)[] = [];
    for (const mark of marks.filter(m => lane.types.includes(m.type)).sort((a,b) => a.position - b.position)) {
      const last = groups.at(-1);
      if (last && mark.position - last[0].position < .05) last.push(mark);
      else groups.push([mark]);
    }
    return <div className="admin-push-line" key={lane.label}><span>{lane.label}</span>
      {groups.map(group => {
        const first = group[0], key = lane.label + first.at;
        const failure = group.some(m => ["expired","failed","show_failed"].includes(m.type));
        const hint = group.length === 1 ? labels[first.type] + " · " + format(first.at)
          : lane.label + " · " + group.length + " · " + format(first.at) + " — " + format(group[group.length - 1].at);
        if (selected === key) details = group.map(m => m.attempt);
        return <button type="button" key={key} className={failure ? "failed" : first.type}
          style={{left: (first.position * 100) + "%"}} title={hint} aria-label={hint} aria-expanded={selected === key}
          onClick={() => select(selected === key ? undefined : key)}>{group.length > 1 ? group.length : failure ? "!" : ""}</button>;
      })}
    </div>;
  });
  return <section className="admin-push-lane" aria-label="Доставка пушей">
    <strong><Bell size={12} aria-hidden/> Пуши · {new Set(marks.map(m => m.attempt)).size}</strong>
    {lines}
    {details.length > 0 && <div className="admin-push-details">
      <button type="button" onClick={() => select(undefined)}>Закрыть</button>
      {details.map((a, index) => <article key={index}>
        <strong>{kinds[a.kind] || "Пуш"} · {a.provider} · {a.device.slice(0, 6)}</strong>
        {stages(a).map(({at, type}) => <span key={type}>{labels[type]}{type === a.result && a.status ? " · HTTP " + a.status : ""} <time dateTime={at}>{format(at)}</time></span>)}
        {!a.display && a.result !== "failed" && a.result !== "expired" && <span>Нет подтверждения показа</span>}
      </article>)}
    </div>}
    {row.truncated && <p>Показаны последние {row.attempts.length} попыток за период.</p>}
  </section>;
}

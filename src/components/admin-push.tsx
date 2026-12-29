"use client";
import { Bell } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
const labels: Record<string, string> = {response: "Ответ сервиса", display: "Показ", sent: "Отправка", accepted: "Принято сервисом", failed: "Ошибка отправки",
  expired: "Подписка истекла", received: "Получено", shown: "Показано", shown_silent: "Тихий показ", show_failed: "Ошибка показа"};

function stages(a: Attempt) {
  return [
    {at: a.sentAt, type: "sent"},
    {at: a.responseAt, type: a.result || "response"},
    {at: a.receivedAt, type: "received"},
    {at: a.displayAt, type: a.display || "display"},
  ];
}

type Cluster = {position: number; attempts: Set<Attempt>; types: Set<string>};

function clusters(attempts: Attempt[], from: number, to: number, width: number) {
  const marks = attempts.flatMap(attempt => stages(attempt).flatMap(({at, type}) => {
    if (!at) return [];
    const position = (Date.parse(at) - from) / Math.max(1, to - from);
    return position >= 0 && position <= 1 ? [{position, type, attempt}] : [];
  })).sort((a, b) => a.position - b.position);
  const groups: Cluster[] = [];
  for (const mark of marks) {
    let group = groups.at(-1);
    if (!group || (mark.position - group.position) * width >= 32) {
      group = {position: mark.position, attempts: new Set(), types: new Set()};
      groups.push(group);
    }
    group.attempts.add(mark.attempt);
    group.types.add(mark.type);
  }
  return {groups, total: new Set(marks.map(mark => mark.attempt)).size};
}

function PushMarker({group, clock}: {group: Cluster; clock: Intl.DateTimeFormat}) {
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const attempts = [...group.attempts];
  const failure = ["failed", "expired", "show_failed"].some(type => group.types.has(type));
  function show() {
    clearTimeout(timer.current);
    setOpen(true);
  }
  function leave() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), 140);
  }
  useLayoutEffect(() => {
    const anchor = button.current, popup = card.current;
    if (!open || !anchor || !popup) return;
    const rect = anchor.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 16, above = rect.top - 16;
    const down = below >= popup.offsetHeight || below >= above;
    popup.style.maxHeight = Math.min(340, Math.max(above, below)) + "px";
    popup.style.left = Math.max(8, Math.min(rect.left + rect.width / 2 - popup.offsetWidth / 2,
      window.innerWidth - popup.offsetWidth - 8)) + "px";
    popup.style.top = (down ? rect.bottom + 8 : rect.top - popup.offsetHeight - 8) + "px";
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && (popup.contains(event.target) || anchor.contains(event.target))) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
      if (document.activeElement !== anchor || popup.scrollHeight <= popup.clientHeight) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        popup.scrollBy(0, event.key === "ArrowDown" ? 80 : -80);
      }
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return <>
    <button ref={button} type="button" className="admin-push-marker"
      style={{left: "clamp(3px, " + group.position * 100 + "%, 100% - 3px)"}}
      aria-label={"Пуши · " + attempts.length + " · " + clock.format(new Date(attempts[0].sentAt))}
      aria-describedby={open ? id : undefined} aria-expanded={open}
      onPointerEnter={event => { if (event.pointerType === "mouse") show(); }}
      onPointerLeave={event => { if (event.pointerType === "mouse") leave(); }}
      onFocus={show} onBlur={leave} onClick={show}>
      {attempts.length > 1 ? <b className={failure ? "failed" : ""}>{attempts.length}</b> :
        stages(attempts[0]).filter(s => group.types.has(s.type)).map(s => <i key={s.type} className={s.type}/>)}
    </button>
    {open && createPortal(<div className="admin-push-details" id={id} role="tooltip" ref={card}
      onPointerEnter={show} onPointerLeave={event => { if (event.pointerType === "mouse") leave(); }}>
      {attempts.map((a, index) => <article key={index}>
        <strong>{kinds[a.kind] || "Пуш"} · {a.provider} · {a.device.slice(0, 6)}</strong>
        {stages(a).map(({at, type}) => <span key={type}>
          <i className={at ? type : "missing"}/>{labels[type]}{type === a.result && a.status ? " · HTTP " + a.status : ""}
          {at ? <time dateTime={at}>{clock.format(new Date(at))}</time> : <em>Нет данных</em>}
        </span>)}
      </article>)}
    </div>, document.body)}
  </>;
}

export function PushLane({ row, from, to, timeZone }: {
  row: History["users"][number]; from: number; to: number; timeZone: string;
}) {
  const line = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(480);
  const clock = useMemo(() => new Intl.DateTimeFormat("ru-RU", { timeZone, day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 }), [timeZone]);
  const {groups, total} = useMemo(() => clusters(row.attempts, from, to, width), [row, from, to, width]);
  useEffect(() => {
    if (!line.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(line.current);
    return () => observer.disconnect();
  }, [total]);
  if (!total && !row.truncated) return null;
  return <section className="admin-push-lane" aria-label="Доставка пушей">
    <strong><Bell size={12} aria-hidden/> Пуши · {total}</strong>
    <div className="admin-push-line" ref={line}>
      {groups.map(group => <PushMarker key={group.position} group={group} clock={clock}/>)}
    </div>
    {row.truncated && <p>Показаны последние {row.attempts.length} попыток за период.</p>}
  </section>;
}

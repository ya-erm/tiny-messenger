"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { API_CHANNELS, CHANNEL_OPTIONS, ROUTE_EVENT, transportStatus, checkChannels, selectedMode, CHANNEL_EVENT, CHANNEL_KEY, chooseChannel, type ChannelId } from "@/lib/client-transport";
import { queuedMutations, retryQueuedMutations, STORAGE_EVENT } from "@/lib/client-storage";

export function ApiChannelSelector({ userId, autoCheck = false, hidden = false }: { userId?: string; autoCheck?: boolean; hidden?: boolean }) {
  const selectId = useId();
  const [channel, setChannel] = useState<ChannelId>("default");
  const [activeAlias,setActiveAlias]=useState("");
  const [pending, setPending] = useState(0);
  const [failed, setFailed] = useState(0);
  const [checking, setChecking] = useState(false);
  const [measurements, setMeasurements] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    const update = () => {
      setChannel(selectedMode());const active=transportStatus();const target=API_CHANNELS.find(item=>item.id===active.channel);setActiveAlias(target ? `${target.name} · ${target.alias}` : "");
      if (userId) void queuedMutations(userId).then((rows) => {
        if (!cancelled) { setPending(rows.filter((row) => row.state !== "accepted").length); setFailed(rows.filter((row) => row.state === "failed").length); }
      }).catch(() => {});
    };
    const storage = (event: StorageEvent) => { if (event.key === CHANNEL_KEY) update(); };
    update(); window.addEventListener(ROUTE_EVENT,update); window.addEventListener(CHANNEL_EVENT, update); window.addEventListener(STORAGE_EVENT, update); window.addEventListener("storage", storage);
    return () => { cancelled = true; window.removeEventListener(ROUTE_EVENT,update);window.removeEventListener(CHANNEL_EVENT, update); window.removeEventListener(STORAGE_EVENT, update); window.removeEventListener("storage", storage); };
  }, [userId]);
  const mounted = useRef(false);
  const measuring = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const measure = useCallback(async (updateRoute = true) => {
    if (measuring.current) return;
    measuring.current = true;
    setChecking(true);setMeasurements({});
    try {
      await checkChannels(item => {
        if (mounted.current) setMeasurements(previous => ({...previous, [item.channel]: item.ok ? `${item.latencyMs} мс` : "Нет ответа"}));
      }, {updateRoute,reason:updateRoute?"manual":"settings"});
    } finally {
      measuring.current = false;
      if (mounted.current) setChecking(false);
    }
  }, []);
  useEffect(() => {
    if (autoCheck) void measure(false);
  }, [autoCheck, measure]);

  return <section hidden={hidden} className="settings-section api-channel-settings" aria-label="Канал связи">
    <label className="field-label" htmlFor={selectId}>Канал связи</label>
    <div className="api-channel-controls">
      <div className="api-channel-select">
      <select id={selectId} value={channel} onChange={(event) => { const id = event.target.value as ChannelId; chooseChannel(id); setChannel(id); }}>
        {CHANNEL_OPTIONS.map((item) => <option key={item.id} value={item.id}>{item.name}{"alias" in item ? ` · ${item.alias}` : ""}</option>)}
      </select>
      </div>
      <button type="button" className="secondary-button" disabled={checking} onClick={() => { void measure(); }}>{checking ? "Проверяем…" : "Проверить"}</button>
    </div>
    {["auto","default"].includes(channel)?<p className="form-hint" role="status">Используется: {activeAlias||"Определяем…"}</p>:null}
    <ul className="api-channel-measurements" aria-live="polite">{API_CHANNELS.map((item) => <li key={item.id}><span>{item.name} <small className="api-channel-alias">{item.alias}</small></span><span>{measurements[item.id] || (checking ? "Проверяем…" : "Не проверен")}</span></li>)}</ul>
    {pending > 0 ? <div className="api-channel-queue" role="status">На устройстве ожидают отправки: {pending}{failed ? `, с ошибкой: ${failed}` : ""}.
      <button type="button" className="secondary-button" onClick={() => { if (userId) void retryQueuedMutations(userId); }}>Повторить отправку</button>
    </div> : null}
  </section>;
}

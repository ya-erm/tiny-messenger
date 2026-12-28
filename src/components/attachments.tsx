"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { attachmentPreview, formatFileSize, type AttachmentInfo, type AttachmentLimits } from "@/lib/attachment-types";
import {imageSource} from "@/lib/image-cache";
import {imageThumbnail} from "@/lib/image-thumbnail";
import { prepareAttachment, type AttachmentMode } from "@/lib/prepare-attachment";

export type AttachmentRequest = <T>(path: string, init?: RequestInit) => Promise<T>;
type Upload = { url: string; headers: Record<string, string>; expiresAt: string };
type DraftFile = { localId: string; file: File; requestId: string; id?: string; uploaded?: boolean; progress: number; state: "preparing" | "uploading" | "ready" | "error"; error?: string; preparationNote?: string; originalSize?: number };
type Job = { item: DraftFile; original: File; mode: AttachmentMode; prepared?: boolean; thumbnails?:boolean; thumbnail?:Blob; canceled: boolean; preparation: AbortController; xhr?: XMLHttpRequest };

export function useAttachmentDraft(chat: { kind: "peer" | "group"; id: string }, request: AttachmentRequest) {
  const [files, setFiles] = useState<DraftFile[]>([]);
  const [selectionError, setSelectionError] = useState("");
  const jobs = useRef(new Map<string, Job>());
  const preparationQueue = useRef<Promise<void>>(Promise.resolve());
  const scope = `${chat.kind}:${chat.id}`;
  useEffect(() => {
    const current = jobs.current;
    setFiles([]);
    setSelectionError("");
    return () => {
      for (const job of current.values()) {
        job.canceled = true; job.preparation.abort(); job.xhr?.abort();
        if (job.item.id) void request(`/api/attachments/uploads/${job.item.id}`, { method: "DELETE" }).catch(() => {});
      }
      current.clear();
    };
  }, [scope, request]);

  function update(job: Job, patch: Partial<DraftFile>) {
    Object.assign(job.item, patch);
    if (!job.canceled) setFiles((old) => old.map((item) => item.localId === job.item.localId ? { ...job.item } : item));
  }
  async function run(job: Job) {
    update(job, { state: job.prepared ? "uploading" : "preparing", error: undefined });
    try {
      if (!job.prepared) {
        // One decoder/canvas at a time, even when several photos are selected.
        const prepare = preparationQueue.current.then(async () => {
          if (job.canceled) return;
          const result = await prepareAttachment(job.original, job.mode, job.preparation.signal);
          if (job.canceled) return;
          if(job.thumbnails)job.thumbnail=await imageThumbnail(result.file,job.preparation.signal);
          update(job, { file: result.file, preparationNote: result.note, originalSize: result.originalSize });
          job.prepared = true;
        });
        preparationQueue.current = prepare.catch(() => {});
        await prepare;
      }
      if (job.canceled) return;
      update(job, { state: "uploading" });
      if (!job.item.uploaded) {
        const response = await request<{ attachment: AttachmentInfo; upload: Upload | null; thumbnailUpload?:Upload|null }>("/api/attachments/uploads", {
          method: "POST", body: JSON.stringify({ chatKind: chat.kind, chatId: chat.id, name: job.item.file.name, size: job.item.file.size, contentType: job.item.file.type, clientRequestId: job.item.requestId, thumbnailSize:job.thumbnail?.size }),
        });
        job.item.id = response.attachment.id;
        if (job.canceled) {
          void request(`/api/attachments/uploads/${job.item.id}`, { method: "DELETE" }).catch(() => {});
          return;
        }
        if (response.upload) {
          await new Promise<void>((resolve, reject) => {
            const xhr = new XMLHttpRequest(); job.xhr = xhr;
            // This is a separate S3 origin. Never use the authenticated TM
            // request helper or add its Authorization header here.
            xhr.open("PUT", response.upload!.url);
            xhr.timeout = Math.max(1000, Date.parse(response.upload!.expiresAt) - Date.now());
            for (const [name, value] of Object.entries(response.upload!.headers)) xhr.setRequestHeader(name, value);
            xhr.upload.onprogress = (event) => { if (event.lengthComputable) update(job, { progress: Math.round(event.loaded / Math.max(1, event.total) * 100) }); };
            xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Хранилище отклонило загрузку. Повторите попытку."));
            xhr.onerror = () => reject(new Error("Не удалось загрузить файл. Проверьте соединение."));
            xhr.ontimeout = () => reject(new Error("Время загрузки истекло. Выберите файл заново."));
            xhr.onabort = () => reject(new Error("Загрузка отменена"));
            xhr.send(job.item.file);
          });
        }
        if(response.thumbnailUpload&&job.thumbnail&&!job.canceled){
          try{await fetch(response.thumbnailUpload.url,{method:"PUT",headers:response.thumbnailUpload.headers,body:job.thumbnail,signal:job.preparation.signal});}catch{/* The original remains sendable if optional preview transfer fails. */}
        }
        job.item.uploaded = true;
      }
      if (job.canceled) return;
      await request(`/api/attachments/uploads/${job.item.id}/complete`, { method: "POST" });
      update(job, { state: "ready", progress: 100 });
    } catch (error) { update(job, { state: "error", error: (error as Error).message }); }
    finally { job.xhr = undefined; }
  }
  function add(selected: File[], maximum: number, mode: AttachmentMode = "file", thumbnails=false) {
    const free = Math.max(0, maximum - jobs.current.size);
    for (const file of selected.slice(0, free)) {
      const item: DraftFile = { localId: crypto.randomUUID(), requestId: crypto.randomUUID(), file, progress: 0, state: "preparing" };
      const job: Job = { item, original: file, mode, thumbnails, canceled: false, preparation: new AbortController() };
      jobs.current.set(item.localId, job);
      setFiles((old) => [...old, item]);
      void run(job);
    }
  }
  function select(selected: File[], limits: AttachmentLimits, mode: AttachmentMode = "file") {
    if (!limits.enabled || !selected.length) return;
    if (selected.some((file) => file.size > limits.maxFileBytes)) { setSelectionError(`Файл превышает ${formatFileSize(limits.maxFileBytes)}`); return; }
    if (selected.length + jobs.current.size > limits.maxFilesPerMessage) { setSelectionError(`Можно прикрепить до ${limits.maxFilesPerMessage} файлов`); return; }
    setSelectionError(""); add(selected, limits.maxFilesPerMessage, mode, !!limits.thumbnails);
  }
  function remove(localId: string) {
    const job = jobs.current.get(localId);
    if (!job) return;
    job.canceled = true; job.preparation.abort(); job.xhr?.abort();
    if (job.item.id) void request(`/api/attachments/uploads/${job.item.id}`, { method: "DELETE" }).catch(() => {});
    jobs.current.delete(localId);
    setSelectionError("");
    setFiles((old) => old.filter((item) => item.localId !== localId));
  }
  async function retry(localId: string) {
    const job = jobs.current.get(localId);
    if (!job || job.item.state !== "error") return;
    update(job, { state: "uploading" });
    // A successful PUT followed by an API/network failure retries only
    // complete; its idempotency also recovers a lost complete response.
    if (!job.item.uploaded && job.item.id) {
      try { await request(`/api/attachments/uploads/${job.item.id}`, { method: "DELETE" }); }
      catch (error) { update(job, { state: "error", error: (error as Error).message }); return; }
      job.item.id = undefined; job.item.requestId = crypto.randomUUID();
    }
    if (job.canceled) return;
    void run(job);
  }
  function clearSent() { jobs.current.clear(); setFiles([]); setSelectionError(""); }
  return { files, select, selectionError, remove, retry, clearSent, ids: files.filter((item) => item.state === "ready" && item.id).map((item) => item.id!), blocked: files.some((item) => item.state !== "ready") };
}

function AttachmentViewer({ name, src, thumbnail, error, onError, onClose, children }: {
  name: string;
  src: string;
  thumbnail?: string;
  error?: string;
  onError: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [decoded, setDecoded] = useState("");
  const ready = !!src && decoded === src;
  const loading = !children && !ready && !error;
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);

  async function reveal(image: HTMLImageElement) {
    // Keep the thumbnail visible until the full image is ready to paint.
    try { await image.decode(); } catch { /* An already loaded image can still be displayed. */ }
    if (image.isConnected && image.naturalWidth) setDecoded(src);
  }

  return <dialog ref={dialog} className={children ? "attachment-viewer" : "attachment-viewer image-viewer"}
    aria-label={name} aria-busy={loading} onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <div className="attachment-viewer-bar">
      <strong>{name}</strong>
      <button type="button" onClick={() => dialog.current?.close()} aria-label="Закрыть предпросмотр">×</button>
    </div>
    {children ?? <div className="image-viewer-stage">
      {!ready && thumbnail && thumbnail !== src ? <img className="image-viewer-placeholder" src={thumbnail} alt="" referrerPolicy="no-referrer" /> : null}
      {src ? <img key={src} src={src} alt={name} referrerPolicy="no-referrer" style={{ opacity: ready ? 1 : 0 }}
        onLoad={(event) => void reveal(event.currentTarget)} onError={onError} /> : null}
      {loading ? <span className="image-viewer-spinner" role="status" aria-label="Загрузка изображения" /> : null}
    </div>}
    {error ? <div className="attachment-viewer-error" role="alert">{error}</div> : null}
  </dialog>;
}

function DraftImage({ file }: { file: File }) {
  const [src, setSrc] = useState("");
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Preparation may replace the original with a compressed file while the viewer is open.
    const url = URL.createObjectURL(file);
    setSrc(url);
    setFailed(false);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  if (!src) return null;
  return <>
    <button type="button" className="attachment-thumbnail" aria-label={`Открыть ${file.name}`} onClick={() => setOpen(true)}>
      {failed ? <span aria-hidden="true">▧</span> : <img src={src} alt="" onError={() => setFailed(true)} />}
    </button>
    {open ? <AttachmentViewer name={file.name} src={src} error={failed ? "Не удалось открыть изображение." : ""}
      onError={() => setFailed(true)} onClose={() => setOpen(false)} /> : null}
  </>;
}

export function AttachmentDrafts({ draft, disabled }: { draft: ReturnType<typeof useAttachmentDraft>; disabled: boolean }) {
  if (!draft.files.length && !draft.selectionError) return null;
  return <div className="attachment-drafts">
    {draft.selectionError ? <p className="attachment-error" role="alert">{draft.selectionError}</p> : null}
    {draft.files.map((item) => <div className="attachment-draft" key={item.localId}>
      {attachmentPreview(item.file.type) === "image" ? <DraftImage file={item.file} /> : null}
      <div className="attachment-copy"><strong data-tooltip={item.file.name}>{item.file.name}</strong><small>{item.originalSize ? `${formatFileSize(item.originalSize)} → ` : ""}{formatFileSize(item.file.size)} · {item.state === "preparing" ? "Подготавливаем файл…" : item.state === "ready" ? "Готов к отправке" : item.state === "error" ? item.error : item.progress === 100 ? "Проверяем файл…" : `Загрузка ${item.progress}%`}</small>{item.preparationNote ? <small>{item.preparationNote}</small> : null}{item.state === "uploading" ? <progress value={item.progress} max={100} aria-label={`Загрузка ${item.file.name}`} /> : null}</div>
      {item.state === "error" ? <button type="button" disabled={disabled} onClick={() => void draft.retry(item.localId)}>Повторить</button> : null}
      <button type="button" disabled={disabled} onClick={() => draft.remove(item.localId)} aria-label={`Убрать ${item.file.name}`}>×</button>
    </div>)}
  </div>;
}

export function AttachmentCard({ file, request, disabled, meta, userId }: { userId:string; file: AttachmentInfo; request: AttachmentRequest; disabled: boolean; meta?: ReactNode }) {
  const card = useRef<HTMLDivElement>(null);
  const thumbnailRelease=useRef<(()=>void)|undefined>(undefined),imageRelease=useRef<(()=>void)|undefined>(undefined);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;thumbnailRelease.current?.();imageRelease.current?.();};},[]);
  const [thumbnail, setThumbnail] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const resumeAt = useRef(0);
  const retried = useRef(false);
  const previewSequence=useRef(0);
  useEffect(() => {
    if (file.preview !== "image" || disabled || !card.current) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void imageSource(userId,file,request,true)
        .then((result) => { if (!controller.signal.aborted) {thumbnailRelease.current?.();thumbnailRelease.current=result.release;setThumbnail(result.url);} else result.release(); }).catch(() => {});
    }, { rootMargin: "80px" });
    observer.observe(card.current);
    return () => { observer.disconnect(); controller.abort(); };
  }, [file.id, file.preview, file.hasThumbnail, disabled, request, userId]);
  async function link(preview: boolean) {
    return request<{ url: string; expiresAt: string }>(`/api/attachments/${file.id}/url?mode=${preview ? "preview" : "download"}`);
  }
  async function download() {
    setError(""); setBusy(true);
    try {
      const { url: downloadUrl } = await link(false);
      const anchor = document.createElement("a"); anchor.href = downloadUrl; anchor.rel = "noreferrer"; anchor.referrerPolicy = "no-referrer";
      document.body.append(anchor); anchor.click(); anchor.remove();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function preview(refresh = false) {
    const attempt=++previewSequence.current;
    setError(""); setBusy(true);
    if (!refresh) { retried.current = false; resumeAt.current = 0; }
    if (file.preview === "image") {
      setUrl("");
      setViewing(true);
    }
    try {
      const response = file.preview==="image"?(!file.hasThumbnail&&thumbnail&&!refresh?{url:thumbnail}:await imageSource(userId,file,request)):await link(true);
      if(!mounted.current||attempt!==previewSequence.current){if("release" in response)response.release();return;}
      imageRelease.current?.();imageRelease.current="release" in response?response.release:undefined;setUrl(response.url);
      setViewing(true);
    } catch (cause) {if(attempt===previewSequence.current)setError((cause as Error).message);}
    finally {if(attempt===previewSequence.current)setBusy(false);}
  }
  function mediaError() {
    if (retried.current) { setError("Не удалось открыть предпросмотр. Файл можно скачать."); return; }
    retried.current = true; resumeAt.current = video.current?.currentTime || 0; void preview(true);
  }
  function close() {
    previewSequence.current++;
    setViewing(false);
    setBusy(false);
    imageRelease.current?.();
    imageRelease.current = undefined;
    video.current?.pause();
    setUrl("");
  }
  return <div ref={card} className={`attachment-card${file.preview === "image" ? " attachment-image-card" : ""}`} onClick={(event) => { if (!disabled) event.stopPropagation(); }} onContextMenu={(event) => event.stopPropagation()} onPointerDown={(event) => { if (!disabled) event.stopPropagation(); }}>
    {file.preview === "image" ? <>
      <div className="attachment-image-header">
        <div className="attachment-image-title"><strong data-tooltip={file.originalName}>{file.originalName}</strong><small className="attachment-image-size">{formatFileSize(file.size)}</small>{meta}</div>
        <button type="button" className="attachment-download" disabled={disabled || busy} onClick={() => void download()} aria-label={`Скачать ${file.originalName}`} data-tooltip="Скачать">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" /></svg>
        </button>
      </div>
      <button type="button" className="attachment-thumbnail" disabled={disabled || busy} aria-label={`Открыть ${file.originalName}`} data-tooltip="Открыть изображение" onClick={() => void preview()}>
        {thumbnail ? <img src={thumbnail} alt={file.originalName} referrerPolicy="no-referrer" onError={() => setThumbnail("")} /> : <span className="attachment-image-placeholder" aria-hidden="true">▧</span>}
      </button>
      {error ? <p className="attachment-error" role="alert">{error}</p> : null}
    </> : <>
      <span className="attachment-symbol" aria-hidden="true">{file.preview === "video" ? "▷" : "↧"}</span>
      <div className="attachment-copy"><strong data-tooltip={file.originalName}>{file.originalName}</strong><small>{formatFileSize(file.size)}</small><div className="attachment-actions">
        {file.preview ? <button type="button" disabled={disabled || busy} onClick={() => void preview()}>Смотреть видео</button> : null}
        <button type="button" disabled={disabled || busy} onClick={() => void download()}>Скачать</button>
      </div>{error ? <p className="attachment-error" role="alert">{error}</p> : null}</div>
    </>}
    {viewing ? <AttachmentViewer name={file.originalName} src={url} thumbnail={thumbnail} error={error} onError={mediaError} onClose={close}>
      {url && file.preview === "video" ? <video ref={video} src={url} controls playsInline preload="metadata" onError={mediaError} onLoadedMetadata={() => { if (resumeAt.current && video.current) video.current.currentTime = resumeAt.current; }} /> : null}
    </AttachmentViewer> : null}
  </div>;
}

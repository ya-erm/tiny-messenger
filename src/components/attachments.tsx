"use client";

import { ArrowRightLeft, ChevronLeft, ChevronRight, Download, File as FileIcon, FileVideo, ImageIcon, ImageOff, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { attachmentPreview, formatFileSize, type AttachmentInfo, type AttachmentLimits } from "@/lib/attachment-types";
import {imageSource} from "@/lib/image-cache";
import {imageThumbnail} from "@/lib/image-thumbnail";
import { prepareAttachment, type AttachmentMode } from "@/lib/prepare-attachment";

export type AttachmentRequest = <T>(path: string, init?: RequestInit) => Promise<T>;
type Upload = { url: string; headers: Record<string, string>; expiresAt: string };
type DraftFile = { localId: string; file: File; requestId: string; replaces?: string; id?: string; uploaded?: boolean; progress: number; state: "preparing" | "uploading" | "ready" | "error"; error?: string; preparationNote?: string; originalSize?: number };
type Job = { item: DraftFile; original: File; mode: AttachmentMode; prepared?: boolean; thumbnails?:boolean; thumbnail?:Blob; canceled: boolean; preparation: AbortController; xhr?: XMLHttpRequest };

export function useAttachmentDraft(chat: { kind: "peer" | "group"; id: string }, request: AttachmentRequest, editing?: { id: string; attachments?: AttachmentInfo[] } | null) {
  const [files, setFiles] = useState<DraftFile[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const originals = (editing?.attachments ?? []).filter(file => !removed.includes(file.id));
  const fileCount = originals.length + files.filter(item => !item.replaces).length;
  const [selectionError, setSelectionError] = useState("");
  const jobs = useRef(new Map<string, Job>());
  const preparationQueue = useRef<Promise<void>>(Promise.resolve());
  const scope = `${chat.kind}:${chat.id}:${editing?.id ?? ""}`;
  useEffect(() => {
    const current = jobs.current;
    setFiles([]);
    setRemoved([]);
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
  function select(selected: File[], limits: AttachmentLimits, mode: AttachmentMode = "file", replaces?: string) {
    if (!limits.enabled || !selected.length) return;
    if (selected.some((file) => file.size > limits.maxFileBytes)) { setSelectionError(`Файл превышает ${formatFileSize(limits.maxFileBytes)}`); return; }
    if (replaces) {
      const previous = files.find(item => item.replaces === replaces);
      if (previous) remove(previous.localId);
    }
    const additions = Array.from(jobs.current.values()).filter(job => !job.item.replaces).length;
    if (!replaces && selected.length + additions + originals.length > limits.maxFilesPerMessage) { setSelectionError(`Можно прикрепить до ${limits.maxFilesPerMessage} файлов`); return; }
    setSelectionError("");
    for (const file of selected) {
      const item: DraftFile = { localId: crypto.randomUUID(), requestId: crypto.randomUUID(), replaces, file, progress: 0, state: "preparing" };
      const job: Job = { item, original: file, mode, thumbnails: limits.thumbnails, canceled: false, preparation: new AbortController() };
      jobs.current.set(item.localId, job);
      setFiles((old) => [...old, item]);
      void run(job);
    }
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
  function clearSent() {
    // A save can finish after switching chats or opening another editor.
    const sent = new Set(files.map(item => item.localId));
    for (const id of sent) jobs.current.delete(id);
    setFiles(current => current.filter(item => !sent.has(item.localId)));
    setSelectionError("");
  }
  function removeOriginal(id: string) {
    setRemoved(old => [...old, id]);
    setSelectionError("");
  }
  function restoreLast() {
    setRemoved(old => old.slice(0, -1));
    setSelectionError("");
  }
  return { files, originals, removed, removeOriginal, restoreLast, fileCount, select, selectionError, remove, retry, clearSent,
    ids: files.filter((item) => item.state === "ready" && item.id).map((item) => item.id!), blocked: files.some((item) => item.state !== "ready") };
}

type GalleryNavigation = { index: number; count: number; select: (index: number) => void };

function AttachmentViewer({ name, src, thumbnail, error, onError, onClose, navigation, actions, children }: {
  name: string;
  src: string;
  thumbnail?: string;
  error?: string;
  onError: () => void;
  onClose: () => void;
  navigation?: GalleryNavigation;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const swipe = useRef<Pick<React.Touch, "identifier" | "clientX" | "clientY"> | null>(null);
  const gallery = navigation && navigation.index >= 0 && navigation.count > 1 ? navigation : null;
  const [decoded, setDecoded] = useState("");
  const ready = !!src && decoded === src;
  const loading = !children && !ready && !error;
  useLayoutEffect(() => {
    const viewer = dialog.current;
    if (!viewer) return;
    viewer.showModal();
    viewer.focus({ preventScroll: true });
  }, []);

  function move(step: number) {
    if (gallery) gallery.select((gallery.index + step + gallery.count) % gallery.count);
  }

  async function reveal(image: HTMLImageElement) {
    // Keep the thumbnail visible until the full image is ready to paint.
    try { await image.decode(); } catch { /* An already loaded image can still be displayed. */ }
    if (image.isConnected && image.naturalWidth) setDecoded(src);
  }

  return <dialog ref={dialog} className={children ? "attachment-viewer" : "attachment-viewer image-viewer"}
    aria-label={name} aria-busy={loading} onClose={onClose}
    onKeyDown={(event) => {
      if (!gallery || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      move(event.key === "ArrowLeft" ? -1 : 1);
    }}
    onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <div className="attachment-viewer-bar">
      <strong data-tooltip={name} data-tooltip-overflow>{name}</strong>
      {actions}
      <button type="button" onClick={() => dialog.current?.close()} aria-label="Закрыть предпросмотр"><X aria-hidden="true" /></button>
    </div>
    {children ?? <div className="image-viewer-stage" data-gallery={gallery ? "" : undefined}
      onTouchStart={(event) => {
        swipe.current = null;
        if (!gallery || event.touches.length !== 1 || (window.visualViewport?.scale ?? 1) > 1.05) return;
        const { identifier, clientX, clientY } = event.touches[0];
        swipe.current = { identifier, clientX, clientY };
      }}
      onTouchCancel={() => { swipe.current = null; }}
      onTouchEnd={(event) => {
        const start = swipe.current;
        swipe.current = null;
        if (!start || event.touches.length) return;
        const end = event.changedTouches[0];
        if (!end || start.identifier !== end.identifier) return;
        const dx = end.clientX - start.clientX;
        if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(end.clientY - start.clientY) * 1.5) move(dx < 0 ? 1 : -1);
      }}>
      {!ready && thumbnail && thumbnail !== src ? <img className="image-viewer-placeholder" src={thumbnail} alt="" referrerPolicy="no-referrer" /> : null}
      {src ? <img key={src} src={src} alt={name} referrerPolicy="no-referrer" style={{ opacity: ready ? 1 : 0 }}
        onLoad={(event) => void reveal(event.currentTarget)} onError={onError} /> : null}
      {loading ? <span className="image-viewer-spinner" role="status" aria-label="Загрузка изображения" /> : null}
      {gallery ? <>
        <button type="button" className="gallery-arrow gallery-prev" aria-label="Предыдущее фото" onClick={() => move(-1)}>
          <ChevronLeft aria-hidden="true" />
        </button>
        <button type="button" className="gallery-arrow gallery-next" aria-label="Следующее фото" onClick={() => move(1)}>
          <ChevronRight aria-hidden="true" />
        </button>
        <span className="gallery-count" aria-live="polite" aria-atomic="true">{gallery.index + 1} из {gallery.count}</span>
      </> : null}
    </div>}
    {error ? <div className="attachment-viewer-error" role="alert">{error}</div> : null}
  </dialog>;
}

function useDraftImage(file: File) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    // Preparation may replace the original with a compressed file while the viewer is open.
    const url = URL.createObjectURL(file);
    setSrc(url);
    setFailed(false);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return { src, failed, onError: () => setFailed(true) };
}

function DraftImage({ file, onOpen }: { file: File; onOpen: () => void }) {
  const { src, failed, onError } = useDraftImage(file);
  return <button type="button" className="attachment-thumbnail" aria-label={`Открыть ${file.name}`} onClick={onOpen}>
    {failed ? <span aria-hidden="true"><ImageOff /></span> : src ? <img src={src} alt="" onError={onError} /> : null}
  </button>;
}

function DraftViewer({ file, navigation, onClose }: { file: File; navigation: GalleryNavigation; onClose: () => void }) {
  const { src, failed, onError } = useDraftImage(file);
  return <AttachmentViewer name={file.name} src={src} error={failed ? "Не удалось открыть изображение." : ""}
    navigation={navigation} onError={onError} onClose={onClose} />;
}

function OriginalThumbnail({ file, userId, request }: { file: AttachmentInfo; userId: string; request: AttachmentRequest }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let active = true;
    let release: (() => void) | undefined;
    void imageSource(userId, file, request, true).then(result => {
      if (!active) return result.release();
      release = result.release;
      setSrc(result.url);
    }).catch(() => {});
    return () => { active = false; release?.(); };
  }, [file, userId, request]);
  return <span className="attachment-thumbnail">{src ? <img src={src} alt="" referrerPolicy="no-referrer" /> : "<ImageIcon size={36} />"}</span>;
}

type EditingFiles = { userId: string; request: AttachmentRequest; limits: AttachmentLimits | null };

function draftDetails(item: DraftFile, editing: boolean) {
  if (item.state === "preparing") return "Подготовка…";
  if (item.state === "error") return item.error;
  if (item.state === "uploading") return item.progress === 100 ? "Проверка…" : `Загрузка ${item.progress}%`;
  const size = formatFileSize(item.file.size);
  if (editing) return size;
  return `${item.originalSize ? formatFileSize(item.originalSize) + " → " : ""}${size} · Готов к отправке`;
}

function FilePreview({ video }: { video: boolean }) {
  return <span className="attachment-file-preview" aria-hidden="true">
    {video ? <FileVideo size={26} /> : <FileIcon size={26} />}
  </span>;
}

export function AttachmentDrafts({ draft, disabled, editing }: { draft: ReturnType<typeof useAttachmentDraft>; disabled: boolean; editing?: EditingFiles }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const additions = draft.files.filter(item => !item.replaces);
  const latest = additions.at(-1)?.localId;
  useLayoutEffect(() => {
    if (list.current && draft.selectionError) list.current.scrollTop = 0;
    else if (list.current && latest) list.current.scrollTop = list.current.scrollHeight;
  }, [latest, draft.selectionError]);
  if (!draft.fileCount && !draft.selectionError) return null;
  const rows: { original?: AttachmentInfo; item?: DraftFile }[] = [
    ...draft.originals.map(original => ({ original, item: draft.files.find(item => item.replaces === original.id) })),
    ...additions.map(item => ({ item })),
  ];
  const photos = rows.flatMap(({ item }) => item && attachmentPreview(item.file.type) === "image" ? [item] : []);
  const index = photos.findIndex(item => item.localId === openId);
  return <div className="attachment-drafts" ref={list}>
    {draft.selectionError ? <p className="attachment-error" role="alert">{draft.selectionError}</p> : null}
    {rows.map(({ original, item }) => <div className="attachment-draft" data-state={item?.state} key={original?.id ?? item?.localId}>
      {item ? <>
        {attachmentPreview(item.file.type) === "image" ? <DraftImage file={item.file} onOpen={() => setOpenId(item.localId)} /> : <FilePreview video={attachmentPreview(item.file.type) === "video"} />}
        <div className="attachment-copy">
          <strong data-tooltip={item.file.name} data-tooltip-overflow>{item.file.name}</strong>
          <small aria-live="polite">{draftDetails(item, Boolean(editing))}</small>
          {!original && item.preparationNote ? <small>{item.preparationNote}</small> : null}
          {item.state === "uploading" ? <progress value={item.progress} max={100} aria-label={`Загрузка ${item.file.name}`} /> : null}
        </div>
      </> : original && editing ? <>
        {original.preview === "image" ? <OriginalThumbnail file={original} userId={editing.userId} request={editing.request} /> : <FilePreview video={original.preview === "video"} />}
        <div className="attachment-copy"><strong data-tooltip={original.originalName} data-tooltip-overflow>{original.originalName}</strong><small>{formatFileSize(original.size)}</small></div>
      </> : null}
      {item?.state === "error" ? <button type="button" disabled={disabled} onClick={() => void draft.retry(item.localId)}>Повторить</button> : null}
      <div className="composer-tools">
        {item?.state !== "error" && original && editing ? <ReplaceButton file={original} disabled={disabled || !editing.limits?.enabled}
          onSelect={file => { if (editing.limits) draft.select([file], editing.limits, "file", original.id); }} /> : null}
        {item ? <AttachmentAction icon={original ? "undo" : "remove"} disabled={disabled} onClick={() => draft.remove(item.localId)}
          label={original ? "Отменить замену" : "Убрать"} fileName={original?.originalName ?? item.file.name} />
          : original ? <AttachmentAction icon="remove" disabled={disabled} onClick={() => draft.removeOriginal(original.id)}
            label="Убрать" fileName={original.originalName} /> : null}
      </div>
    </div>)}
    {index >= 0 ? <DraftViewer file={photos[index].file} onClose={() => setOpenId(null)}
      navigation={{ index, count: photos.length, select: next => setOpenId(photos[next].localId) }} /> : null}
  </div>;
}

function AttachmentAction({ icon, label, fileName, disabled, onClick }: {
  icon: "replace" | "remove" | "undo";
  label: string;
  fileName: string;
  disabled: boolean;
  onClick: () => void;
}) {
  const Icon = { replace: ArrowRightLeft, remove: Trash2, undo: Undo2 }[icon];
  return <button type="button" className={`composer-tool attachment-${icon}`} disabled={disabled} onClick={onClick}
    data-tooltip={label} aria-label={`${label} ${fileName}`}>
    <Icon aria-hidden="true" />
  </button>;
}

function ReplaceButton({ file, disabled, onSelect }: { file: AttachmentInfo; disabled: boolean; onSelect: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input type="file" hidden ref={input} disabled={disabled} onChange={event => {
      const selected = event.target.files?.[0];
      if (selected) onSelect(selected);
      event.target.value = "";
    }} />
    <AttachmentAction icon="replace" label="Заменить" fileName={file.originalName} disabled={disabled} onClick={() => input.current?.click()} />
  </>;
}

type AttachmentProps = {
  userId: string;
  attachments: AttachmentInfo[];
  request: AttachmentRequest;
  disabled: boolean;
  meta?: ReactNode;
};

export function MessageAttachments({ attachments, meta, ...props }: AttachmentProps) {
  const photos = attachments.filter(file => file.preview === "image");
  const album = photos.length > 1;
  // Use pairs first, then triples, so the last row is always full.
  const paired = photos.length === 3 ? 0 : (3 - photos.length % 3) % 3 * 2;
  return attachments.map(file => {
    if (!album || file.preview !== "image") {
      return <AttachmentCard {...props} key={file.id} file={file} attachments={attachments} meta={meta} />;
    }
    if (file !== photos[0]) return null;
    return <div key="album" className="attachment-album" data-count={photos.length}>
      {photos.map((photo, index) => <AttachmentCard {...props} file={photo} key={photo.id}
        attachments={photos} tile={index < paired ? "pair" : "third"} />)}
    </div>;
  });
}

function AttachmentCard({ file, attachments, request, disabled, meta, userId, tile }: AttachmentProps & {
  file: AttachmentInfo;
  tile?: "pair" | "third";
}) {
  const card = useRef<HTMLDivElement>(null);
  const thumbnailRelease=useRef<(()=>void)|undefined>(undefined),imageRelease=useRef<(()=>void)|undefined>(undefined);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;thumbnailRelease.current?.();imageRelease.current?.();};},[]);
  const [thumbnail, setThumbnail] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<AttachmentInfo | null>(null);
  const photos = viewing?.preview === "image" ? attachments.filter(item => item.preview === "image") : [];
  const [slideThumbnail, setSlideThumbnail] = useState("");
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
  useEffect(() => {
    // The next photo may be outside the message stream's visible area.
    if (!viewing?.hasThumbnail || viewing.id === file.id || viewing.preview !== "image") return;
    let active = true;
    let release: (() => void) | undefined;
    void imageSource(userId, viewing, request, true).then(result => {
      if (!active) return result.release();
      release = result.release;
      setSlideThumbnail(result.url);
    }).catch(() => {});
    return () => { active = false; release?.(); };
  }, [viewing, file.id, userId, request]);
  async function link(preview: boolean, target = file) {
    return request<{ url: string; expiresAt: string }>(`/api/attachments/${target.id}/url?mode=${preview ? "preview" : "download"}`);
  }
  async function download() {
    setError(""); setBusy(true);
    try {
      const { url: downloadUrl } = await link(false, viewing ?? file);
      const anchor = document.createElement("a"); anchor.href = downloadUrl; anchor.rel = "noreferrer"; anchor.referrerPolicy = "no-referrer";
      document.body.append(anchor); anchor.click(); anchor.remove();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function preview(target = file, refresh = false) {
    const attempt=++previewSequence.current;
    setError(""); setBusy(true);
    if (!refresh) { retried.current = false; resumeAt.current = 0; }
    if (target.preview === "image") {
      if (!refresh) setSlideThumbnail("");
      setUrl("");
      setViewing(target);
    }
    try {
      const reuse = target.id === file.id && !target.hasThumbnail && thumbnail && !refresh;
      const response = target.preview !== "image" ? await link(true)
        : reuse ? { url: thumbnail } : await imageSource(userId, target, request);
      if (!mounted.current || attempt !== previewSequence.current) {
        if ("release" in response) response.release();
        return;
      }
      imageRelease.current?.();
      imageRelease.current = "release" in response ? response.release : undefined;
      setUrl(response.url);
      setViewing(target);
    } catch (cause) {if(attempt===previewSequence.current)setError((cause as Error).message);}
    finally {if(attempt===previewSequence.current)setBusy(false);}
  }
  function mediaError() {
    if (retried.current) { setError("Не удалось открыть предпросмотр. Файл можно скачать."); return; }
    retried.current = true; resumeAt.current = video.current?.currentTime || 0; void preview(viewing ?? file, true);
  }
  function close() {
    previewSequence.current++;
    if (viewing?.id !== file.id) setError("");
    setViewing(null);
    setSlideThumbnail("");
    setBusy(false);
    imageRelease.current?.();
    imageRelease.current = undefined;
    video.current?.pause();
    setUrl("");
  }
  return <div ref={card} data-tile={tile} className={`attachment-card${file.preview === "image" ? " attachment-image-card" : ""}`} onClick={(event) => { if (!disabled) event.stopPropagation(); }} onContextMenu={(event) => event.stopPropagation()} onPointerDown={(event) => { if (!disabled) event.stopPropagation(); }}>
    {file.preview === "image" ? <>
      {!tile && <div className="attachment-image-header">
        <div className="attachment-image-title"><strong data-tooltip={file.originalName} data-tooltip-overflow>{file.originalName}</strong><small className="attachment-image-size">{formatFileSize(file.size)}</small>{meta}</div>
        <button type="button" className="attachment-download" disabled={disabled || busy} onClick={() => void download()} aria-label={`Скачать ${file.originalName}`} data-tooltip="Скачать">
          <Download aria-hidden="true" />
        </button>
      </div>}
      <button type="button" className="attachment-thumbnail" disabled={disabled || busy} aria-label={`Открыть ${file.originalName}`} data-tooltip="Открыть изображение" onClick={() => void preview()}>
        {thumbnail ? <img src={thumbnail} alt={file.originalName} referrerPolicy="no-referrer" onError={() => setThumbnail("")} /> : <span className="attachment-image-placeholder" aria-hidden="true">▧</span>}
      </button>
      {error && !tile ? <p className="attachment-error" role="alert">{error}</p> : null}
    </> : <>
      <span className="attachment-symbol" aria-hidden="true">{file.preview === "video" ? <FileVideo size={26} /> : <FileIcon size={26} />}</span>
      <div className="attachment-copy"><strong data-tooltip={file.originalName} data-tooltip-overflow>{file.originalName}</strong><small>{formatFileSize(file.size)}</small><div className="attachment-actions">
        {file.preview ? <button type="button" disabled={disabled || busy} onClick={() => void preview()}>Смотреть видео</button> : null}
        <button type="button" disabled={disabled || busy} onClick={() => void download()}>Скачать</button>
      </div>{error ? <p className="attachment-error" role="alert">{error}</p> : null}</div>
    </>}
    {viewing ? <AttachmentViewer name={viewing.originalName} src={url} thumbnail={viewing.id === file.id ? thumbnail : slideThumbnail}
      actions={tile && <>
        <small className="attachment-image-size">{formatFileSize(viewing.size)}</small>
        <button type="button" aria-label={`Скачать ${viewing.originalName}`} onClick={() => void download()}>
          <Download aria-hidden="true" />
        </button>
      </>}
      error={error} onError={mediaError} onClose={close}
      navigation={{ index: photos.findIndex(item => item.id === viewing.id), count: photos.length, select: index => void preview(photos[index]) }}>
      {url && file.preview === "video" ? <video ref={video} src={url} controls playsInline preload="metadata" onError={mediaError} onLoadedMetadata={() => { if (resumeAt.current && video.current) video.current.currentTime = resumeAt.current; }} /> : null}
    </AttachmentViewer> : null}
  </div>;
}

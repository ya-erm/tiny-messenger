"use client";

import { ChartColumn, File as FileIcon, Images, Paperclip, Smile } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ReactionPicker } from "@/components/reaction-picker";
import { formatFileSize, type AttachmentLimits } from "@/lib/attachment-types";
import type { AttachmentMode } from "@/lib/prepare-attachment";

export function ComposerTools({ limits, fileCount, disabled, editing, allowChoice, onFiles, onPoll, onEmoji }: {
  limits: AttachmentLimits | null;
  fileCount: number;
  disabled: boolean;
  editing: boolean;
  allowChoice: boolean;
  onFiles: (files: File[], mode: AttachmentMode) => void;
  onPoll: () => void;
  onEmoji: (emoji: string) => boolean;
}) {
  const [open, setOpen] = useState<"attachments" | "emoji" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const attachmentButton = useRef<HTMLButtonElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mediaInput = useRef<HTMLInputElement>(null);
  const popupId = useId();
  const focusOnOpen = useRef(true);
  const [popupHeight, setPopupHeight] = useState(340);
  const filesDisabled = disabled || !limits?.enabled || fileCount >= limits.maxFilesPerMessage;

  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => setPopupHeight(Math.min(340, Math.max(80, (root.current?.getBoundingClientRect().top ?? 352) - (window.visualViewport?.offsetTop || 0) - 12)));
    fit();
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("scroll", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("scroll", fit);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Keep the software keyboard hidden until search is explicitly opened.
    if (focusOnOpen.current) root.current?.querySelector<HTMLElement>(open === "emoji" ? ".reaction-search-toggle" : '[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => { if (disabled) setOpen(null); }, [disabled]);

  function closeWithFocus() {
    (open === "emoji" ? emojiButton : attachmentButton).current?.focus({ preventScroll: true });
    setOpen(null);
  }
  function choose(mode: AttachmentMode) {
    setOpen(null);
    attachmentButton.current?.focus({ preventScroll: true });
    (mode === "media" ? mediaInput : fileInput).current?.click();
  }
  return <div className="composer-tools" ref={root} onBlur={(event) => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(null);
  }} onKeyDown={(event) => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); closeWithFocus(); }
  }}>
    <button ref={attachmentButton} type="button" className="composer-tool" aria-label="Прикрепить" aria-haspopup="menu" aria-expanded={open === "attachments"} aria-controls={open === "attachments" ? popupId : undefined} disabled={disabled} onClick={(event) => { focusOnOpen.current = event.detail === 0 || window.matchMedia("(hover: hover) and (pointer: fine)").matches; setOpen(open === "attachments" ? null : "attachments"); }}>
      <Paperclip aria-hidden="true" />
    </button>
    <button ref={emojiButton} type="button" className="composer-tool" aria-label="Смайлики" aria-haspopup="dialog" aria-expanded={open === "emoji"} aria-controls={open === "emoji" ? popupId : undefined} disabled={disabled} onClick={(event) => { focusOnOpen.current = event.detail === 0 || window.matchMedia("(hover: hover) and (pointer: fine)").matches; setOpen(open === "emoji" ? null : "emoji"); }}>
      <Smile aria-hidden="true" />
    </button>
    {open === "attachments" ? <div id={popupId} className="composer-popover composer-attachment-menu" style={{ maxHeight: popupHeight }} role="menu" aria-label="Прикрепить к сообщению" onKeyDown={(event) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
      if (!buttons.length) return;
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next].focus({ preventScroll: true });
    }}>
      <button type="button" role="menuitem" disabled={filesDisabled} onClick={() => choose("media")}><Images aria-hidden="true" /><span>Фото или видео<small>Автоматическое сжатие фото</small></span></button>
      <button type="button" role="menuitem" disabled={filesDisabled} onClick={() => choose("file")}><FileIcon aria-hidden="true" /><span>Файл<small>Оригинал без сжатия</small></span></button>
      {!editing ? <button type="button" role="menuitem" disabled={disabled || !allowChoice} onClick={() => { setOpen(null); onPoll(); }}><ChartColumn aria-hidden="true" /><span>Опрос<small>{allowChoice ? "Два варианта ответа" : "Доступен в личном чате"}</small></span></button> : null}
      <small className="composer-file-limit">{limits?.enabled ? `До ${formatFileSize(limits.maxFileBytes)} · до ${limits.maxFilesPerMessage} ${limits.maxFilesPerMessage === 1 ? "файла" : "файлов"}` : "Прикрепление файлов недоступно"}</small>
    </div> : null}
    {open === "emoji" ? <div id={popupId} className="composer-popover composer-emoji" style={{ maxHeight: popupHeight }} role="dialog" aria-label="Выбрать смайлик"><ReactionPicker mode="insert" disabled={disabled} onSelect={(emoji) => { if (onEmoji(emoji)) setOpen(null); }} /></div> : null}
    {limits?.enabled ? <>
      <input ref={mediaInput} type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/gif,video/*" multiple hidden aria-label="Выбрать фото или видео" disabled={filesDisabled} onChange={(event) => { const files = Array.from(event.target.files || []); event.target.value = ""; onFiles(files, "media"); }} />
      <input ref={fileInput} type="file" multiple hidden aria-label="Выбрать файлы" disabled={filesDisabled} onChange={(event) => { const files = Array.from(event.target.files || []); event.target.value = ""; onFiles(files, "file"); }} />
    </> : null}
  </div>;
}

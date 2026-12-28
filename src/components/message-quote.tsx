import { useEffect, useState, type RefObject } from "react";
import type { MessageReply } from "@/lib/types";
import { plainMessage } from "@/lib/message-format";
import { EmojiText } from "./emoji";

export function QuoteIcon() {
  return <svg className="glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="currentColor" stroke="none" d="M10.6 4C5.2 5.2 2 9.2 2 14.5A4.5 4.5 0 1 0 6.5 10c.8-1.8 2.4-3.1 4.9-4L10.6 4Z
      M21.6 4C16.2 5.2 13 9.2 13 14.5a4.5 4.5 0 1 0 4.5-4.5c.8-1.8 2.4-3.1 4.9-4L21.6 4Z" />
  </svg>;
}

export function selectedQuote(stream: HTMLElement) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0).cloneRange();
  const node = range.startContainer;
  const body = (node instanceof Element ? node : node.parentElement)?.closest(".message-text");
  const row = body?.closest<HTMLElement>("[data-message-id]");
  if (!body?.closest("[data-quotable]") || !row?.dataset.messageId || !stream.contains(body) || !row.contains(range.endContainer)) return;
  // Dragging to the end of the line can include the timestamp and ticks.
  if (!body.contains(range.endContainer)) range.setEnd(body, body.childNodes.length);
  const raw = range.toString();
  const text = raw.trim();
  if (!text) return;
  const before = document.createRange();
  before.selectNodeContents(body);
  before.setEnd(node, range.startOffset);
  const start = before.toString().length + raw.length - raw.trimStart().length;
  return { id: row.dataset.messageId, text, quoteStart: start };
}

export type SelectionQuote = NonNullable<ReturnType<typeof selectedQuote>>;

export function QuoteAction({ stream, onQuote }: {
  stream: RefObject<HTMLElement | null>;
  onQuote: (quote: SelectionQuote) => void;
}) {
  const [action, setAction] = useState<{ quote: SelectionQuote; left: number; bottom: number }>();
  useEffect(() => {
    const element = stream.current;
    if (!element) return;
    const read = () => {
      const quote = selectedQuote(element);
      if (!quote) { setAction(undefined); return; }
      const bounds = element.getBoundingClientRect();
      const rect = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
      const touch = window.matchMedia("(hover: none)").matches;
      const left = touch ? bounds.width / 2 : Math.max(80, Math.min(bounds.width - 80, rect.left + rect.width / 2 - bounds.left));
      // Leave touch handles and the operating system's selection menu free.
      const above = rect.top - bounds.top > 56;
      const bottom = touch ? (rect.bottom > bounds.bottom - 70 ? bounds.height - 52 : 10)
        : above ? bounds.bottom - rect.top + 8 : Math.max(8, bounds.bottom - rect.bottom - 48);
      setAction({ quote, left, bottom });
    };
    document.addEventListener("selectionchange", read);
    element.addEventListener("scroll", read);
    window.addEventListener("resize", read);
    return () => {
      document.removeEventListener("selectionchange", read);
      element.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, [stream]);
  if (!action) return null;
  return <div className="quote-action">
    <button type="button" style={{ left: action.left, bottom: action.bottom }} onMouseDown={event => event.preventDefault()} onClick={() => onQuote(action.quote)}>
      <QuoteIcon />
      Цитировать
    </button>
  </div>;
}

export function ReplyPreview({ reply, disabled, onOpen }: {
  reply?: MessageReply; disabled: boolean; onOpen: () => void;
}) {
  const quoted = reply?.quoteStart !== undefined;
  return <button type="button" className={quoted ? "message-reply saved-quote" : "message-reply"}
    disabled={disabled || !reply?.available} onClick={onOpen}
    aria-label={reply?.available ? "Перейти к исходному сообщению" : "Исходное сообщение недоступно"}>
    {reply && (reply.available || quoted) ? <>
      <strong>{quoted && <QuoteIcon />}{reply.senderName}</strong>
      <span><EmojiText text={quoted ? reply.text! : plainMessage(reply.text || "Вложение")} /></span>
      {!reply.available && <small>Исходное сообщение недоступно</small>}
    </> : <span>Сообщение удалено или недоступно</span>}
  </button>;
}

// Offsets are measured in DOM text, including the Unicode under emoji artwork.
// After edits, prefer the original occurrence, then search for the same phrase.
export function quoteRange(row: HTMLElement, quote: SelectionQuote) {
  const body = row.querySelector(".message-text");
  if (!body || !quote.text) return;
  const text = body.textContent || "";
  const start = text.startsWith(quote.text, quote.quoteStart) ? quote.quoteStart : text.indexOf(quote.text);
  if (start < 0) return;
  const end = start + quote.text.length;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + (node.textContent?.length || 0);
    if (offset <= start && start < next) range.setStart(node, start - offset);
    if (end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
}

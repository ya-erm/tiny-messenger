"use client";

import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import { quoteRange, type SelectionQuote } from "./message-quote";

type ScrollMessage = { id: string };
type Anchor = { messageId: string } | "latest" | null;

export function useConversationScroll<Message extends ScrollMessage>(
  streamRef: RefObject<HTMLDivElement | null>,
  scope: string | null,
  messages: readonly Message[],
  isUnread: (message: Message) => boolean,
  active: boolean,
  preferredMessageId?: string,
  quote?: SelectionQuote,
) {
  const position = useRef<{ scope: string | null; anchor: Anchor }>({ scope: null, anchor: null });
  const align = useCallback(() => {
    const stream = streamRef.current;
    const anchor = position.current.anchor;
    if (!stream || !anchor || !stream.clientHeight) return;
    if (anchor === "latest") {
      stream.scrollTo({ top: stream.scrollHeight, behavior: "instant" });
      return;
    }
    const row = Array.from(stream.querySelectorAll<HTMLElement>("[data-message-id]"))
      .find((element) => element.dataset.messageId === anchor.messageId);
    if (!row) return;
    const range = quote && quote.id === anchor.messageId ? quoteRange(row, quote) : undefined;
    if (range) {
      stream.scrollTop += range.getBoundingClientRect().top - stream.getBoundingClientRect().top - stream.clientHeight / 3;
      return;
    }
    const heading = row.previousElementSibling;
    const target = heading?.classList.contains("message-date-separator") ? row.parentElement! : row;
    const padding = parseFloat(getComputedStyle(stream).paddingTop) || 0;
    stream.scrollTo({
      top: stream.scrollTop + target.getBoundingClientRect().top - stream.getBoundingClientRect().top - padding,
      behavior: "instant",
    });
  }, [streamRef, quote]);

  useLayoutEffect(() => {
    if (!quote || !active || !CSS.highlights || typeof Highlight === "undefined") return;
    const row = streamRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(quote.id)}"]`);
    const range = row && quoteRange(row, quote);
    if (!range) return;
    CSS.highlights.set("reply-fragment", new Highlight(range));
    const clear = () => CSS.highlights.delete("reply-fragment");
    const timer = window.setTimeout(clear, 2800);
    return () => { window.clearTimeout(timer); clear(); };
  }, [scope, quote, active, streamRef]);

  useLayoutEffect(() => {
    if (position.current.scope === scope) return;
    // Snapshot the unread target once, before opening the chat advances its
    // read watermark. Polling/read receipts must not choose a different row.
    const unread = messages.find(isUnread);
    const preferred = messages.find((message) => message.id === preferredMessageId);
    position.current = { scope, anchor: scope ? (preferred ? { messageId: preferred.id } : unread ? { messageId: unread.id } : "latest") : null };
    if (active) align();
  }, [scope, messages, isUnread, active, align, preferredMessageId]);

  useLayoutEffect(() => {
    const stream = streamRef.current;
    if (!scope || !active || !stream) return;
    let frame = 0;
    const schedule = () => {
      if (!frame && position.current.anchor) frame = requestAnimationFrame(() => { frame = 0; align(); });
    };
    const release = () => { position.current.anchor = null; cancelAnimationFrame(frame); frame = 0; };
    const onKey = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) release();
    };
    // Observe content as well as the scrollport: a thumbnail/font can finish
    // loading after the initial paint, and the keyboard can resize the stream.
    const observer = new ResizeObserver(schedule);
    observer.observe(stream);
    if (stream.firstElementChild) observer.observe(stream.firstElementChild);
    stream.addEventListener("load", schedule, true);
    stream.addEventListener("pointerdown", release, { passive: true });
    stream.addEventListener("touchstart", release, { passive: true });
    stream.addEventListener("wheel", release, { passive: true });
    stream.addEventListener("keydown", onKey);
    align();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      stream.removeEventListener("load", schedule, true);
      stream.removeEventListener("pointerdown", release);
      stream.removeEventListener("touchstart", release);
      stream.removeEventListener("wheel", release);
      stream.removeEventListener("keydown", onKey);
    };
  }, [scope, active, align, streamRef]);

  return useCallback(() => {
    position.current.anchor = "latest";
    align();
  }, [align]);
}

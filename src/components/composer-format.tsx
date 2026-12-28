import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { linkUrl, type TextFormat } from "@/lib/message-format";
import { activeFormats, applyFormat, createMessageEditor, editorState } from "./message-editor";
import { QuoteIcon } from "./message-quote";

const formats = [
  ["strong", "Жирный", <strong key="b">B</strong>],
  ["em", "Курсив", <em key="i">I</em>],
  ["u", "Подчёркнутый", <u key="u">U</u>],
  ["s", "Зачёркнутый", <s key="s">S</s>],
  ["code", "Моноширинный", <svg key="code" viewBox="0 0 24 24"><path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/></svg>],
  ["block", "Блок кода", <svg key="block" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="4"/><path d="m10 9-3 3 3 3m4-6 3 3-3 3"/></svg>],
  ["quote", "Цитата", <QuoteIcon key="quote" />],
  ["link", "Ссылка", <svg key="link" viewBox="0 0 24 24"><path d="m9 15 6-6m-4-1 3-3a4 4 0 0 1 6 6l-3 3m-4 2-3 3a4 4 0 0 1-6-6l3-3"/></svg>],
] as const;

const mobileFormats = [
  ["strong", "Жирный"], ["em", "Курсив"], ["code", "Код"], ["s", "Зачёркнутый"],
  ["u", "Подчёркнутый"], ["plain", "Обычный"], ["link", "Добавить ссылку"],
] as const;

export function useComposerFormat(text: string, setText: (text: string) => void, editing: boolean) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [mobile, setMobile] = useState(false);
  const [selected, setSelected] = useState(false);
  const [active, setActive] = useState(new Set<string>());
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const source = useRef(text);

  function close() {
    setOpen(false);
    setSelected(false);
    setAddress(null);
  }

  useLayoutEffect(() => {
    const view = createMessageEditor(host.current!, source.current, (state, value) => {
      if (value !== undefined) {
        source.current = value;
        setText(value);
      }
      setActive(activeFormats(state));
      const { from, to } = state.selection;
      setSelected(Boolean(state.doc.textBetween(from, to).trim()));
    });
    editor.current = view;
    return () => { editor.current = null; view.destroy(); };
  }, [setText]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || source.current === text) return;
    source.current = text;
    view.updateState(editorState(text));
    setActive(activeFormats(view.state));
    close();
    if (editing) view.focus();
  }, [text, editing]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 800px), (hover: none) and (pointer: coarse)");
    const update = () => { close(); setMobile(media.matches); };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!open && !(mobile && selected)) return;
    const dismiss = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node) || menu.current?.contains(target) || trigger.current?.contains(target)) return;
      if (host.current?.contains(target) && address === null) return;
      close();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [mobile, open, selected, address]);

  const focus = useCallback(() => editor.current?.focus(), []);

  function insertEmoji(emoji: string) {
    const view = editor.current;
    if (!view) return false;
    view.dispatch(view.state.tr.insertText(emoji).scrollIntoView());
    view.focus();
    return true;
  }

  function apply(format: TextFormat | "plain") {
    const view = editor.current;
    if (!view) return;
    const { from, to } = view.state.selection;
    if (format === "link" && address === null && !active.has("link")) {
      setOpen(true);
      setAddress(linkUrl(view.state.doc.textBetween(from, to)) || "");
      return;
    }
    const href = address === null ? undefined : linkUrl(address.trim());
    if (format === "link" && address !== null && !href) return;
    setAddress(null);
    applyFormat(view, format, href);
    if (mobile) {
      const { tr, selection } = view.state;
      view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(selection.to), -1)));
      close();
    }
  }

  function shortcut(event: KeyboardEvent<HTMLDivElement>) {
    if ((open || (mobile && selected)) && event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.nativeEvent.isComposing) return;
    const keys: Record<string, TextFormat> = { KeyB: "strong", KeyI: "em", KeyU: "u", KeyK: "link" };
    const format = event.shiftKey ? event.code === "KeyX" ? "s" : undefined : keys[event.code];
    if (format) { event.preventDefault(); apply(format); }
  }

  function closeLink() {
    close();
    focus();
  }

  const field = { host, focus, insertEmoji, shortcut, close };

  const toggle = <button ref={trigger} type="button" className="composer-tool format-toggle" aria-expanded={open} aria-label="Форматирование"
    onKeyDown={event => { if (event.key === "Escape") close(); }}
    onMouseDown={event => event.preventDefault()} onClick={() => { setAddress(null); setOpen(!open); }}>Aa</button>;

  const linkEditor = address !== null && <div className="format-link">
      <input autoFocus type="text" inputMode="url" aria-label="Адрес ссылки" placeholder="https://…" value={address}
        onChange={event => setAddress(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter") { event.preventDefault(); apply("link"); }
          if (event.key === "Escape") { event.preventDefault(); closeLink(); }
        }} />
      <button type="button" disabled={!linkUrl(address.trim())} onClick={() => apply("link")}>Вставить</button>
      <button type="button" onClick={closeLink} aria-label="Отменить ссылку">×</button>
    </div>;

  if (mobile) {
    const popup = (selected || linkEditor) && <div ref={menu} className="composer-popover selection-format"
      onMouseDown={event => { if (event.target instanceof HTMLButtonElement) event.preventDefault(); }}>
      {linkEditor || <>
        <button type="button" className="selection-format-toggle" aria-expanded={open}
          onClick={() => setOpen(!open)}>Форматировать</button>
        {open && <div role="group" aria-label="Формат текста" className="selection-formats">
          {mobileFormats.map(([format, title]) =>
            <button key={format} type="button" aria-pressed={active.has(format)} onClick={() => apply(format)}>
              {format === "link" && active.has(format) ? "Убрать ссылку" : title}
            </button>)}
        </div>}
      </>}
    </div>;
    return { ...field, panel: null, toggle: popup };
  }

  const panel = open && <div ref={menu} className="composer-popover composer-format"
    onKeyDown={event => { if (event.key === "Escape") closeLink(); }}>
    {linkEditor || <div role="group" aria-label="Формат текста" className="format-buttons">
      {formats.map(([format, title, icon]) => <button type="button" key={format} aria-label={title} title={title} aria-pressed={active.has(format)}
        onMouseDown={event => event.preventDefault()} onClick={() => apply(format)}>{icon}</button>)}
    </div>}
  </div>;

  return { ...field, panel, toggle };
}

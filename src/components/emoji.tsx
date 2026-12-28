"use client";

import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from "react";
import emojiRegex from "emoji-regex";
import { emojiAsset, type EmojiStyle } from "@/lib/emoji-assets";

const storageKey = "tiny-messenger:v1:emoji-style";
const options = [
  { value: "apple", label: "Apple" },
  { value: "twemoji", label: "Twemoji" },
  { value: "fluent", label: "Fluent 3D" },
  { value: "system", label: "Системные" },
] as const;
const EmojiStyleContext = createContext<EmojiStyle>("apple");
const SetEmojiStyleContext = createContext<(style: EmojiStyle) => void>(() => {});

function storedStyle(): EmojiStyle {
  try {
    const saved = window.localStorage.getItem(storageKey);
    return options.find(option => option.value === saved)?.value ?? "apple";
  } catch {
    return "apple";
  }
}

export function EmojiProvider({ children }: { children: ReactNode }) {
  const [style, setStyle] = useState<EmojiStyle>(storedStyle);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setStyle(storedStyle());
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  function choose(next: EmojiStyle) {
    setStyle(next);
    try { window.localStorage.setItem(storageKey, next); } catch { /* Session-only choice. */ }
  }
  return <EmojiStyleContext value={style}>
    <SetEmojiStyleContext value={choose}>{children}</SetEmojiStyleContext>
  </EmojiStyleContext>;
}

export function EmojiStylePicker() {
  const style = useContext(EmojiStyleContext);
  const choose = useContext(SetEmojiStyleContext);
  return <fieldset className="emoji-styles">
    <legend className="field-label">Эмодзи</legend>
    <div className="emoji-options">
      {options.map(option => <label key={option.value}>
        <input type="radio" name="emoji-style" checked={style === option.value} onChange={() => choose(option.value)} />
        <span className="emoji-sample" aria-hidden="true">
          <Emoji value="😂" variant={option.value} /><Emoji value="❤️" variant={option.value} />
        </span>
        {option.label}
      </label>)}
    </div>
  </fieldset>;
}

export function Emoji({ value, decorative = false, variant }: { value: string; decorative?: boolean; variant?: EmojiStyle }) {
  const style = useContext(EmojiStyleContext);
  const src = emojiAsset(value, variant ?? style);
  const [failedSource, setFailedSource] = useState("");
  if (!src || src === failedSource) return <span aria-hidden={decorative || undefined}>{value}</span>;
  return <span className="emoji-art" aria-hidden={decorative || undefined}>
    <img key={src} src={src} alt="" width={24} height={24} loading="lazy" decoding="async" draggable={false} onError={() => setFailedSource(src)} />
    {/* Keep the Unicode text in the DOM for selection, copying and assistive
        technology; the artwork overlays it without depending on OS fonts. */}
    <span className="emoji-art-native">{value}</span>
  </span>;
}

export function EmojiText({ text }: { text: string }) {
  const result = [];
  let from = 0;
  for (const match of text.matchAll(emojiRegex())) {
    const index = match.index;
    if (index > from) result.push(<Fragment key={`text-${from}`}>{text.slice(from, index)}</Fragment>);
    result.push(<Emoji key={`emoji-${index}`} value={match[0]} />);
    from = index + match[0].length;
  }
  if (!from) return text;
  if (from < text.length) result.push(<Fragment key={`text-${from}`}>{text.slice(from)}</Fragment>);
  return result;
}

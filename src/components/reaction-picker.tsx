"use client";

import type { EmojiMartData } from "@emoji-mart/data";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Emoji } from "@/components/emoji";
import { isReactionEmoji, POPULAR_REACTIONS, QUICK_REACTIONS, reactionLabel, type ReactionOption } from "@/lib/reactions";

const CATEGORY_LABELS: Record<string, string> = {
  popular: "Популярные",
  people: "Смайлики и люди",
  nature: "Животные и природа",
  foods: "Еда и напитки",
  activity: "Спорт и увлечения",
  places: "Путешествия",
  objects: "Предметы",
  symbols: "Символы",
  flags: "Флаги",
};
const SKIN_TONES = [
  { emoji: "🖐️", label: "Обычный" },
  { emoji: "🖐🏻", label: "Светлый" },
  { emoji: "🖐🏼", label: "Средне-светлый" },
  { emoji: "🖐🏽", label: "Средний" },
  { emoji: "🖐🏾", label: "Смуглый" },
  { emoji: "🖐🏿", label: "Тёмный" },
];

const SEARCH_TERMS: Record<string, string> = {
  "сердце": "heart", "кот": "cat", "кошка": "cat", "собака": "dog",
  "смех": "laugh", "улыбка": "smile", "цветок": "flower", "цветы": "flower",
  "солнце": "sun", "звезда": "star", "флаг": "flag", "пицца": "pizza",
  "кофе": "coffee", "торт": "cake", "подарок": "gift", "деньги": "money",
};

export function ReactionPicker({ ownEmoji, disabled, onSelect, mode = "reaction" }: {
  ownEmoji?: string;
  disabled: boolean;
  onSelect: (emoji: string) => void;
  mode?: "reaction" | "insert";
}) {
  const [expanded, setExpanded] = useState(mode === "insert");
  const [category, setCategory] = useState("popular");
  const [tool, setTool] = useState<"search" | "skin" | null>(null);
  const restoreFocus = useRef<typeof tool>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const skinButton = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [skin, setSkin] = useState(0);
  const [catalog, setCatalog] = useState<EmojiMartData | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const expandedId = useId();

  useLayoutEffect(() => {
    if (!tool && restoreFocus.current) {
      const button = restoreFocus.current === "search" ? searchButton : skinButton;
      button.current?.focus({ preventScroll: true });
      restoreFocus.current = null;
    }
  }, [tool]);

  function closeTool() {
    restoreFocus.current = tool;
    setTool(null);
    setQuery("");
  }

  useEffect(() => {
    if (!expanded || catalog) return;
    let cancelled = false;
    // The full catalog stays in a separate chunk until the picker is expanded.
    void import("@emoji-mart/data/sets/15/native.json")
      .then((module) => { if (!cancelled) { setCatalog(module.default); setLoadError(false); } })
      .catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [catalog, expanded, loadAttempt]);

  const normalizedQuery = query.trim().toLocaleLowerCase("ru");
  const pastedEmoji = isReactionEmoji(query.trim()) ? query.trim() : null;
  const catalogByNative = useMemo(() => new Map(
    Object.values(catalog?.emojis ?? {}).map((item) => [item.skins[0].native, item]),
  ), [catalog]);
  const options = useMemo(() => {
    if (pastedEmoji) return [{ emoji: pastedEmoji, label: reactionLabel(pastedEmoji) }];
    const matches = (option: ReactionOption) => `${option.label} ${option.keywords ?? ""}`.toLocaleLowerCase("ru").includes(normalizedQuery);
    if (!catalog || (!normalizedQuery && category === "popular")) {
      return POPULAR_REACTIONS.filter(matches)
        .filter((option) => normalizedQuery || !QUICK_REACTIONS.some((quick) => quick.emoji === option.emoji))
        .map((option) => {
          const variant = catalogByNative.get(option.emoji)?.skins[skin];
          return variant ? { ...option, emoji: variant.native } : option;
        });
    }
    const ids = normalizedQuery ? Object.keys(catalog.emojis)
      : catalog.categories.find((item) => item.id === category)?.emojis ?? [];
    const terms = [normalizedQuery, SEARCH_TERMS[normalizedQuery]].filter(Boolean);
    const found = ids.flatMap((id): ReactionOption[] => {
      const item = catalog.emojis[id];
      if (!item) return [];
      const native = (item.skins[skin] ?? item.skins[0]).native;
      const popular = POPULAR_REACTIONS.find((option) => option.emoji === item.skins[0].native);
      const searchable = `${item.id} ${item.name} ${item.keywords.join(" ")} ${popular?.label ?? ""} ${popular?.keywords ?? ""}`.toLocaleLowerCase("ru");
      const words = searchable.split(/[\s_-]+/);
      if (normalizedQuery && !terms.some((term) => term.split(/\s+/).every((part) => words.some((word) =>
        term === SEARCH_TERMS[normalizedQuery] ? word === part : word.startsWith(part),
      )))) return [];
      return [{ emoji: native, label: popular?.label ?? item.name }];
    });
    return found;
  }, [catalog, catalogByNative, category, normalizedQuery, pastedEmoji, skin]);

  const emojiButton = ({ emoji, label }: ReactionOption) => <button
    key={emoji}
    type="button"
    role={mode === "insert" ? undefined : "menuitemradio"}
    aria-checked={mode === "insert" ? undefined : ownEmoji === emoji}
    aria-label={mode === "insert" ? `Вставить эмодзи: ${label}` : `${ownEmoji === emoji ? "Снять" : "Отправить"} реакцию: ${label}`}
    data-tooltip={label}
    disabled={disabled}
    onClick={() => onSelect(emoji)}
  ><Emoji value={emoji} decorative /></button>;

  return <div className="reaction-picker">
    <div className="reaction-quick" role="group" aria-label={mode === "insert" ? "Быстрые эмодзи" : "Быстрые реакции"}>
      {QUICK_REACTIONS.map((option) => {
        const variant = catalogByNative.get(option.emoji)?.skins[skin];
        return emojiButton(variant ? { ...option, emoji: variant.native } : option);
      })}
      <button
        type="button"
        role={mode === "insert" ? undefined : "menuitem"}
        className="reaction-expand"
        aria-label={expanded ? "Свернуть эмодзи" : "Все эмодзи"}
        aria-expanded={expanded}
        aria-controls={expandedId}
        onClick={() => { setExpanded(!expanded); setTool(null); setQuery(""); }}
      ><svg viewBox="0 0 24 24" aria-hidden="true"><path d={expanded ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} /></svg></button>
    </div>
    {expanded ? <div id={expandedId} className="reaction-expanded">
      <div className="reaction-catalog-controls" onKeyDown={event => {
        if (event.key === "Escape" && tool) {
          event.preventDefault();
          event.stopPropagation();
          closeTool();
        } else if (event.key !== "Escape" && (event.target instanceof HTMLSelectElement || tool === "search" || event.key === "Tab")) {
          event.stopPropagation();
        }
      }}>
        {!tool && <>
          <button ref={searchButton} type="button" className="reaction-search-toggle" aria-label="Поиск эмодзи" onClick={() => setTool("search")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.75" /><path d="m16 16 5 5" /></svg>
          </button>
          <select aria-label="Категория эмодзи" value={category} onChange={event => setCategory(event.target.value)}>
            <option value="popular">Популярные</option>
            {catalog?.categories.map(({ id }) => <option key={id} value={id}>{CATEGORY_LABELS[id] ?? id}</option>)}
          </select>
          <button ref={skinButton} type="button" className="reaction-skin-select" aria-label="Оттенок кожи"
            aria-description={SKIN_TONES[skin].label} onClick={() => setTool("skin")}>
            <Emoji value={SKIN_TONES[skin].emoji} decorative />
          </button>
        </>}
        {tool === "search" && <input
          autoFocus
          className="reaction-search"
          aria-label="Поиск эмодзи"
          placeholder="Поиск или вставка эмодзи"
          value={query}
          maxLength={64}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (pastedEmoji && !disabled) onSelect(pastedEmoji);
          }}
        />}
        {tool === "skin" && <div className="reaction-tones" role="group" aria-label="Оттенок кожи">
          {SKIN_TONES.map(({ label, emoji }, index) => <button key={emoji} type="button"
            aria-label={label} aria-pressed={skin === index} autoFocus={skin === index}
            onClick={() => { setSkin(index); closeTool(); }}>
            <Emoji value={emoji} decorative />
          </button>)}
        </div>}
        {tool && <button type="button" aria-label={tool === "search" ? "Закрыть поиск" : "Закрыть выбор оттенка"} onClick={closeTool}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>}
      </div>
      <div key={normalizedQuery || category} className="reaction-grid" role="group" aria-label="Все эмодзи">
        {options.map(emojiButton)}
        {!options.length ? <p className="reaction-hint" role="status">Ничего не найдено. Можно вставить любой эмодзи.</p> : null}
      </div>
      {!catalog && !loadError ? <p className="reaction-hint" role="status">Загружаем полный каталог…</p> : null}
      {loadError ? <button type="button" onClick={() => { setLoadError(false); setLoadAttempt((current) => current + 1); }}>Повторить загрузку каталога</button> : null}
    </div> : null}
  </div>;
}

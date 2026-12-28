"use client";

import type { EmojiMartData } from "@emoji-mart/data";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
const popularByEmoji = new Map(POPULAR_REACTIONS.map(option => [option.emoji, option]));

// Reserve the exact rows before loading their buttons. Jumping across the
// catalog then needs neither a full render nor a second scroll adjustment.
function EmojiBatch({ options, columns, render, initial }: {
  options: ReactionOption[];
  columns: number;
  render: (option: ReactionOption) => ReactNode;
  initial: boolean;
}) {
  const block = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(initial);
  useEffect(() => {
    const node = block.current;
    if (!node || ready) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setReady(true);
    }, { root: node.closest(".reaction-grid"), rootMargin: "200px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ready]);

  const rows = Math.ceil(options.length / columns);
  return <div ref={block} className="reaction-cells" style={{
    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
    gridTemplateRows: `repeat(${rows}, var(--reaction-row-height))`,
  }}>{ready && options.map(render)}</div>;
}

export function ReactionPicker({ ownEmoji, disabled, onSelect, mode = "reaction" }: {
  ownEmoji?: string;
  disabled: boolean;
  onSelect: (emoji: string) => void;
  mode?: "reaction" | "insert";
}) {
  const [expanded, setExpanded] = useState(mode === "insert");
  const [category, setCategory] = useState("popular");
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(7);
  const savedScroll = useRef(0);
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
  const groups = useMemo(() => {
    const popular = POPULAR_REACTIONS
      .filter(option => !QUICK_REACTIONS.some(quick => quick.emoji === option.emoji))
      .map(option => ({ ...option, emoji: catalogByNative.get(option.emoji)?.skins[skin]?.native ?? option.emoji }));
    const groups = [{ id: "popular", options: popular }];
    if (catalog) for (const { id, emojis } of catalog.categories) {
      const options = emojis.flatMap(key => {
        const item = catalog.emojis[key];
        if (!item) return [];
        const popular = popularByEmoji.get(item.skins[0].native);
        return [{ emoji: (item.skins[skin] ?? item.skins[0]).native, label: popular?.label ?? item.name }];
      });
      groups.push({ id, options });
    }
    return groups;
  }, [catalog, catalogByNative, skin]);

  const results = useMemo(() => {
    if (!normalizedQuery) return null;
    if (pastedEmoji) return [{ emoji: pastedEmoji, label: reactionLabel(pastedEmoji) }];
    const matches = (option: ReactionOption) => `${option.label} ${option.keywords ?? ""}`.toLocaleLowerCase("ru").includes(normalizedQuery);
    if (!catalog) return POPULAR_REACTIONS.filter(matches);
    const terms = [normalizedQuery, SEARCH_TERMS[normalizedQuery]].filter(Boolean);
    return Object.values(catalog.emojis).flatMap((item): ReactionOption[] => {
      const native = (item.skins[skin] ?? item.skins[0]).native;
      const popular = popularByEmoji.get(item.skins[0].native);
      const searchable = `${item.id} ${item.name} ${item.keywords.join(" ")} ${popular?.label ?? ""} ${popular?.keywords ?? ""}`.toLocaleLowerCase("ru");
      const words = searchable.split(/[\s_-]+/);
      if (!terms.some((term) => term.split(/\s+/).every((part) => words.some((word) =>
        term === SEARCH_TERMS[normalizedQuery] ? word === part : word.startsWith(part),
      )))) return [];
      return [{ emoji: native, label: popular?.label ?? item.name }];
    });
  }, [catalog, normalizedQuery, pastedEmoji, skin]);

  function jumpTo(id: string) {
    const list = grid.current;
    const section = list?.querySelector<HTMLElement>(`[data-category="${id}"]`);
    if (!list || !section) return;
    list.scrollTop = section.offsetTop;
    setCategory(id);
  }

  const syncCategory = useCallback(() => {
    const list = grid.current;
    if (!list || list.hidden) return;
    savedScroll.current = list.scrollTop;
    let active = "popular";
    for (const section of Array.from(list.children) as HTMLElement[]) {
      if (section.offsetTop > list.scrollTop + 1) break;
      active = section.dataset.category!;
    }
    setCategory(active);
  }, []);

  const searching = results !== null;
  useLayoutEffect(() => {
    const list = grid.current;
    if (!list || searching) return;
    list.scrollTop = savedScroll.current;
    const measure = () => {
      // Match the 38px cells and 2px gutters used for search results.
      setColumns(Math.max(1, Math.floor((list.clientWidth + 2) / 40)));
      syncCategory();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [expanded, searching, columns, syncCategory]);

  const emojiButton = useCallback(({ emoji, label }: ReactionOption) => <button
    key={emoji}
    type="button"
    role={mode === "insert" ? undefined : "menuitemradio"}
    aria-checked={mode === "insert" ? undefined : ownEmoji === emoji}
    aria-label={mode === "insert" ? `Вставить эмодзи: ${label}` : `${ownEmoji === emoji ? "Снять" : "Отправить"} реакцию: ${label}`}
    data-tooltip={label}
    disabled={disabled}
    onClick={() => onSelect(emoji)}
  ><Emoji value={emoji} decorative /></button>, [mode, ownEmoji, disabled, onSelect]);

  const sections = useMemo(() => {
    if (!expanded) return null;
    const size = columns * 5;
    return groups.map(({ id, options }) =>
      <div key={id} data-category={id} role="group" aria-label={CATEGORY_LABELS[id] ?? id}>
        {id !== "popular" && <div className="reaction-group-title" aria-hidden="true">{CATEGORY_LABELS[id] ?? id}</div>}
        {Array.from({ length: Math.ceil(options.length / size) }, (_, index) =>
          <EmojiBatch key={index} options={options.slice(index * size, (index + 1) * size)}
            columns={columns} render={emojiButton} initial={id === "popular"} />
        )}
      </div>
    );
  }, [expanded, columns, groups, emojiButton]);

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
          <select aria-label="Категория эмодзи" value={category} onChange={event => jumpTo(event.target.value)}>
            {groups.map(({ id }) => <option key={id} value={id}>{CATEGORY_LABELS[id] ?? id}</option>)}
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
      <div ref={grid} className="reaction-grid" role="group" aria-label="Все эмодзи" hidden={searching} onScroll={syncCategory}>
        {sections}
      </div>
      {results && <div key={normalizedQuery} className="reaction-grid reaction-cells" role="group" aria-label="Результаты поиска">
        {results.map(emojiButton)}
        {!results.length ? <p className="reaction-hint" role="status">Ничего не найдено. Можно вставить любой эмодзи.</p> : null}
      </div>}
      {!catalog && !loadError ? <p className="reaction-hint" role="status">Загружаем полный каталог…</p> : null}
      {loadError ? <button type="button" onClick={() => { setLoadError(false); setLoadAttempt((current) => current + 1); }}>Повторить загрузку каталога</button> : null}
    </div> : null}
  </div>;
}

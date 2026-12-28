import assets from "@/lib/emoji-assets.json";
import packs from "@/generated/emoji-packs.json";

export type EmojiStyle = keyof typeof packs | "twemoji" | "system";

const known = new Map(assets.map(key => [key.replaceAll("-fe0f", ""), key]));
const missing = {
  apple: new Set(packs.apple.missing),
  fluent: new Set(packs.fluent.missing),
};

export function emojiAsset(value: string, style: EmojiStyle) {
  if (style === "system") return null;
  const code = [...value.replaceAll("\ufe0f", "")].map(char => char.codePointAt(0)!.toString(16)).join("-");
  const key = known.get(code);
  if (!key) return null;
  if (style === "twemoji" || missing[style].has(key)) return `/emoji/twemoji-17.0.3/${key}.svg`;
  const { pack, extension } = packs[style];
  return `/emoji/${pack}/${key}${extension}`;
}

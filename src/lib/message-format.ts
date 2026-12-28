// Each leaf contains exactly the text rendered into the selection.
export type TextFormat = "strong" | "em" | "u" | "s" | "code" | "block" | "quote" | "link";
export type TextPart = { text: string; format?: TextFormat; url?: string; children?: TextPart[] };

// Code and manual links are opaque. Match bare web addresses as a whole so
// their underscores and punctuation reach the existing auto-linker intact.
const tokens = new RegExp([
  /^```[^\n`]*\n(?<block>[\s\S]+?)\n```$/,
  /^> (?<quote>[^\n]+)/,
  /`(?<code>[^`\n]+)`/,
  /\[(?<link>[^\[\]\n]+)\]\((?<url>https?:\/\/[^\s()]+)\)/,
  /\*\*(?<strong>[^\n]+?)\*\*(?!\*)/,
  /\+\+(?<u>[^\n]+?)\+\+/,
  /~~(?<s>[^\n]+?)~~/,
  /(?<!\*)\*(?<italic>[^*\n]+)\*(?!\*)/,
  /(?<![\p{L}\p{N}_])_(?<em>[^_\n]+)_(?![\p{L}\p{N}_])/u,
  /(?:https?:\/\/|www\.)[^\s<>"`]+/,
].map(pattern => pattern.source).join("|"), "gimu");

export function messageParts(source: string, depth = 0): TextPart[] {
  if (depth >= 6) return [{ text: source }];
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of source.matchAll(tokens)) {
    const groups = match.groups!;
    const key = Object.keys(groups).find(name => groups[name] !== undefined);
    if (!key) continue;
    const body = groups[key];
    const format = key === "italic" ? "em" : key as TextFormat;
    if (!body.trim() || (format === "em" && body.trim() !== body)) continue;
    if (match.index > from) parts.push({ text: source.slice(from, match.index) });
    if (format === "link") parts.push({ format, text: body, url: groups.url });
    else if (format === "code" || format === "block") parts.push({ format, text: body });
    else {
      const children = messageParts(body, depth + 1);
      parts.push({ format, children, text: children.map(part => part.text).join("") });
    }
    from = match.index + match[0].length;
  }
  if (from < source.length) parts.push({ text: source.slice(from) });
  return parts;
}

export function plainMessage(source: string) {
  return messageParts(source).map(part => part.text).join("");
}

export function linkUrl(value: string) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* An invalid link label stays plain text. */ }
}

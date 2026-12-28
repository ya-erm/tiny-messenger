// Each leaf contains exactly the text rendered into the selection.
export type TextFormat = "strong" | "em" | "u" | "s" | "code" | "block" | "quote" | "link";
export type TextPart = { text: string; format?: TextFormat; url?: string; children?: TextPart[] };

// Code and manual links are opaque. Match bare web addresses as a whole so
// their underscores and punctuation reach the existing auto-linker intact.
const tokens = new RegExp([
  /^```[^\n`]*\n(?<block>[\s\S]+?)\n```$/,
  /^>(?: |(?=\n>))(?<quote>[^\n]*)/,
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
  if (!depth) source = source.replace(/\r\n?/g, "\n");
  if (depth >= 6) return [{ text: source }];
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of source.matchAll(tokens)) {
    const groups = match.groups!;
    const key = Object.keys(groups).find(name => groups[name] !== undefined);
    if (!key) continue;
    const body = groups[key];
    const format = key === "italic" ? "em" : key as TextFormat;
    if ((!body.trim() && format !== "quote") || (format === "em" && body.trim() !== body)) continue;
    const gap = source.slice(from, match.index);
    const previous = parts.at(-1);
    const children = format === "code" || format === "block" || format === "link"
      ? undefined : messageParts(body, depth + 1);
    const text = children ? children.map(part => part.text).join("") : body;
    // Older clients fenced each code line separately. A single newline
    // continues a block, while a blank line or intervening text separates it.
    if ((format === "quote" || format === "block") && previous?.format === format && gap === "\n") {
      previous.text += gap + text;
      if (previous.children && children) previous.children.push({ text: gap }, ...children);
    } else {
      if (gap) parts.push({ text: gap });
      parts.push({ format, text, children, url: groups.url });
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

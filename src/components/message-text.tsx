import { Fragment, memo, type ReactNode } from "react";
import { EmojiText } from "@/components/emoji";
import { messageTextParts } from "@/lib/message-links";
import { linkUrl, messageParts, type TextPart } from "@/lib/message-format";

function renderParts(parts: TextPart[], disabled: boolean): ReactNode {
  return parts.map(({ format, text, url, children }, index) => {
    if (format === "code" || format === "block") {
      return <code key={index} className={format === "block" ? "message-code-block" : undefined}>{text}</code>;
    }
    if (format === "link" || !format) {
      const links = url ? [{ text, href: linkUrl(url) }] : messageTextParts(text);
      return <Fragment key={index}>{links.map((part, i) => part.href && disabled
        ? <span key={i} className="message-link"><EmojiText text={part.text} /></span>
        : part.href
        ? <a key={i} className="message-link" href={part.href} data-tooltip={part.href} target="_blank" rel="noopener noreferrer"><EmojiText text={part.text} /></a>
        : <EmojiText key={i} text={part.text} />)}</Fragment>;
    }
    const Tag = format === "quote" ? "span" : format;
    return <Tag key={index} className={format === "quote" ? "message-blockquote" : undefined}>{renderParts(children!, disabled)}</Tag>;
  });
}

export const MessageText = memo(function MessageText({ text, disabled = false }: { text: string; disabled?: boolean }) {
  return <span className="message-text">{renderParts(messageParts(text), disabled)}</span>;
});

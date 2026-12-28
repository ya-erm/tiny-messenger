import { baseKeymap, setBlockType, splitBlockAs, toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { Mark, type Node, Schema, Slice } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { linkUrl, messageParts, type TextFormat, type TextPart } from "@/lib/message-format";

const schema = new Schema({
  nodes: {
    doc: { content: "(paragraph | quote | block)+" },
    paragraph: { content: "text*", toDOM: () => ["p", 0], parseDOM: [{ tag: "p" }, { tag: "div" }] },
    quote: { content: "text*", toDOM: () => ["blockquote", 0], parseDOM: [{ tag: "blockquote" }] },
    block: { content: "text*", marks: "", code: true, toDOM: () => ["pre", 0], parseDOM: [{ tag: "pre" }] },
    text: {},
  },
  marks: {
    strong: { toDOM: () => ["strong", 0], parseDOM: [{ tag: "strong" }, { tag: "b" }] },
    em: { toDOM: () => ["em", 0], parseDOM: [{ tag: "em" }, { tag: "i" }] },
    u: { toDOM: () => ["u", 0], parseDOM: [{ tag: "u" }] },
    s: { toDOM: () => ["s", 0], parseDOM: [{ tag: "s" }] },
    code: { code: true, excludes: "_", toDOM: () => ["code", 0], parseDOM: [{ tag: "code" }] },
    link: {
      attrs: { href: {} }, inclusive: false,
      toDOM: mark => ["a", { "data-tooltip": mark.attrs.href, class: "message-link" }, 0],
      parseDOM: [{ tag: "a[data-tooltip]", getAttrs: el => {
        const href = linkUrl(el.dataset.tooltip ?? "");
        return href ? { href } : false;
      } }],
    },
  },
});

// Only the message string crosses the editor boundary. Never store or inject HTML.
function parseMessage(source: string, defaultType = schema.nodes.paragraph) {
  const lines: Node[] = [];
  let type = defaultType, line: Node[] = [];
  function finishLine(nextType = defaultType) {
    lines.push(type.create(null, line));
    type = nextType;
    line = [];
  }
  function append(parts: TextPart[], marks: readonly Mark[], parent = defaultType) {
    for (const { text, format, url, children } of parts) {
      const isBlock = format === "block" || format === "quote";
      const lineType = isBlock ? schema.nodes[format] : parent;
      if (isBlock) type = lineType;
      let next = marks;
      if (format === "link") {
        const href = url && linkUrl(url);
        if (href) next = schema.mark("link", { href }).addToSet(marks);
      } else if (format && !isBlock) next = schema.mark(format).addToSet(marks);
      if (children) append(children, next, lineType);
      else text.split("\n").forEach((value, index) => {
        if (index) finishLine(lineType);
        if (value) line.push(schema.text(value, next));
      });
    }
  }
  append(messageParts(source), []);
  finishLine();
  return schema.nodes.doc.create(null, lines);
}

const markers: Record<string, string> = { strong: "**", em: "_", u: "++", s: "~~", code: "`" };

function serializeMessage(doc: Node) {
  const lines: string[] = [];
  const blockLines: string[] = [];
  doc.forEach((line, _, index) => {
    let value = "", active: readonly Mark[] = [];
    const starts: number[] = [];
    // Keep shared marks open across changes to nested styles.
    function changeMarks(next: readonly Mark[], following = "") {
      let shared = 0;
      while (shared < active.length && shared < next.length && active[shared].eq(next[shared])) shared++;
      for (let i = active.length - 1; i >= shared; i--) {
        const mark = active[i];
        const start = starts[i];
        const content = value.slice(start);
        value = value.slice(0, start);
        if (mark.type === schema.marks.link) {
          value += "[" + content + "](" + mark.attrs.href.replaceAll("(", "%28").replaceAll(")", "%29") + ")";
        } else {
          let marker = markers[mark.type.name];
          // Underscores inside identifiers are literal. Use stars for a partial word.
          const parentStart = i ? starts[i - 1] : 0;
          const insideWord = (start > parentStart && /[\p{L}\p{N}_]$/u.test(value))
            || ((!i || i <= shared) && /^[\p{L}\p{N}_]/u.test(following));
          if (marker === "_" && (insideWord || content.includes("_"))) marker = "*";
          value += content.replace(/\S(?:.*\S)?/s, body => marker + body + marker);
        }
      }
      for (let i = shared; i < next.length; i++) starts[i] = value.length;
      active = next;
    }
    line.forEach(child => {
      changeMarks(child.marks, child.text);
      value += child.text;
    });
    changeMarks([]);
    if (line.type === schema.nodes.paragraph) {
      lines.push(value);
      return;
    }
    blockLines.push(value);
    if (doc.maybeChild(index + 1)?.type === line.type) return;
    const body = blockLines.join("\n");
    if (!body.trim()) lines.push(body);
    else if (line.type === schema.nodes.block) lines.push("```\n" + body + "\n```");
    else lines.push(blockLines.map(text => "> " + text).join("\n"));
    blockLines.length = 0;
  });
  return lines.join("\n");
}

const continueLine = splitBlockAs(node => ({ type: node.type }));

export function editorState(source: string) {
  const doc = parseMessage(source);
  return EditorState.create({
    doc, selection: TextSelection.atEnd(doc),
    plugins: [history(), keymap({ "Mod-z": undo, "Shift-Mod-z": redo, "Mod-y": redo, "Shift-Enter": continueLine }), keymap(baseKeymap)],
  });
}

export function activeFormats({ selection, doc, storedMarks }: EditorState) {
  const { from, to, $from, empty } = selection;
  let marks = empty ? storedMarks ?? $from.marks() : undefined;
  let block = $from.parent.type.name;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock && node.type.name !== block) block = "";
    if (!empty && node.isText && node.textBetween(Math.max(0, from - pos), Math.min(node.nodeSize, to - pos)).trim()) {
      marks = marks ? marks.filter(mark => mark.isInSet(node.marks)) : node.marks;
    }
  });
  return new Set([block, ...(marks ?? []).map(mark => mark.type.name)]);
}

export function applyFormat(view: EditorView, format: TextFormat | "plain", href?: string) {
  const { state, dispatch } = view;
  const { from, to, empty } = state.selection;
  if (format === "plain") {
    const tr = state.tr.removeMark(from, to);
    tr.setBlockType(from, to, schema.nodes.paragraph);
    dispatch(tr);
  } else if (format === "quote" || format === "block") {
    const type = activeFormats(state).has(format) ? schema.nodes.paragraph : schema.nodes[format];
    setBlockType(type)(state, dispatch);
  } else if (format === "link" && href) {
    const tr = state.tr;
    if (empty) tr.insertText(href);
    dispatch(tr.addMark(from, empty ? from + href.length : to, schema.mark("link", { href })));
  } else {
    toggleMark(schema.marks[format], null, { removeWhenPresent: false })(state, dispatch);
  }
  view.focus();
}

export function createMessageEditor(host: HTMLElement, source: string, onChange: (state: EditorState, text?: string) => void) {
  const view = new EditorView(host, {
    state: editorState(source),
    attributes: { role: "textbox", "aria-label": "Сообщение", "aria-multiline": "true" },
    handleDOMEvents: {
      drop: (_, event) => event.dataTransfer?.types.includes("Files") ?? false,
    },
    handleTextInput(view, from, to, text) {
      // Convert a completed inline Markdown expression without reparsing
      // previously styled text or disturbing an IME composition.
      if (view.composing || from !== to || !/[*_+~`)]$/.test(text) || text.includes("\n")) return false;
      const $pos = view.state.doc.resolve(from);
      const before = $pos.nodeBefore;
      if (!before?.isText || before.marks.length || $pos.parent.type.spec.code || before.textContent.includes("\n")) return false;
      const typed = before.textContent + text;
      const parsed = parseMessage(typed);
      const line = parsed.firstChild!;
      if (line.type !== schema.nodes.paragraph || !line.lastChild?.marks.length || line.textContent === typed) return false;
      const tr = view.state.tr.replaceWith(from - before.nodeSize, to, line.content);
      view.dispatch(tr.setStoredMarks([]).scrollIntoView());
      return true;
    },
    handlePaste(view, event) {
      const text = event.clipboardData?.getData("text/plain");
      const { $from } = view.state.selection;
      if (!text || $from.parent.type.spec.code) return false;
      const doc = parseMessage(text, $from.parent.type);
      const tr = view.state.tr;
      if (doc.childCount === 1 && doc.firstChild?.type === $from.parent.type && doc.textContent === text) {
        tr.insertText(text);
      } else if (!$from.parent.content.size && view.state.selection.empty) {
        // An open slice would discard the first pasted line's block type.
        tr.replaceSelection(new Slice(doc.content, 0, 0));
      } else tr.replaceSelection(Slice.maxOpen(doc.content));
      view.dispatch(tr.scrollIntoView());
      return true;
    },
    dispatchTransaction(tr) {
      const state = view.state.apply(tr);
      view.updateState(state);
      onChange(state, tr.docChanged ? serializeMessage(state.doc) : undefined);
    },
  });
  return view;
}

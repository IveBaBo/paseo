import { i18n } from "@/i18n/i18next";

/** Selections larger than this are refused; a select-all over a whole document is not a question. */
export const MAX_SELECTION_CHARS = 10_000;

export interface SelectionCapture {
  text: string;
  rect: {
    top: number;
    left: number;
    width: number;
    height: number;
    bottom: number;
  };
}

/**
 * The DOM selection as a capture worth acting on, or null: no selection, a collapsed caret, a
 * selection that is not inside `container`, whitespace-only text, or one over the size cap.
 */
export function readSelectionInContainer(container: Node | null): SelectionCapture | null {
  if (!container) return null;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const text = selection.toString();
  if (!text.trim() || text.length > MAX_SELECTION_CHARS) return null;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return {
    text,
    rect: {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      bottom: rect.bottom,
    },
  };
}

/** The selection as a Markdown blockquote, with a blank line after it for the user to type on. */
export function quoteSelection(text: string): string {
  return `${text
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n")}\n\n`;
}

/**
 * The explanation's required shape: every point is an English paragraph followed immediately by
 * its Chinese counterpart, in pairs, with no mixing inside a paragraph. A fixed instruction —
 * not localized — so the model receives the same contract from every user of the app.
 */
export const BILINGUAL_EXPLAIN_INSTRUCTION =
  "Format the explanation as paired paragraphs: for each point, write the English paragraph " +
  "first, then the matching Chinese paragraph immediately after it. Keep the English/Chinese " +
  "pairs in step until the explanation is complete, and never mix the two languages inside " +
  "one paragraph.";

/** The message the Explain action sends: an instruction carrying the source, then the selection. */
export function buildExplainPrompt(selection: string, source: string): string {
  return `${i18n.t("selectionActions.explainPrompt", {
    source,
  })}\n\n${BILINGUAL_EXPLAIN_INSTRUCTION}\n\n${quoteSelection(selection).trimEnd()}`;
}

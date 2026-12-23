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
 * The explanation's required bilingual shape: every point is an English paragraph followed
 * immediately by its Chinese counterpart, in pairs, with no mixing inside a paragraph. A fixed
 * instruction — not localized — so the model receives the same contract from every user of the app.
 */
export const BILINGUAL_EXPLAIN_INSTRUCTION =
  "Format the explanation as paired paragraphs: for each point, write the English paragraph " +
  "first, then the matching Chinese paragraph immediately after it. Keep the English/Chinese " +
  "pairs in step until the explanation is complete, and never mix the two languages inside " +
  "one paragraph.";

/** The language an explanation is answered in; the default answers in Chinese. */
export type ExplainLanguage = "zh" | "en" | "zh-en";

export const DEFAULT_EXPLAIN_LANGUAGE: ExplainLanguage = "zh";

/** Fixed English instructions per language, so every user sends the model the same contract. */
const EXPLAIN_LANGUAGE_INSTRUCTIONS: Record<ExplainLanguage, string> = {
  zh: "Write the explanation in Chinese.",
  en: "Write the explanation in English.",
  "zh-en": BILINGUAL_EXPLAIN_INSTRUCTION,
};

/** The message the Explain action sends: an instruction carrying the source, then the selection. */
export function buildExplainPrompt(
  selection: string,
  source: string,
  language: ExplainLanguage = DEFAULT_EXPLAIN_LANGUAGE,
): string {
  return `${i18n.t("selectionActions.explainPrompt", {
    source,
  })}\n\n${EXPLAIN_LANGUAGE_INSTRUCTIONS[language]}\n\n${quoteSelection(selection).trimEnd()}`;
}

/** The explain channel's own failure codes, as the i18n key each maps to. */
export type ExplainErrorKey = "hostTooOld" | "hostDisconnected" | "noChatConfig";

const EXPLAIN_ERROR_CODES: Record<string, ExplainErrorKey> = {
  "explain.hostTooOld": "hostTooOld",
  "explain.hostDisconnected": "hostDisconnected",
  "explain.noChatConfig": "noChatConfig",
};

/**
 * A known explain failure code as its i18n key under `selectionActions.dialog.errors`, or null for
 * any other error text (network strings and the like are shown as the host worded them).
 */
export function mapExplainError(error: string | null): ExplainErrorKey | null {
  if (!error) return null;
  return EXPLAIN_ERROR_CODES[error] ?? null;
}

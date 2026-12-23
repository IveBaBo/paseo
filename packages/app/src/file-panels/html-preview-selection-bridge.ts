import type { ForeignSelectionRect } from "@/selection-chat-actions/foreign-selection";

/**
 * The selection size cap. It mirrors MAX_SELECTION_CHARS in selection-chat-actions/model —
 * imported there only by the tests, because the module itself initializes i18n, which no preview
 * consumer should pay for.
 */
export const BRIDGE_MAX_SELECTION_CHARS = 10_000;

/**
 * The selection bridge for sandboxed preview frames. A preview document has an opaque origin, so
 * the host's window.getSelection cannot see into it; this script — injected into every preview by
 * FileHtmlPreview — is the frame's side of the relay. It runs under the preview's own CSP
 * (script-src 'unsafe-inline'), needs nothing the sandbox withholds (postMessage crosses the
 * sandbox boundary by design), and only ever reports upward: the toolbar opens on mouseup, stands
 * down when the selection collapses, and reposts the rect when the page scrolls.
 *
 * targetOrigin is "*" because an opaque-origin frame cannot know its parent's origin; the parent
 * trusts only messages whose source is the frame it embedded (see FileHtmlPreview).
 */
export const PREVIEW_SELECTION_MESSAGE_TYPE = "paseo-preview-selection";

/** A relayed selection, positioned in the frame's own viewport. */
export interface RelayedPreviewSelection extends ForeignSelectionRect {
  text: string;
}

export interface PreviewSelectionMessage {
  type: typeof PREVIEW_SELECTION_MESSAGE_TYPE;
  /** The frame's selection, or null when it was cleared or collapsed. */
  capture: RelayedPreviewSelection | null;
}

/** The bridge script as head markup for withPreviewCsp — inline, so no CSP change is needed. */
export const previewSelectionBridgeHead = `<script>(function () {
  "use strict";
  var MAX_CHARS = ${BRIDGE_MAX_SELECTION_CHARS};
  function read() {
    var selection = document.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    var text = selection.toString();
    if (!text.trim() || text.length > MAX_CHARS) return null;
    var rect = selection.getRangeAt(0).getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return { text: text, top: rect.top, left: rect.left, width: rect.width, height: rect.height };
  }
  function post(capture) {
    parent.postMessage({ type: "${PREVIEW_SELECTION_MESSAGE_TYPE}", capture: capture }, "*");
  }
  document.addEventListener("mouseup", function () {
    setTimeout(function () { post(read()); }, 0);
  }, true);
  document.addEventListener("selectionchange", function () {
    if (read() === null) post(null);
  });
  window.addEventListener("scroll", function () {
    var capture = read();
    if (capture) post(capture);
  }, true);
})();</script>`;

function finiteRect(value: Record<string, unknown>): ForeignSelectionRect | null {
  const { top, left, width, height } = value;
  if (
    typeof top !== "number" ||
    !Number.isFinite(top) ||
    typeof left !== "number" ||
    !Number.isFinite(left) ||
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    typeof height !== "number" ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  return { top, left, width, height };
}

/**
 * An untrusted postMessage payload as our protocol's message, or null when it is anything else.
 * The frame's document is agent-written HTML: every field is checked, the text is refused past the
 * selection cap, and a rect that is not four finite numbers is dropped — it only positions a menu,
 * but it is still untrusted input at a trust boundary.
 */
export function parsePreviewSelectionMessage(data: unknown): PreviewSelectionMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, capture } = data as Record<string, unknown>;
  if (type !== PREVIEW_SELECTION_MESSAGE_TYPE) return null;
  if (capture === null) return { type: PREVIEW_SELECTION_MESSAGE_TYPE, capture: null };
  if (typeof capture !== "object" || capture === null) return null;
  const record = capture as Record<string, unknown>;
  if (
    typeof record.text !== "string" ||
    !record.text.trim() ||
    record.text.length > BRIDGE_MAX_SELECTION_CHARS
  ) {
    return null;
  }
  const rect = finiteRect(record);
  if (!rect) return null;
  return { type: PREVIEW_SELECTION_MESSAGE_TYPE, capture: { text: record.text, ...rect } };
}

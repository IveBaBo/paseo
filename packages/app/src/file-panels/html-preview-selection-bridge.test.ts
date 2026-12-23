import { describe, expect, it } from "vitest";
import { MAX_SELECTION_CHARS } from "@/selection-chat-actions/model";
import {
  BRIDGE_MAX_SELECTION_CHARS,
  type PreviewSelectionMessage,
  parsePreviewSelectionMessage,
  PREVIEW_SELECTION_MESSAGE_TYPE,
  previewSelectionBridgeHead,
} from "./html-preview-selection-bridge";

// The bridge cannot import the model's constant without initializing i18n in every preview
// consumer, so it carries its own — pinned here against drifting from the model's.
expect(BRIDGE_MAX_SELECTION_CHARS).toBe(MAX_SELECTION_CHARS);

function selection(overrides: Record<string, unknown> = {}) {
  return {
    text: "selected words",
    top: 10,
    left: 20,
    width: 100,
    height: 14,
    ...overrides,
  };
}

describe("parsePreviewSelectionMessage", () => {
  it("accepts the bridge's own message shape", () => {
    const message: PreviewSelectionMessage = {
      type: PREVIEW_SELECTION_MESSAGE_TYPE,
      capture: selection(),
    };
    expect(parsePreviewSelectionMessage(message)).toEqual(message);
  });

  it("accepts a cleared selection", () => {
    expect(
      parsePreviewSelectionMessage({ type: PREVIEW_SELECTION_MESSAGE_TYPE, capture: null }),
    ).toEqual({ type: PREVIEW_SELECTION_MESSAGE_TYPE, capture: null });
  });

  it("refuses anything that is not the protocol", () => {
    expect(parsePreviewSelectionMessage(null)).toBeNull();
    expect(parsePreviewSelectionMessage("string")).toBeNull();
    expect(parsePreviewSelectionMessage({ type: "other" })).toBeNull();
    expect(parsePreviewSelectionMessage({ type: PREVIEW_SELECTION_MESSAGE_TYPE })).toBeNull();
    expect(
      parsePreviewSelectionMessage({ type: PREVIEW_SELECTION_MESSAGE_TYPE, capture: 3 }),
    ).toBeNull();
  });

  it("refuses a capture whose fields are not what they claim to be", () => {
    expect(
      parsePreviewSelectionMessage({
        type: PREVIEW_SELECTION_MESSAGE_TYPE,
        capture: selection({ text: 7 }),
      }),
    ).toBeNull();
    expect(
      parsePreviewSelectionMessage({
        type: PREVIEW_SELECTION_MESSAGE_TYPE,
        capture: selection({ text: "   " }),
      }),
    ).toBeNull();
    expect(
      parsePreviewSelectionMessage({
        type: PREVIEW_SELECTION_MESSAGE_TYPE,
        capture: selection({ top: NaN }),
      }),
    ).toBeNull();
    expect(
      parsePreviewSelectionMessage({
        type: PREVIEW_SELECTION_MESSAGE_TYPE,
        capture: selection({ width: "100" }),
      }),
    ).toBeNull();
    expect(
      parsePreviewSelectionMessage({
        type: PREVIEW_SELECTION_MESSAGE_TYPE,
        capture: { text: "x" },
      }),
    ).toBeNull();
  });

  it("refuses selections past the size cap, like the host-side reader does", () => {
    expect(
      parsePreviewSelectionMessage({
        type: PREVIEW_SELECTION_MESSAGE_TYPE,
        capture: selection({ text: "x".repeat(MAX_SELECTION_CHARS + 1) }),
      }),
    ).toBeNull();
  });
});

describe("previewSelectionBridgeHead", () => {
  it("carries the protocol marker and the size cap into the frame", () => {
    expect(previewSelectionBridgeHead).toContain(PREVIEW_SELECTION_MESSAGE_TYPE);
    expect(previewSelectionBridgeHead).toContain(`MAX_CHARS = ${MAX_SELECTION_CHARS}`);
    expect(previewSelectionBridgeHead.startsWith("<script>")).toBe(true);
  });
});

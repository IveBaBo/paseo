// @vitest-environment jsdom

import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FileHtmlPreview } from "./html-preview.web";
import { PREVIEW_SELECTION_MESSAGE_TYPE } from "./html-preview-selection-bridge";

describe("FileHtmlPreview on web", () => {
  it("loads a changed document in a new frame", () => {
    const view = render(<FileHtmlPreview html="<h1>First plan</h1>" testID="preview" />);
    const firstFrame = view.getByTestId("preview");

    view.rerender(<FileHtmlPreview html="<h1>Changed plan</h1>" testID="preview" />);
    const changedFrame = view.getByTestId("preview");

    expect(changedFrame).not.toBe(firstFrame);
    expect(decodeURIComponent(changedFrame.getAttribute("src") ?? "")).toContain("Changed plan");
  });

  it("injects the selection bridge before the document, under the unchanged preview policy", () => {
    const view = render(<FileHtmlPreview html="<h1>Plan</h1>" testID="preview" />);
    const src = decodeURIComponent(
      within(view.container).getByTestId("preview").getAttribute("src") ?? "",
    );

    // The bridge is head markup after the policy meta and before the document, so the frame
    // relays selections from the moment it parses — and the policy itself is untouched.
    const policy = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:";
    expect(src.indexOf(policy)).toBeGreaterThanOrEqual(0);
    expect(src.indexOf(PREVIEW_SELECTION_MESSAGE_TYPE)).toBeGreaterThan(src.indexOf(policy));
    expect(src.indexOf(PREVIEW_SELECTION_MESSAGE_TYPE)).toBeLessThan(src.indexOf("<h1>Plan</h1>"));
  });

  it("reports oversized desktop previews using the encoded URL length", () => {
    window.paseoDesktop = { platform: "linux" };
    try {
      // Percent encoding puts this document over the limit even though its source is smaller.
      const html = `<h1>Slides</h1><!--${" ".repeat(750_000)}-->`;
      const view = render(<FileHtmlPreview html={html} testID="preview" />);

      const preview = within(view.container);
      const status = preview.getByRole("status");
      const message = within(status).getByText("panels.file.tooLargeToDisplay");
      expect(getComputedStyle(message).color).toBe("rgb(102, 102, 102)");
      expect(preview.queryByTestId("preview")).toBeNull();

      view.rerender(<FileHtmlPreview html="<h1>Slides</h1>" testID="preview" />);
      expect(preview.getByTestId("preview").getAttribute("sandbox")).toBe("allow-scripts");
    } finally {
      delete window.paseoDesktop;
    }
  });
});

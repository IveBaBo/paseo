import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { SelectionChatActionsSurface } from "@/selection-chat-actions/surface.web";
import { useExplainStore } from "@/selection-chat-actions/explain-store";
import type { SelectionChatActions } from "@/selection-chat-actions/use-selection-chat-actions";
import { FileHtmlPreview } from "./html-preview.web";

// Real Chromium, the real sandboxed data: document and the real bridge script injected into it:
// the frame selects its own text and reports its mouseup (the way the html-frame tests drive
// pages), and everything after that — the postMessage relay, the host's source/origin checks, the
// coordinate offset, the anti-nuisance delay, the toolbar and its actions — is the shipped path.

beforeEach(() => vi.stubGlobal("React", React));

const FILL_STYLE = { flex: 1, minHeight: 0 } as const;
/** The pane the surface and its frame fill, as the mount sites size it. */
const PANE_HEIGHT_PX = 400;
const PANE_WIDTH_PX = 600;
const DRIVER_START_MS = 50;
const DRIVER_CLEAR_MS = 700;
const BEFORE_DELAY_MS = 80;
const CHAIN_TIMEOUT_MS = 5_000;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  container?.remove();
  useExplainStore.setState({ active: null, standaloneHistoryOpen: false });
  root = null;
  container = null;
});

async function mountPreviewOverSurface(actions: SelectionChatActions, html: string) {
  container = document.createElement("div");
  container.style.cssText = `height: ${PANE_HEIGHT_PX}px; width: ${PANE_WIDTH_PX}px; display: flex; flex-direction: column;`;
  document.body.appendChild(container);
  root = createRoot(container);
  root.render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <SelectionChatActionsSurface actions={actions} sourceLabel="plan.html" style={FILL_STYLE}>
          <FileHtmlPreview html={html} testID="file-html-preview" />
        </SelectionChatActionsSurface>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return await vi.waitFor(() => {
    const frame = document.querySelector<HTMLIFrameElement>('[data-testid="file-html-preview"]');
    if (!frame) throw new Error("preview frame not mounted");
    return frame;
  });
}

function menuItem(testID: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const item = document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
    if (!item) throw new Error(`no menu item ${testID}`);
    return item;
  });
}

function stubActions() {
  return {
    explain: vi.fn(async (_selection: string, _source: string) => {}),
    quote: vi.fn((_selection: string) => {}),
  } satisfies SelectionChatActions;
}

function toolbarCount(): number {
  return document.querySelectorAll('[data-menu-surface="true"]').length;
}

async function waitForToolbarCount(count: number, what: string) {
  await vi.waitFor(
    () => {
      if (toolbarCount() !== count) throw new Error(what);
    },
    { timeout: CHAIN_TIMEOUT_MS },
  );
}

/** A frame-side driver: select the paragraph, then report the mouseup the bridge listens for. */
const SELECT_DRIVER = `<p id="selectable">frame selection words</p>
<script>
  setTimeout(function () {
    var range = document.createRange();
    range.selectNodeContents(document.getElementById("selectable"));
    var selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, ${DRIVER_START_MS});
</script>`;

describe("FileHtmlPreview selections reach the chat actions toolbar", () => {
  it("offers explain on a selection made inside the sandboxed frame, end to end", async () => {
    const actions = stubActions();
    await mountPreviewOverSurface(actions, SELECT_DRIVER);

    // The anti-nuisance delay still governs a relayed selection.
    await new Promise((resolve) => setTimeout(resolve, BEFORE_DELAY_MS));
    expect(toolbarCount()).toBe(0);

    await waitForToolbarCount(1, "toolbar has not opened for the frame's selection");
    await page.elementLocator(await menuItem("selection-actions-explain")).click();
    expect(actions.explain).toHaveBeenCalledWith("frame selection words", "plan.html");
  });

  it("stands the toolbar down when the frame clears its selection", async () => {
    const actions = stubActions();
    await mountPreviewOverSurface(
      actions,
      `${SELECT_DRIVER}
<script>
  setTimeout(function () { window.getSelection().removeAllRanges(); }, ${DRIVER_CLEAR_MS});
</script>`,
    );
    await waitForToolbarCount(1, "toolbar has not opened");
    await waitForToolbarCount(0, "toolbar still up after the frame cleared its selection");
    expect(actions.explain).not.toHaveBeenCalled();
  });
});

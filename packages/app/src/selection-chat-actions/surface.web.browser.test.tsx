import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings/storage";
import { SelectionChatActionsSurface } from "./surface.web";
import {
  FOREIGN_SELECTION_EVENT,
  type ForeignSelectionDetail,
  type ForeignSelectionRect,
} from "./foreign-selection";
import { useExplainStore } from "./explain-store";
import type { SelectionChatActions } from "./use-selection-chat-actions";

beforeEach(() => vi.stubGlobal("React", React));

/** What every mount site passes so the surface fills its flex-column pane. */
const FILL_STYLE = { flex: 1, minHeight: 0 } as const;

/** Blank chrome beside the message: unselectable, like the app's own. */
const BLANK_STYLE = { height: 48, userSelect: "none" } as const;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  container?.remove();
  window.getSelection()?.removeAllRanges();
  useExplainStore.setState({ active: null, standaloneHistoryOpen: false });
  root = null;
  container = null;
});

function mountSurface(
  actions: SelectionChatActions | null,
  options: { selectionToolbarEnabled?: boolean } = {},
) {
  const queryClient = new QueryClient();
  if (options.selectionToolbarEnabled !== undefined) {
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
      ...DEFAULT_CLIENT_SETTINGS,
      selectionToolbarEnabled: options.selectionToolbarEnabled,
    });
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  root.render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <SelectionChatActionsSurface actions={actions} sourceLabel="notes.md">
          <p data-testid="selectable">hello selection</p>
          {/* Blank chrome around the message: unselectable, like the app's own. */}
          <div data-testid="blank" style={BLANK_STYLE} />
        </SelectionChatActionsSurface>
      </I18nextProvider>
    </QueryClientProvider>,
  );
}

function selectContents(element: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function mouseUp(element: HTMLElement) {
  element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
}

async function selectableParagraph(): Promise<HTMLElement> {
  return await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>("[data-testid='selectable']");
    if (!element) throw new Error("not mounted");
    return element;
  });
}

/** Selects and waits out the anti-nuisance delay, leaving the open menu's rows to assert on. */
async function selectAndWaitForMenu() {
  const selectable = await selectableParagraph();
  selectContents(selectable);
  mouseUp(selectable);
  return await vi.waitFor(() => {
    const menu = document.querySelector<HTMLElement>('[data-menu-surface="true"]');
    if (!menu) throw new Error("menu has not opened");
    return menu;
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

// A relayed selection as the preview frame's host side dispatches it: a fixed in-viewport rect
// and an anchor that keeps reporting it (or stops, to stand the toolbar down).
const RELAYED_RECT: ForeignSelectionRect = { top: 40, left: 16, width: 120, height: 14 };

function relaySelection(element: Element, detail: ForeignSelectionDetail) {
  element.dispatchEvent(
    new CustomEvent<ForeignSelectionDetail>(FOREIGN_SELECTION_EVENT, { bubbles: true, detail }),
  );
}

function relayedSelectionDetail(
  text: string,
  anchor: (() => ForeignSelectionRect | null) | null = () => RELAYED_RECT,
): ForeignSelectionDetail {
  return { capture: { text, rect: RELAYED_RECT }, anchor };
}

describe("SelectionChatActionsSurface", () => {
  it("offers the actions on a mouse selection and quotes the selected text", async () => {
    const actions = stubActions();
    mountSurface(actions);
    await selectAndWaitForMenu();

    await page.elementLocator(await menuItem("selection-actions-quote")).click();
    expect(actions.quote).toHaveBeenCalledWith("hello selection");
  });

  it("sends the source label with the explain action", async () => {
    const actions = stubActions();
    mountSurface(actions);
    await selectAndWaitForMenu();

    await page.elementLocator(await menuItem("selection-actions-explain")).click();
    expect(actions.explain).toHaveBeenCalledWith("hello selection", "notes.md");
  });

  it("opens the explanation history from the overflow row's page", async () => {
    const actions = stubActions();
    mountSurface(actions);
    await selectAndWaitForMenu();

    await page.elementLocator(await menuItem("selection-actions-more")).click();
    await page.elementLocator(await menuItem("selection-actions-history")).click();
    expect(useExplainStore.getState().standaloneHistoryOpen).toBe(true);
    // The menu stood down; the actions were not spent on it.
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
    });
    expect(actions.explain).not.toHaveBeenCalled();
    expect(actions.quote).not.toHaveBeenCalled();
  });

  it("waits out the delay before appearing, so a select-to-copy is not interrupted", async () => {
    mountSurface(stubActions());
    const selectable = await selectableParagraph();
    selectContents(selectable);
    mouseUp(selectable);
    // Before the delay elapses there is nothing on screen.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
    // After it, the menu has appeared.
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(1);
    });
  });

  it("offers nothing while the toolbar is turned off in settings", async () => {
    mountSurface(stubActions(), { selectionToolbarEnabled: false });
    const selectable = await selectableParagraph();
    selectContents(selectable);
    mouseUp(selectable);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
  });

  it("dismisses on Escape and offers nothing without actions", async () => {
    const actions = stubActions();
    mountSurface(actions);
    await selectAndWaitForMenu();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
    });

    root!.unmount();
    root = createRoot(container!);
    const queryClient = new QueryClient();
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <SelectionChatActionsSurface actions={null} sourceLabel="notes.md">
            <p data-testid="selectable">hello selection</p>
          </SelectionChatActionsSurface>
        </I18nextProvider>
      </QueryClientProvider>,
    );
    const again = await selectableParagraph();
    selectContents(again);
    mouseUp(again);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
  });

  it("keeps the menu through a scroll while its selection stays in view", async () => {
    mountSurface(stubActions());
    await selectAndWaitForMenu();
    window.dispatchEvent(new Event("scroll", { bubbles: false }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    // The selection never left the viewport, so the menu re-anchored and stayed.
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(1);
  });

  it("stands the toolbar down on a blank click, and for good", async () => {
    mountSurface(stubActions());
    await selectAndWaitForMenu();

    // A real click on unselectable chrome. While the menu is open its backdrop is what the
    // pointer meets; the click neither collapses the selection nor reaches a menu row, and the
    // toolbar must still be gone the moment the press lands — and stay gone past the delay that
    // would otherwise bring it straight back.
    const blank = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-testid='blank']");
      if (!element) throw new Error("blank not mounted");
      return element;
    });
    await page.elementLocator(blank).click();
    expect(window.getSelection()?.toString()).toBe("hello selection");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
  });

  it("does not bring a dismissed toolbar back for a click that left the selection untouched", async () => {
    mountSurface(stubActions());
    await selectAndWaitForMenu();
    // Escape stands the toolbar down but keeps the selection; a later click on unselectable
    // chrome is not a selection being made and must not re-open the toolbar.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
    });
    expect(window.getSelection()?.toString()).toBe("hello selection");

    const blank = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-testid='blank']");
      if (!element) throw new Error("blank not mounted");
      return element;
    });
    await page.elementLocator(blank).click();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
  });

  it("offers the actions on a selection relayed from a preview frame and quotes its text", async () => {
    const actions = stubActions();
    mountSurface(actions);
    const selectable = await selectableParagraph();
    relaySelection(selectable, relayedSelectionDetail("relayed words"));

    // The same anti-nuisance delay governs a relayed selection.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
    await vi.waitFor(() => {
      const menu = document.querySelector<HTMLElement>('[data-menu-surface="true"]');
      if (!menu) throw new Error("menu has not opened for the relayed selection");
      return menu;
    });

    await page.elementLocator(await menuItem("selection-actions-quote")).click();
    expect(actions.quote).toHaveBeenCalledWith("relayed words");
  });

  it("stands a relayed selection's toolbar down when the frame clears it", async () => {
    mountSurface(stubActions());
    const selectable = await selectableParagraph();
    relaySelection(selectable, relayedSelectionDetail("relayed words"));
    await vi.waitFor(() => {
      if (!document.querySelector('[data-menu-surface="true"]'))
        throw new Error("menu has not opened");
    });

    relaySelection(selectable, { capture: null, anchor: null });
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
    });
  });

  it("offers nothing on a relayed selection when the toolbar is off or its anchor is gone", async () => {
    mountSurface(stubActions(), { selectionToolbarEnabled: false });
    const disabled = await selectableParagraph();
    relaySelection(disabled, relayedSelectionDetail("relayed words"));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);

    root!.unmount();
    root = createRoot(container!);
    const queryClient = new QueryClient();
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <SelectionChatActionsSurface actions={stubActions()} sourceLabel="notes.md">
            <p data-testid="selectable">hello selection</p>
          </SelectionChatActionsSurface>
        </I18nextProvider>
      </QueryClientProvider>,
    );
    // An anchor whose selection is gone (scrolled out, released) opens nothing.
    const gone = await selectableParagraph();
    relaySelection(
      gone,
      relayedSelectionDetail("vanished words", () => null),
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.querySelectorAll('[data-menu-surface="true"]').length).toBe(0);
  });

  it("fills its pane when given the flex style, so the chat stream keeps the full width", async () => {
    const PANE_HEIGHT_PX = 300;
    const PANE_WIDTH_PX = 240;
    container = document.createElement("div");
    // The mount sites put this surface directly inside a flex column pane; without the
    // style passthrough the inner View is a flex-grow:0 item and the pane collapses.
    container.style.cssText = `height: ${PANE_HEIGHT_PX}px; width: ${PANE_WIDTH_PX}px; display: flex; flex-direction: column;`;
    document.body.appendChild(container);
    root = createRoot(container);
    const queryClient = new QueryClient();
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <SelectionChatActionsSurface
            actions={stubActions()}
            sourceLabel="notes.md"
            style={FILL_STYLE}
          >
            <p data-testid="selectable">hello selection</p>
          </SelectionChatActionsSurface>
        </I18nextProvider>
      </QueryClientProvider>,
    );
    await selectableParagraph();
    const frame = container.firstElementChild!.firstElementChild as HTMLElement;
    expect(frame.tagName).toBe("DIV");
    const rect = frame.getBoundingClientRect();
    expect(Math.round(rect.height)).toBe(PANE_HEIGHT_PX);
    expect(Math.round(rect.width)).toBe(PANE_WIDTH_PX);
  });
});

import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectionChatActionsSurface } from "./surface.web";
import { useExplainStore } from "./explain-store";
import type { SelectionChatActions } from "./use-selection-chat-actions";

beforeEach(() => vi.stubGlobal("React", React));

/** What every mount site passes so the surface fills its flex-column pane. */
const FILL_STYLE = { flex: 1, minHeight: 0 } as const;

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

function mountSurface(actions: SelectionChatActions) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  root.render(
    <SelectionChatActionsSurface actions={actions} sourceLabel="notes.md">
      <p data-testid="selectable">hello selection</p>
      <p data-testid="outside-sibling">untouched</p>
    </SelectionChatActionsSurface>,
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

/** The menu's three action wrappers, explain first; labels are covered by the typed catalogs. */
async function menuItem(index: number): Promise<HTMLElement> {
  return await vi.waitFor(() => {
    const menus = document.querySelectorAll('div[role="menu"]');
    expect(menus.length).toBe(1);
    const items = [...menus[0].children];
    expect(items.length).toBe(3);
    const item = items[index] as HTMLElement;
    if (!item.textContent) throw new Error("Menu item has no label");
    return item;
  });
}

function stubActions() {
  return {
    explain: vi.fn(async (_selection: string, _source: string) => {}),
    quote: vi.fn((_selection: string) => {}),
  } satisfies SelectionChatActions;
}

describe("SelectionChatActionsSurface", () => {
  it("offers the actions on a mouse selection and quotes the selected text", async () => {
    const actions = stubActions();
    mountSurface(actions);
    const selectable = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-testid='selectable']");
      if (!element) throw new Error("not mounted");
      return element;
    });

    selectContents(selectable);
    mouseUp(selectable);

    const quote = await menuItem(1);
    await page.elementLocator(quote).click();
    expect(actions.quote).toHaveBeenCalledWith("hello selection");
  });

  it("sends the source label with the explain action", async () => {
    const actions = stubActions();
    mountSurface(actions);
    const selectable = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-testid='selectable']");
      if (!element) throw new Error("not mounted");
      return element;
    });

    selectContents(selectable);
    mouseUp(selectable);

    const explain = await menuItem(0);
    await page.elementLocator(explain).click();
    expect(actions.explain).toHaveBeenCalledWith("hello selection", "notes.md");
  });

  it("opens the explanation history from the menu's third button", async () => {
    const actions = stubActions();
    mountSurface(actions);
    const selectable = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-testid='selectable']");
      if (!element) throw new Error("not mounted");
      return element;
    });

    selectContents(selectable);
    mouseUp(selectable);

    const history = await menuItem(2);
    await page.elementLocator(history).click();
    expect(useExplainStore.getState().standaloneHistoryOpen).toBe(true);
    // The menu stood down; the actions were not spent on it.
    await vi.waitFor(() => {
      expect(document.querySelectorAll('div[role="menu"]').length).toBe(0);
    });
    expect(actions.explain).not.toHaveBeenCalled();
    expect(actions.quote).not.toHaveBeenCalled();
  });

  it("dismisses on Escape and offers nothing without actions", async () => {
    const actions = stubActions();
    mountSurface(actions);
    const selectable = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-testid='selectable']");
      if (!element) throw new Error("not mounted");
      return element;
    });

    selectContents(selectable);
    mouseUp(selectable);
    await menuItem(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => {
      expect(document.querySelectorAll('div[role="menu"]').length).toBe(0);
    });

    root!.unmount();
    root = createRoot(container!);
    root.render(
      <SelectionChatActionsSurface actions={null} sourceLabel="notes.md">
        <p data-testid="selectable">hello selection</p>
      </SelectionChatActionsSurface>,
    );
    const again = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-testid='selectable']");
      if (!element) throw new Error("not mounted");
      return element;
    });
    selectContents(again);
    mouseUp(again);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelectorAll('div[role="menu"]').length).toBe(0);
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
    root.render(
      <SelectionChatActionsSurface
        actions={stubActions()}
        sourceLabel="notes.md"
        style={FILL_STYLE}
      >
        <p data-testid="selectable">hello selection</p>
      </SelectionChatActionsSurface>,
    );
    await vi.waitFor(() => {
      const selectable = document.querySelector<HTMLElement>("[data-testid='selectable']");
      if (!selectable) throw new Error("not mounted");
    });
    const frame = container.firstElementChild!.firstElementChild as HTMLElement;
    expect(frame.tagName).toBe("DIV");
    const rect = frame.getBoundingClientRect();
    expect(Math.round(rect.height)).toBe(PANE_HEIGHT_PX);
    expect(Math.round(rect.width)).toBe(PANE_WIDTH_PX);
  });
});

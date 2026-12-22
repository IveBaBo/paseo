import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { ExplainDialog } from "./explain-dialog.web";
import { useExplainStore, type ActiveExplain, type ExplainHistoryEntry } from "./explain-store";

beforeEach(() => vi.stubGlobal("React", React));

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let outside: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  container?.remove();
  outside?.remove();
  root = null;
  container = null;
  outside = null;
});

function mountDialog() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  root.render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <ExplainDialog />
      </I18nextProvider>
    </QueryClientProvider>,
  );
}

function setActive(overrides: Partial<ActiveExplain> = {}): ActiveExplain {
  const active: ActiveExplain = {
    id: "explain-test",
    serverId: "server-1",
    sourceAgentId: "chat-agent",
    source: "notes.md",
    selection: "the fibonacci spiral",
    language: "zh-en",
    status: "streaming",
    agentId: "explain-agent",
    messages: [{ messageId: "m-1", text: "A growth pattern seen in shells." }],
    error: null,
    ...overrides,
  };
  useExplainStore.setState({ active });
  return active;
}

function setEntries(entries: ExplainHistoryEntry[]) {
  useExplainStore.setState({ entries });
}

async function dialog(): Promise<HTMLElement> {
  return await vi.waitFor(() => {
    const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
    expect(dialogs.length).toBe(1);
    return dialogs[0];
  });
}

async function headerButton(label: string): Promise<HTMLElement> {
  return await vi.waitFor(() => {
    const button = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    if (!button) throw new Error(`no header button ${label}`);
    return button;
  });
}

function pressEscape() {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
}

async function clickOutside() {
  outside = document.createElement("div");
  document.body.appendChild(outside);
  outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
}

/** The panel button whose text contains `text`, or null while it has not rendered. */
function findButtonText(panel: HTMLElement, text: string): HTMLElement | null {
  for (const button of panel.querySelectorAll("button")) {
    if (button.textContent?.includes(text)) return button as HTMLElement;
  }
  return null;
}

async function waitForButtonText(panel: HTMLElement, text: string): Promise<HTMLElement> {
  return await vi.waitFor(() => {
    const button = findButtonText(panel, text);
    if (!button) throw new Error(`no button with text ${text}`);
    return button;
  });
}

describe("ExplainDialog", () => {
  beforeEach(() => {
    useExplainStore.setState({ entries: [], active: null });
  });

  it("renders nothing until an explanation is active", async () => {
    mountDialog();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
  });

  it("starts docked to the right and moves with a title-bar pointer drag", async () => {
    mountDialog();
    setActive();
    const panel = await dialog();

    // Docked right: the panel's right edge sits at the viewport's right inset.
    const initial = panel.getBoundingClientRect();
    expect(window.innerWidth - initial.right).toBeLessThanOrEqual(20);
    expect(window.innerWidth - initial.right).toBeGreaterThanOrEqual(12);

    const header = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-explain-dialog-header="true"]');
      if (!element) throw new Error("no header");
      return element;
    });
    const startX = initial.left + initial.width / 2;
    const startY = initial.top + 10;
    header.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 7,
        clientX: startX,
        clientY: startY,
        bubbles: true,
        button: 0,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 7,
        clientX: startX - 200,
        clientY: startY + 60,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 7, clientX: startX - 200, clientY: startY + 60 }),
    );
    await vi.waitFor(() => {
      const moved = panel.getBoundingClientRect();
      expect(Math.round(initial.left - moved.left)).toBeGreaterThanOrEqual(199);
      expect(Math.round(moved.top - initial.top)).toBeGreaterThanOrEqual(59);
    });
  });

  it("keeps a dragged panel reachable: the header never leaves the viewport", async () => {
    mountDialog();
    setActive();
    const panel = await dialog();
    const header = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-explain-dialog-header="true"]');
      if (!element) throw new Error("no header");
      return element;
    });

    // Hurl the panel up and to the right, far past the viewport edges.
    const rect = panel.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    header.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 9,
        clientX: startX,
        clientY: rect.top + 10,
        bubbles: true,
        button: 0,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 9, clientX: startX + 4000, clientY: -4000 }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 9, clientX: startX + 4000, clientY: -4000 }),
    );
    await vi.waitFor(() => {
      const clamped = panel.getBoundingClientRect();
      // Vertically the header row stays fully on screen; horizontally at least a visible slice.
      expect(clamped.top).toBeGreaterThanOrEqual(0);
      expect(clamped.bottom).toBeLessThanOrEqual(window.innerHeight);
      expect(clamped.right).toBeGreaterThan(window.innerWidth - 140);
      expect(clamped.right).toBeLessThanOrEqual(window.innerWidth);
    });
  });

  it("does not drag from the header buttons, and a pinned panel still drags", async () => {
    mountDialog();
    setActive();
    const panel = await dialog();

    // A pointer press on a header button is a click, not a drag.
    const closeButton = await headerButton("Close");
    const before = panel.getBoundingClientRect();
    closeButton.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 11,
        clientX: before.right - 10,
        clientY: before.top + 10,
        bubbles: true,
        button: 0,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 11,
        clientX: before.right - 210,
        clientY: before.top + 70,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 11,
        clientX: before.right - 210,
        clientY: before.top + 70,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(panel.getBoundingClientRect().left).toBe(before.left);

    // Pinned panels drag the same way; pinning only changes dismissal.
    await page.elementLocator(await headerButton("Keep the explanation open")).click();
    const pinned = panel.getBoundingClientRect();
    const header = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-explain-dialog-header="true"]');
      if (!element) throw new Error("no header");
      return element;
    });
    header.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 13,
        clientX: pinned.left + 40,
        clientY: pinned.top + 10,
        bubbles: true,
        button: 0,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 13,
        clientX: pinned.left - 160,
        clientY: pinned.top + 30,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 13,
        clientX: pinned.left - 160,
        clientY: pinned.top + 30,
      }),
    );
    await vi.waitFor(() => {
      expect(panel.getBoundingClientRect().left).toBeLessThan(pinned.left - 150);
    });
    // And the pinned panel is still up, unaffected by the drag.
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
  });

  it("streams the explanation, closes on Escape and on an outside click when unpinned", async () => {
    mountDialog();
    setActive();

    const panel = await dialog();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("A growth pattern seen in shells.");
    });
    expect(panel.textContent).toContain("the fibonacci spiral");

    pressEscape();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    });
    expect(useExplainStore.getState().active).toBeNull();

    setActive();
    await dialog();
    await clickOutside();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    });
  });

  it("stays open through Escape and outside clicks while pinned, and closes by button", async () => {
    mountDialog();
    setActive();
    await dialog();

    await page.elementLocator(await headerButton("Keep the explanation open")).click();
    pressEscape();
    await clickOutside();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Still there: pinning holds the dialog so the source text can be read beside it.
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);

    await page.elementLocator(await headerButton("Allow clicking away to close")).click();
    pressEscape();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    });
  });

  it("closes a pinned dialog with its close button", async () => {
    mountDialog();
    setActive();
    await dialog();
    await page.elementLocator(await headerButton("Keep the explanation open")).click();
    await page.elementLocator(await headerButton("Close")).click();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    });
  });

  it("lists history entries and reopens one with its explanation", async () => {
    mountDialog();
    setEntries([
      {
        id: "entry-1",
        createdAt: "2026-12-17T10:00:00Z",
        source: "notes.md",
        selection: "the fibonacci spiral",
        language: "zh-en",
        explanation: "A growth pattern seen in shells.",
      },
    ]);
    setActive({ status: "done" });
    const panel = await dialog();

    await page.elementLocator(await headerButton("Explanation history")).click();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("the fibonacci spiral");
    });

    const entryRow = await waitForButtonText(panel, "the fibonacci spiral");
    await page.elementLocator(entryRow).click();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("A growth pattern seen in shells.");
    });

    const back = await waitForButtonText(panel, "Back");
    await page.elementLocator(back).click();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("the fibonacci spiral");
    });
  });

  it("offers the three languages and re-asks the same selection when one is switched to", async () => {
    mountDialog();
    const before = setActive();

    const panel = await dialog();
    const languageSegment = (label: string): HTMLElement => {
      const segment = [...panel.querySelectorAll<HTMLElement>('[role="button"]')].find(
        (element) => element.textContent?.trim() === label,
      );
      if (!segment) throw new Error(`no language segment ${label}`);
      return segment;
    };
    // The default is the historical bilingual pairing, and all three languages are offered.
    await vi.waitFor(() => {
      expect(languageSegment("Chinese + English")).toBeTruthy();
      expect(languageSegment("Chinese")).toBeTruthy();
      expect(languageSegment("English")).toBeTruthy();
    });
    expect(languageSegment("Chinese + English").getAttribute("aria-selected")).toBe("true");

    // Switching language restarts the explanation of the same selection in the new language.
    await page.elementLocator(languageSegment("Chinese")).click();
    const active = await vi.waitFor(() => {
      const current = useExplainStore.getState().active;
      if (!current || current.language !== "zh") throw new Error("language not switched");
      return current;
    });
    expect(active.selection).toBe(before.selection);
    expect(active.source).toBe(before.source);
    expect(active.id).not.toBe(before.id);
  });
});

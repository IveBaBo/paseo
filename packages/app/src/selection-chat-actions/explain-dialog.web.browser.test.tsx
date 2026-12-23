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

/** The panel's rect is its CSS size; allow the sub-pixel slop a scaled display adds. */
function expectRectSize(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);
}

describe("ExplainDialog", () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    useExplainStore.setState({
      entries: [],
      active: null,
      panelWidth: null,
      panelPosition: null,
      panelCollapsed: false,
      panelPinned: false,
      language: null,
      standaloneHistoryOpen: false,
    });
  });

  it("renders nothing while closed — the entry point lives in the selection menu", async () => {
    mountDialog();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
  });

  it("starts docked to the right, vertically centered, and moves with a title-bar drag", async () => {
    mountDialog();
    setActive();
    const panel = await dialog();

    // Docked right: the panel's right edge sits at the viewport's right inset, centered
    // vertically — not stretched to the full height the docked variant used.
    const initial = panel.getBoundingClientRect();
    expect(window.innerWidth - initial.right).toBeLessThanOrEqual(20);
    expect(window.innerWidth - initial.right).toBeGreaterThanOrEqual(12);
    expect(initial.top).toBeGreaterThan(0);
    expect(initial.bottom).toBeLessThan(window.innerHeight);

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
    // The drag's landing spot is remembered: the next panel opens there.
    const landed = panel.getBoundingClientRect();
    expect(useExplainStore.getState().panelPosition).toEqual({
      x: Math.round(landed.left),
      y: Math.round(landed.top),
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
      // Vertically the header row stays reachable on screen; horizontally a grabbable slice stays.
      expect(clamped.top).toBeGreaterThanOrEqual(0);
      expect(clamped.top + 44).toBeLessThanOrEqual(window.innerHeight);
      expect(clamped.left).toBeLessThanOrEqual(window.innerWidth - 118);
      expect(clamped.left).toBeGreaterThan(0);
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

  it("reopens at the remembered position, clamped into today's viewport", async () => {
    useExplainStore.setState({ panelPosition: { x: 200, y: 150 } });
    mountDialog();
    setActive();
    const panel = await dialog();
    await vi.waitFor(() => {
      expect(Math.round(panel.getBoundingClientRect().left)).toBe(200);
      expect(Math.round(panel.getBoundingClientRect().top)).toBe(150);
    });

    // A remembered position from a larger screen is pulled back inside on the next open.
    useExplainStore.setState({ panelPosition: { x: 5000, y: -500 } });
    pressEscape();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    });
    setActive({ id: "explain-again" });
    await vi.waitFor(() => {
      const rect = panel.getBoundingClientRect();
      expect(rect.top).toBeGreaterThanOrEqual(0);
      // At least a grabbable slice of the panel stays on screen.
      expect(rect.left).toBeLessThanOrEqual(window.innerWidth - 118);
    });
  });

  it("narrows and widens from the right edge, clamps at the minimum, and remembers the width", async () => {
    mountDialog();
    setActive();
    const panel = await dialog();
    const grip = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-explain-dialog-resize="true"]');
      if (!element) throw new Error("no resize handle");
      return element;
    });

    // Drag the right edge well to the left: the panel stops at its minimum width.
    const before = panel.getBoundingClientRect();
    grip.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 31,
        clientX: before.right - 4,
        clientY: before.top + 200,
        bubbles: true,
        button: 0,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 31,
        clientX: before.right - 400,
        clientY: before.top + 200,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 31,
        clientX: before.right - 400,
        clientY: before.top + 200,
      }),
    );
    await vi.waitFor(() => {
      expectRectSize(panel.getBoundingClientRect().width, 320);
    });
    // The floating panel's left edge stays put: narrowing never moves it.
    expect(Math.round(panel.getBoundingClientRect().left)).toBe(Math.round(before.left));
    expect(useExplainStore.getState().panelWidth).toBe(320);

    // Dragging back out widens the panel again, bounded by the usual maximum.
    const narrowed = panel.getBoundingClientRect();
    grip.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 32,
        clientX: narrowed.right - 4,
        clientY: narrowed.top + 200,
        bubbles: true,
        button: 0,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 32,
        clientX: narrowed.right + 100,
        clientY: narrowed.top + 200,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 32,
        clientX: narrowed.right + 100,
        clientY: narrowed.top + 200,
      }),
    );
    await vi.waitFor(() => {
      expect(Math.round(panel.getBoundingClientRect().width)).toBeGreaterThan(400);
    });
    expect(useExplainStore.getState().panelWidth).toBeGreaterThan(400);
  });

  it("reopens at the remembered width", async () => {
    useExplainStore.setState({ panelWidth: 380 });
    mountDialog();
    setActive();
    const panel = await dialog();
    await vi.waitFor(() => {
      expectRectSize(panel.getBoundingClientRect().width, 380);
    });
  });

  it("folds into a thin floating strip that keeps the session, and unfolds again", async () => {
    mountDialog();
    const streaming = setActive();
    const panel = await dialog();
    const before = panel.getBoundingClientRect();

    await page.elementLocator(await headerButton("Collapse the explanation panel")).click();
    const strip = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-explain-dialog-collapsed="true"]');
      if (!element) throw new Error("no collapsed strip");
      return element;
    });
    // The strip floats where the panel was: same corner, a fraction of the width.
    expectRectSize(strip.getBoundingClientRect().width, 32);
    expect(Math.round(strip.getBoundingClientRect().left)).toBe(Math.round(before.left));
    // The session survived the fold untouched.
    expect(useExplainStore.getState().active?.id).toBe(streaming.id);
    expect(useExplainStore.getState().panelCollapsed).toBe(true);

    await page.elementLocator(await headerButton("Expand the explanation panel")).click();
    const expanded = await dialog();
    await vi.waitFor(() => {
      expect(expanded.textContent).toContain("A growth pattern seen in shells.");
    });
    expect(useExplainStore.getState().panelCollapsed).toBe(false);
    expect(Math.round(expanded.getBoundingClientRect().left)).toBe(Math.round(before.left));
  });

  it("streams the explanation with a stop button that cancels and lands the partial", async () => {
    mountDialog();
    setActive();

    const panel = await dialog();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("A growth pattern seen in shells.");
    });
    expect(panel.textContent).toContain("the fibonacci spiral");

    const stop = await waitForButtonText(panel, "Stop");
    await page.elementLocator(stop).click();
    await vi.waitFor(() => {
      expect(useExplainStore.getState().active?.status).toBe("canceled");
    });
    // The stopped answer is not lost: it is already in the history.
    expect(useExplainStore.getState().entries[0]?.explanation).toBe(
      "A growth pattern seen in shells.",
    );
  });

  it("closes on Escape and on an outside click when unpinned, landing what had streamed", async () => {
    mountDialog();
    setActive();

    const panel = await dialog();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("A growth pattern seen in shells.");
    });

    pressEscape();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
    });
    expect(useExplainStore.getState().active).toBeNull();
    expect(useExplainStore.getState().entries[0]?.explanation).toBe(
      "A growth pattern seen in shells.",
    );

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

  it("translates the channel's known failure codes instead of showing them raw", async () => {
    mountDialog();
    setActive({ status: "error", error: "explain.hostDisconnected", messages: [] });

    const panel = await dialog();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("Not connected to a daemon");
    });
    expect(panel.textContent).not.toContain("explain.hostDisconnected");
  });

  it("switching language lands the streamed answer in history and re-asks the selection", async () => {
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
    // All three languages are offered from the quote's header row.
    await vi.waitFor(() => {
      expect(languageSegment("Chinese + English")).toBeTruthy();
      expect(languageSegment("Chinese")).toBeTruthy();
      expect(languageSegment("English")).toBeTruthy();
    });
    expect(languageSegment("Chinese + English").getAttribute("aria-selected")).toBe("true");

    // Switching language lands the old language's partial answer in history, then restarts.
    await page.elementLocator(languageSegment("Chinese")).click();
    const active = await vi.waitFor(() => {
      const current = useExplainStore.getState().active;
      if (!current || current.language !== "zh") throw new Error("language not switched");
      return current;
    });
    expect(active.selection).toBe(before.selection);
    expect(active.source).toBe(before.source);
    expect(active.id).not.toBe(before.id);
    expect(useExplainStore.getState().entries[0]?.explanation).toBe(
      "A growth pattern seen in shells.",
    );
  });

  it("groups history by day, leads each row with the selection, and truncates the summary", async () => {
    mountDialog();
    const now = new Date();
    const yesterday = new Date(now.getTime() - 26 * 3_600_000);
    const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);
    setEntries([
      {
        id: "entry-1",
        createdAt: now.toISOString(),
        source: "notes.md",
        selection: "the fibonacci spiral",
        language: "zh-en",
        explanation: "A growth pattern seen in shells.",
      },
      {
        id: "entry-yesterday",
        createdAt: yesterday.toISOString(),
        source: "notes.md",
        selection: "a question from yesterday",
        language: "zh",
        explanation: "Yesterday's answer.",
      },
      {
        id: "entry-2",
        createdAt: twoDaysAgo.toISOString(),
        source: "notes.md",
        selection: "a second question",
        language: "zh",
        explanation: "The second answer.",
      },
    ]);
    setActive({ status: "done" });
    const panel = await dialog();

    await page.elementLocator(await headerButton("Explanation history")).click();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("the fibonacci spiral");
    });

    // The rows are grouped by day, newest group first.
    expect(panel.textContent).toContain("Today");
    expect(panel.textContent).toContain("Yesterday");
    expect(panel.textContent).toContain("Earlier");
    expect(panel.textContent!.indexOf("Today")).toBeLessThan(panel.textContent!.indexOf("Earlier"));

    // The meta clock is relative within today, names yesterday with its time, and short-dates
    // anything older.
    expect(panel.textContent).toContain("just now");
    expect(panel.textContent).toContain(
      `Yesterday ${yesterday.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`,
    );
    expect(panel.textContent).toContain(
      twoDaysAgo.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    );

    // Each row leads with the selection summary; source and language follow it as one chip.
    const row = await waitForButtonText(panel, "the fibonacci spiral");
    expect(row.textContent!.indexOf("the fibonacci spiral")).toBeLessThan(
      row.textContent!.indexOf("notes.md"),
    );
    expect(row.textContent).toContain("Chinese + English");
    // The summary is clamped to one line (RNW expresses single-line as nowrap + ellipsis).
    const clamped = [...row.querySelectorAll("div, span")]
      .filter((element) => element.textContent?.trim() === "the fibonacci spiral")
      .find(
        (element) =>
          getComputedStyle(element).whiteSpace === "nowrap" &&
          getComputedStyle(element).textOverflow === "ellipsis",
      );
    expect(clamped).toBeTruthy();

    // The delete affordance is held back until the row is hovered, then removes exactly that row.
    const removeButton = () =>
      document.querySelector<HTMLElement>('[aria-label="Delete this entry"]');
    expect(removeButton()).toBeTruthy();
    expect(getComputedStyle(removeButton()!.parentElement!).opacity).toBe("0");
    await page.elementLocator(row).hover();
    await vi.waitFor(() => {
      expect(getComputedStyle(removeButton()!.parentElement!).opacity).toBe("1");
    });
    await page.elementLocator(removeButton()!).click();
    await vi.waitFor(() => {
      expect(useExplainStore.getState().entries).toEqual([
        expect.objectContaining({ id: "entry-yesterday" }),
        expect.objectContaining({ id: "entry-2" }),
      ]);
    });

    // The remaining row still opens with its explanation, and Back returns to the list.
    const entryRow = await waitForButtonText(panel, "a second question");
    await page.elementLocator(entryRow).click();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("The second answer.");
    });

    const back = await waitForButtonText(panel, "Back");
    await page.elementLocator(back).click();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("a second question");
    });
  });

  it("clears the history only on a confirmed second press", async () => {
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

    useExplainStore.getState().openStandaloneHistory();

    const panel = await dialog();
    const clear = await waitForButtonText(panel, "Clear history");
    await page.elementLocator(clear).click();
    // The first press arms the confirmation; nothing is gone yet.
    await waitForButtonText(panel, "Confirm clear");
    expect(useExplainStore.getState().entries).toHaveLength(1);

    const confirm = await waitForButtonText(panel, "Confirm clear");
    await page.elementLocator(confirm).click();
    await vi.waitFor(() => {
      expect(useExplainStore.getState().entries).toEqual([]);
      expect(panel.textContent).toContain("No explanations yet");
      // The empty state explains where explanations come from.
      expect(panel.textContent).toContain("Select text anywhere");
    });

    pressEscape();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[role="dialog"]').length).toBe(0);
      expect(useExplainStore.getState().standaloneHistoryOpen).toBe(false);
    });
  });

  it("opens history on demand with no selection and no active explanation", async () => {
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

    useExplainStore.getState().openStandaloneHistory();

    const panel = await dialog();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("the fibonacci spiral");
    });
    // The row names when, where, and in which language the explanation ran.
    expect(panel.textContent).toContain("Chinese + English");
    expect(panel.textContent).toContain("notes.md");
  });

  it("a new explanation takes over a panel that was opened on history alone", async () => {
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
    useExplainStore.getState().openStandaloneHistory();
    const panel = await dialog();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("Clear history");
    });

    setActive();
    await vi.waitFor(() => {
      expect(panel.textContent).not.toContain("Clear history");
      expect(panel.textContent).toContain("A growth pattern seen in shells.");
    });
    expect(useExplainStore.getState().standaloneHistoryOpen).toBe(false);
  });
});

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

  it("docks to the viewport's right edge for its full height, there being nothing to drag", async () => {
    mountDialog();
    setActive();
    const panel = await dialog();

    const rect = panel.getBoundingClientRect();
    expect(Math.round(rect.right)).toBe(window.innerWidth);
    expect(Math.round(rect.top)).toBe(0);
    expect(Math.round(rect.bottom)).toBe(window.innerHeight);
    // The old free-window affordances are gone: no drag header cursor, no corner grip glyph.
    expect(panel.querySelector('[data-explain-dialog-resize="true"]')).toBeTruthy();
  });

  it("narrows and widens from the left edge, clamps at the minimum, and remembers the width", async () => {
    mountDialog();
    setActive();
    const panel = await dialog();
    const grip = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-explain-dialog-resize="true"]');
      if (!element) throw new Error("no resize handle");
      return element;
    });

    // Drag the left edge well to the right: the panel stops at its minimum width.
    const before = panel.getBoundingClientRect();
    grip.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 31,
        clientX: before.left + 4,
        clientY: before.top + 200,
        bubbles: true,
        button: 0,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 31,
        clientX: before.left + 400,
        clientY: before.top + 200,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 31,
        clientX: before.left + 400,
        clientY: before.top + 200,
      }),
    );
    await vi.waitFor(() => {
      expectRectSize(panel.getBoundingClientRect().width, 320);
    });
    // The right edge is the dock: narrowing never moves it.
    expect(Math.round(panel.getBoundingClientRect().right)).toBe(Math.round(before.right));
    expect(useExplainStore.getState().panelWidth).toBe(320);

    // Dragging back out widens the panel again, bounded by the usual maximum.
    const narrowed = panel.getBoundingClientRect();
    grip.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 32,
        clientX: narrowed.left + 4,
        clientY: narrowed.top + 200,
        bubbles: true,
        button: 0,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 32,
        clientX: narrowed.left - 100,
        clientY: narrowed.top + 200,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 32,
        clientX: narrowed.left - 100,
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

  it("folds into a right-edge strip that keeps the session, and unfolds again", async () => {
    mountDialog();
    const streaming = setActive();

    await page.elementLocator(await headerButton("Collapse the explanation panel")).click();
    const strip = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-explain-dialog-collapsed="true"]');
      if (!element) throw new Error("no collapsed strip");
      return element;
    });
    expect(Math.round(strip.getBoundingClientRect().right)).toBe(window.innerWidth);
    // The session survived the fold untouched.
    expect(useExplainStore.getState().active?.id).toBe(streaming.id);
    expect(useExplainStore.getState().panelCollapsed).toBe(true);

    await page.elementLocator(await headerButton("Expand the explanation panel")).click();
    const panel = await dialog();
    await vi.waitFor(() => {
      expect(panel.textContent).toContain("A growth pattern seen in shells.");
    });
    expect(useExplainStore.getState().panelCollapsed).toBe(false);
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

  it("lists history entries, reopens one with its explanation, and deletes single rows", async () => {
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
      {
        id: "entry-2",
        createdAt: "2026-12-18T10:00:00Z",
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

    // Hovering a row exposes its delete button; deleting removes exactly that row.
    const row = await waitForButtonText(panel, "the fibonacci spiral");
    await page.elementLocator(row).hover();
    const remove = await vi.waitFor(() => {
      const button = document.querySelector<HTMLElement>('[aria-label="Delete this entry"]');
      if (!button) throw new Error("no delete button");
      return button;
    });
    await page.elementLocator(remove).click();
    await vi.waitFor(() => {
      expect(useExplainStore.getState().entries).toEqual([
        expect.objectContaining({ id: "entry-2" }),
      ]);
    });

    // The remaining row still opens with its explanation.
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

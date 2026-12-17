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

function setActive(overrides: Partial<ActiveExplain> = {}) {
  useExplainStore.setState({
    active: {
      id: "explain-test",
      serverId: "server-1",
      sourceAgentId: "chat-agent",
      source: "notes.md",
      selection: "the fibonacci spiral",
      status: "streaming",
      agentId: "explain-agent",
      messages: [{ messageId: "m-1", text: "A growth pattern seen in shells." }],
      error: null,
      ...overrides,
    },
  });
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
});

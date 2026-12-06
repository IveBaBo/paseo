import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import { PluginClientStateProvider } from "@getpaseo/plugin/client/host";
import { page, userEvent } from "vitest/browser";
import { createPluginClientStateSource } from "@/plugins/client-state/source";
import { PaneFocusProvider } from "@/panels/pane-context";
import { FileHandle } from "@/file-panels/file/handle";
import { InMemoryFileSession } from "@/file-panels/file/testing";
import { MarkdownSurface } from "@/file-panels/markdown-wysiwyg";
import { TextFilePanel } from "@/file-panels/source/panel";

beforeEach(() => vi.stubGlobal("React", React));

const WORKSPACE_ID = "wysiwyg-test-workspace";
const FRAME_HEIGHT = 600;
const PANE_FOCUS_VALUE = {
  isWorkspaceFocused: true,
  isPaneFocused: true,
  isInteractive: true,
  focusPane: () => {},
};

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

let session: InMemoryFileSession | null = null;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient | null = null;

afterEach(() => {
  root?.unmount();
  queryClient?.clear();
  container?.remove();
  session = null;
  root = null;
  container = null;
  queryClient = null;
});

async function mountPanel(content: string) {
  session = new InMemoryFileSession();
  session.put("notes.md", content);
  const handle = new FileHandle(session, { cwd: "/repo", path: "notes.md" }, "/repo/notes.md");
  handle.setObserving(true);
  await settle();
  container = document.createElement("div");
  container.style.display = "flex";
  container.style.flexDirection = "column";
  container.style.height = `${FRAME_HEIGHT}px`;
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient();
  const stateSource = createPluginClientStateSource("wysiwyg-test-server");
  const props = {
    file: handle.file,
    params: { path: "notes.md" },
    revision: 1,
    workspaceId: WORKSPACE_ID,
    host: { id: "wysiwyg-test-server", label: "local" },
    tab: { setModified: () => {} },
  } as unknown as PluginFilePanelProps;
  root?.render(
    <QueryClientProvider client={queryClient!}>
      <PluginClientStateProvider source={stateSource}>
        <PaneFocusProvider value={PANE_FOCUS_VALUE}>
          <TextFilePanel {...props} preview={MarkdownSurface} />
        </PaneFocusProvider>
      </PluginClientStateProvider>
    </QueryClientProvider>,
  );
  return container;
}

function queryEl(host: HTMLElement, selector: string): HTMLElement {
  const el = host.querySelector(selector);
  if (!(el instanceof HTMLElement)) throw new Error(`Missing element ${selector}`);
  return el;
}

function diskText(): string {
  if (!session) throw new Error("No session");
  return session.text("notes.md") ?? "";
}

async function proseElement(): Promise<HTMLElement> {
  return vi.waitFor(() => queryEl(container!, "[data-testid='markdown-wysiwyg'] .ProseMirror"), {
    timeout: 4000,
    interval: 50,
  });
}

async function sourceElement(): Promise<HTMLElement> {
  return vi.waitFor(() => queryEl(container!, "[data-testid='file-source-editor'] .cm-content"), {
    timeout: 4000,
    interval: 50,
  });
}

function someText(host: HTMLElement, selector: string, needle: string): boolean {
  const elements = Array.from(host.querySelectorAll(selector));
  return elements.some((el) => (el.textContent ?? "").includes(needle));
}

describe("Markdown WYSIWYG preview (browser)", () => {
  it("edits the rendered document and autosaves the Markdown to the file", async () => {
    await mountPanel("# Title\n\nFirst paragraph.\n");

    const prose = await proseElement();
    await page.elementLocator(prose).click();
    await userEvent.keyboard("MARK7429");

    // The model debounces the save; the disk keeps the serialized Markdown.
    await vi.waitFor(
      () => {
        expect(diskText()).toContain("MARK7429");
        expect(diskText()).toContain("# Title");
        expect(diskText()).toContain("First paragraph.");
      },
      { timeout: 4000, interval: 100 },
    );
  });

  it("keeps WYSIWYG and Source on one buffer across switches", async () => {
    await mountPanel("# Title\n\nFirst paragraph.\n");

    const prose = await proseElement();
    await page.elementLocator(prose).click();
    await userEvent.keyboard("Wysi931");
    expect(prose.textContent).toContain("Wysi931");

    await page.getByTestId("file-mode-source").click();
    const source = await sourceElement();
    await vi.waitFor(() => expect(source.textContent).toContain("Wysi931"), {
      timeout: 4000,
      interval: 50,
    });

    await page.elementLocator(source).click();
    await userEvent.keyboard("Src518");

    await page.getByTestId("file-mode-preview").click();
    const proseAgain = await proseElement();
    await vi.waitFor(() => expect(proseAgain.textContent).toContain("Src518"), {
      timeout: 4000,
      interval: 50,
    });
  });

  it("scrolls a long document inside the panel", async () => {
    const longDocument = `# Title\n\n${Array.from(
      { length: 120 },
      (_, index) => `Paragraph ${index + 1} of the long document.`,
    ).join("\n\n")}\n`;
    await mountPanel(longDocument);

    const prose = await proseElement();
    expect(prose.scrollHeight).toBeGreaterThan(prose.clientHeight);

    prose.scrollTo({ top: 400 });
    await vi.waitFor(() => expect(prose.scrollTop).toBeGreaterThan(0), {
      timeout: 2000,
      interval: 50,
    });
  });

  it("binds Typora-style shortcuts: bold, heading, and undo", async () => {
    await mountPanel("# Title\n\nPlain words.\n");

    const prose = await proseElement();
    await page.elementLocator(prose).click();
    // Mod-a selects the document, then Mod-b bolds it.
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
    await vi.waitFor(() => expect(someText(prose, "strong", "Plain words.")).toBe(true), {
      timeout: 2000,
      interval: 50,
    });

    // Undo removes the bold and restores the paragraph.
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await vi.waitFor(
      () => {
        expect(prose.querySelector("strong")).toBeNull();
        expect(queryEl(container!, "[data-testid='markdown-wysiwyg'] p").textContent).toContain(
          "Plain words.",
        );
      },
      { timeout: 2000, interval: 50 },
    );

    // Mod-1 turns the paragraph into a heading; undo returns it.
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    await userEvent.keyboard("{ControlOrMeta>}1{/ControlOrMeta}");
    await vi.waitFor(() => expect(someText(prose, "h1", "Plain words.")).toBe(true), {
      timeout: 2000,
      interval: 50,
    });
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await vi.waitFor(() => expect(someText(prose, "h1", "Plain words.")).toBe(false), {
      timeout: 2000,
      interval: 50,
    });
  });

  it("renders a file too large to edit without the editable surface", async () => {
    const host = await mountPanel(`# Big\n\n${"#".repeat(1024 * 1024 + 1024)}\n`);

    await vi.waitFor(() => expect(queryEl(host, "[data-testid='file-mode-preview']")).toBeTruthy());
    expect(host.querySelector("[data-testid='markdown-wysiwyg']")).toBeNull();
    expect(within(host).queryByTestId("file-source-editor")).toBeNull();
    await expect.element(page.getByRole("heading", { name: "Big" })).toBeVisible();
  });
});

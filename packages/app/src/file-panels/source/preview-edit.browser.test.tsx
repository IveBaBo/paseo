import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import { i18n as testI18n } from "@/i18n/i18next";
import { PaneFocusProvider } from "@/panels/pane-context";
import { FileHandle } from "@/file-panels/file/handle";
import { InMemoryFileSession } from "@/file-panels/file/testing";
import { TextFilePanel } from "./panel";

// Load translations so the Edit entry exposes its real accessible name.
void testI18n;

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

const WORKSPACE_ID = "preview-edit-test-workspace";
const FRAME_HEIGHT = 600;
const FILL_STYLE = { flex: 1, minHeight: 0 } as const;

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function openFile(content: string) {
  const session = new InMemoryFileSession();
  session.put("notes.md", content);
  const handle = new FileHandle(session, { cwd: "/repo", path: "notes.md" }, "/repo/notes.md");
  handle.setObserving(true);
  await settle();
  return handle;
}

const PANE_FOCUS_VALUE = {
  isWorkspaceFocused: true,
  isPaneFocused: true,
  isInteractive: true,
  focusPane: () => {},
};

function ProbePreview() {
  return (
    <View style={FILL_STYLE} testID="probe-preview">
      <Text>Rendered document</Text>
    </View>
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient | null = null;

afterEach(() => {
  act(() => root?.unmount());
  queryClient?.clear();
  container?.remove();
  root = null;
  container = null;
  queryClient = null;
});

async function mountPanel(content: string) {
  const handle = await openFile(content);
  container = document.createElement("div");
  container.style.display = "flex";
  container.style.flexDirection = "column";
  container.style.height = `${FRAME_HEIGHT}px`;
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient();
  const props = {
    file: handle.file,
    params: { path: "notes.md" },
    revision: 1,
    workspaceId: WORKSPACE_ID,
    host: { id: "preview-edit-test-server", label: "local" },
    tab: { setModified: () => {} },
  } as unknown as PluginFilePanelProps;
  act(() =>
    root?.render(
      <QueryClientProvider client={queryClient!}>
        <PaneFocusProvider value={PANE_FOCUS_VALUE}>
          <TextFilePanel {...props} preview={ProbePreview} />
        </PaneFocusProvider>
      </QueryClientProvider>,
    ),
  );
  return container;
}

function queryEl(host: HTMLElement, testID: string): HTMLElement {
  const el = host.querySelector(`[data-testid="${testID}"]`);
  if (!(el instanceof HTMLElement)) throw new Error(`Missing element ${testID}`);
  return el;
}

describe("preview Edit entry (browser)", () => {
  it("switches an editable file from Preview to a focused source editor", async () => {
    const host = await mountPanel("# Title\n");

    await vi.waitFor(() => expect(queryEl(host, "probe-preview")).toBeTruthy());
    const edit = queryEl(host, "file-preview-edit");
    expect(edit.getAttribute("aria-label")).toBe("Edit");

    await act(async () => {
      edit.click();
    });

    // The retained Preview hides for the editor, whose cursor the entry was clicked for.
    expect(queryEl(host, "probe-preview").checkVisibility()).toBe(false);
    expect(within(host).queryByTestId("file-preview-edit")).toBeNull();
    const editor = queryEl(host, "file-source-editor");
    expect(editor.checkVisibility()).toBe(true);
    expect(editor.contains(document.activeElement)).toBe(true);
  });

  it("keeps the entry off files too large to edit, while Preview and Source remain", async () => {
    const host = await mountPanel(`${"#".repeat(1024 * 1024 + 1024)}\n`);

    await vi.waitFor(() => expect(queryEl(host, "probe-preview")).toBeTruthy());
    expect(within(host).queryByTestId("file-preview-edit")).toBeNull();
    expect(queryEl(host, "file-mode-preview")).toBeTruthy();
    expect(queryEl(host, "file-mode-source")).toBeTruthy();
  });
});

import { useCallback, useMemo } from "react";
import { agentComposer } from "@/composer/agent-composer";
import { resolveFocusedChatTarget } from "@/composer/focused-chat-target";
import { useDraftStore } from "@/stores/draft-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { revealWorkspaceTab } from "@/workspace-tabs/navigation";
import { buildExplainPrompt, quoteSelection } from "./model";
import { useExplainStore } from "./explain-store";

/** The two things a text selection can do with the chat, wherever the selection was made. */
export interface SelectionChatActions {
  /** Opens the explain dialog: the selection is explained in its own channel and history. */
  explain(selection: string, source: string): Promise<void>;
  /** Inserts the selection into the chat input as a blockquote and focuses it. */
  quote(selection: string): void;
}

interface ChatTarget {
  agentId: string | null;
  /** The chat's tab, when the target was resolved from a workspace layout. */
  tabId: string | null;
  draftKey: string | null;
  workspaceKey: string | null;
}

function appendDraftText(draftKey: string, inserted: string): void {
  const store = useDraftStore.getState();
  const current = store.getDraftInput(draftKey)?.text ?? "";
  store.replaceDraftText({ draftKey, text: current + inserted });
}

/**
 * The chat selection actions act on. With `agentId` they target that agent's chat; without it they
 * target the workspace's focused chat — the chat the pane is in, the chat a file was opened beside,
 * or the one chat the user can see — the same recipient the file explorer's "add to chat" uses.
 * Returns null when there is no such chat, so the caller does not offer the actions at all.
 */
export function useSelectionChatActions(input: {
  serverId: string;
  agentId?: string;
  workspaceId?: string;
}): SelectionChatActions | null {
  const { serverId, agentId, workspaceId } = input;

  const workspaceKey = workspaceId
    ? buildWorkspaceTabPersistenceKey({ serverId, workspaceId })
    : null;
  const layout = useWorkspaceLayoutStore((state) =>
    workspaceKey ? state.layoutByWorkspace[workspaceKey] : undefined,
  );

  const target: ChatTarget | null = useMemo(() => {
    if (agentId) return { agentId, tabId: null, draftKey: null, workspaceKey };
    if (!workspaceKey) return null;
    const focused = resolveFocusedChatTarget({ serverId, layout });
    if (!focused) return null;
    return { ...focused, workspaceKey };
  }, [agentId, layout, serverId, workspaceKey]);

  const quote = useCallback(
    (selection: string) => {
      if (!target) return;
      const quoted = quoteSelection(selection);
      if (target.agentId) {
        const composer = agentComposer(serverId, target.agentId);
        composer.insertText(quoted);
        // The text is in the draft either way; a focus that cannot land is not worth a toast.
        composer.focus().catch(() => {});
        return;
      }
      appendDraftText(target.draftKey!, quoted);
      revealWorkspaceTab(target.workspaceKey!, target.tabId);
    },
    [serverId, target],
  );

  const explain = useCallback(
    async (selection: string, source: string) => {
      if (!target) return;
      if (!target.agentId) {
        // An unsent draft has no agent whose provider the explain channel could mirror, so the
        // prompt is queued for the user to send, the way it was before the dialog existed.
        appendDraftText(target.draftKey!, buildExplainPrompt(selection, source));
        revealWorkspaceTab(target.workspaceKey!, target.tabId);
        return;
      }
      useExplainStore
        .getState()
        .start({ serverId, sourceAgentId: target.agentId, selection, source });
    },
    [serverId, target],
  );

  if (!target) return null;
  return { explain, quote };
}

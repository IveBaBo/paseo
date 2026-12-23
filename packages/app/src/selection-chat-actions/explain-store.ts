import AsyncStorage from "@react-native-async-storage/async-storage";
import type { AgentStreamEvent } from "@getpaseo/protocol/agent-types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { useSessionStore } from "@/stores/session-store";
import { buildExplainPrompt, DEFAULT_EXPLAIN_LANGUAGE, type ExplainLanguage } from "./model";

/**
 * The label every explain-channel background agent carries. The agents are deleted as soon as
 * their answer lands; the label exists so an orphan left by a crashed client can be recognized.
 */
export const EXPLAIN_AGENT_LABEL = "paseo.explain";

const EXPLAIN_HISTORY_LIMIT = 200;
const EXPLAIN_STORE_STORAGE_KEY = "explain-history";
const EXPLAIN_STORE_VERSION = 1;

const EXPLAIN_SYSTEM_PROMPT =
  "You are a reading assistant embedded in a text editor. Explain the quoted selection " +
  "directly in your reply, following the output format the message asks for. The selection is " +
  "all the context you need: do not use tools, do not read files, do not run commands.";

/** One completed explanation: when, from where, what was selected, and what it meant. */
export interface ExplainHistoryEntry {
  id: string;
  /** ISO timestamp of the explain request. */
  createdAt: string;
  /** Where the selection came from, as named in the request. */
  source: string;
  selection: string;
  /** The language this explanation was asked in; pre-language-selection entries were bilingual. */
  language: ExplainLanguage;
  explanation: string;
}

export type ActiveExplainStatus = "starting" | "streaming" | "done" | "error" | "canceled";

/** One assistant message of a running explanation, kept separate so partial updates replace. */
export interface ActiveExplainMessage {
  messageId: string | null;
  text: string;
}

export interface ActiveExplain {
  id: string;
  serverId: string;
  /** The chat agent whose provider config the explain agent mirrors. */
  sourceAgentId: string;
  source: string;
  selection: string;
  language: ExplainLanguage;
  status: ActiveExplainStatus;
  /** The background explain agent's id, once the daemon accepted the creation. */
  agentId: string | null;
  messages: ActiveExplainMessage[];
  error: string | null;
}

export function activeExplanation(active: ActiveExplain): string {
  return active.messages.map((message) => message.text).join("\n\n");
}

/**
 * Applies one stream event to a running explanation. Assistant messages arrive on the wire as
 * incremental deltas of one message — the chat stream appends them (`appendAssistantMessage`);
 * a delta with the same message id (or none) extends the last message, a new id starts one.
 */
export function applyExplainStreamEvent(
  active: ActiveExplain,
  event: AgentStreamEvent,
): ActiveExplain {
  if (active.status === "done" || active.status === "error" || active.status === "canceled") {
    return active;
  }
  if (event.type === "turn_started") {
    return active.status === "streaming" ? active : { ...active, status: "streaming" };
  }
  if (event.type === "timeline" && event.item.type === "assistant_message") {
    if (!event.item.text) return active;
    const incoming = { messageId: event.item.messageId ?? null, text: event.item.text };
    const last = active.messages[active.messages.length - 1];
    const extendsLast =
      last !== undefined && (incoming.messageId === null || last.messageId === incoming.messageId);
    const messages = extendsLast
      ? [
          ...active.messages.slice(0, -1),
          { messageId: last.messageId, text: `${last.text}${incoming.text}` },
        ]
      : [...active.messages, incoming];
    return {
      ...active,
      messages,
      status: active.status === "starting" ? "streaming" : active.status,
    };
  }
  return active;
}

const ExplainHistoryEntrySchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  source: z.string(),
  selection: z.string(),
  // Entries persisted before the language selector existed were all bilingual.
  language: z.enum(["zh", "en", "zh-en"]).default("zh-en"),
  explanation: z.string(),
});

const ExplainPanelSizeSchema = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
});

const ExplainPanelPositionSchema = z.object({
  x: z.number(),
  y: z.number(),
});

const ExplainHistoryPersistedStateSchema = z.strictObject({
  entries: z.array(ExplainHistoryEntrySchema),
  // Legacy free-floating-dialog size; parsed so pre-docking persisted state keeps loading, unused.
  panelSize: ExplainPanelSizeSchema.optional(),
  // Optional so the entries persisted before the language was remembered keep parsing.
  language: z.enum(["zh", "en", "zh-en"]).optional(),
  // Optional so pre-docking persisted state (widths, collapse, pin) keeps parsing.
  panelWidth: z.number().positive().optional(),
  panelCollapsed: z.boolean().optional(),
  panelPinned: z.boolean().optional(),
  // Optional so pre-floating persisted state (docked, no position) keeps parsing.
  panelPosition: ExplainPanelPositionSchema.optional(),
});

export interface ExplainStartInput {
  serverId: string;
  /** The chat the selection was made in (or was opened beside); its agent config is mirrored. */
  sourceAgentId: string;
  selection: string;
  source: string;
  /** The language to answer in; omitted means the default bilingual pairing. */
  language?: ExplainLanguage;
}

interface ExplainStoreState {
  /** Newest first. */
  entries: ExplainHistoryEntry[];
  active: ActiveExplain | null;
  /** The docked panel's width, remembered across dialog opens and app restarts. */
  panelWidth: number | null;
  setPanelWidth: (width: number) => void;
  /**
   * The floating panel's last title-bar position, remembered across dialog opens and app
   * restarts; null until the panel is first dragged, and then clamped into the viewport on use.
   */
  panelPosition: { x: number; y: number } | null;
  setPanelPosition: (position: { x: number; y: number }) => void;
  /** Whether the floating panel is folded into its thin strip. */
  panelCollapsed: boolean;
  setPanelCollapsed: (collapsed: boolean) => void;
  /** Whether the panel stays open through outside clicks and Escape. */
  panelPinned: boolean;
  setPanelPinned: (pinned: boolean) => void;
  /**
   * The language the user last chose for an explanation, remembered across dialog opens and app
   * restarts; null until a language is first chosen, and then always resolved together with
   * `DEFAULT_EXPLAIN_LANGUAGE` when a new explanation starts.
   */
  language: ExplainLanguage | null;
  /** Whether the panel is open on the history list alone, without a selection or active explain. */
  standaloneHistoryOpen: boolean;
  /** Opens the panel on the history list, from wherever the entry point lives. */
  openStandaloneHistory: () => void;
  start: (input: ExplainStartInput) => void;
  close: () => void;
  /** Stops a running explanation: the agent is discarded and any partial answer lands in history. */
  stop: () => void;
  removeEntry: (id: string) => void;
  clearHistory: () => void;
}

interface ExplainSession {
  agentId: string;
  serverId: string;
  /** Releases the timeline subscription. */
  release: () => void;
}

/** The explain channel's session bookkeeping; one explanation runs at a time. */
const sessions = new Map<string, ExplainSession>();

function disposeSession(activeId: string): void {
  const session = sessions.get(activeId);
  if (!session) return;
  sessions.delete(activeId);
  try {
    session.release();
  } catch {
    // A subscription that already failed has nothing left to release.
  }
  void discardExplainAgent(session.serverId, session.agentId);
}

/** The explain agent is ephemeral; deleting it also cancels a still-running turn. */
async function discardExplainAgent(serverId: string, agentId: string): Promise<void> {
  const client = getHostRuntimeStore().getSnapshot(serverId)?.client ?? null;
  if (!client) return;
  try {
    await client.deleteAgent(agentId);
  } catch {
    // An agent that is already gone has nothing to discard.
  }
}

/**
 * A running explanation's partial answer as a history entry, or null when nothing was said yet.
 * Landing partials is the lifecycle rule: switching language, stopping, or closing the panel
 * never silently discards an answer that had started arriving.
 */
function partialExplainEntry(active: ActiveExplain): ExplainHistoryEntry | null {
  if (active.status !== "starting" && active.status !== "streaming") return null;
  if (!activeExplanation(active).trim()) return null;
  return {
    id: active.id,
    createdAt: new Date().toISOString(),
    source: active.source,
    selection: active.selection,
    language: active.language,
    explanation: activeExplanation(active),
  };
}

/** Prepends `entry` unless null; one helper shared by every partial-landing path. */
function landEntry(entry: ExplainHistoryEntry | null): void {
  if (!entry) return;
  useExplainStore.setState((state) => ({
    entries: [entry, ...state.entries].slice(0, EXPLAIN_HISTORY_LIMIT),
  }));
}

function settleExplain(
  activeId: string,
  terminal: Extract<AgentStreamEvent, { type: "turn_completed" | "turn_failed" | "turn_canceled" }>,
): void {
  useExplainStore.setState((state) => {
    const active = state.active;
    if (active?.id !== activeId) return state;
    if (terminal.type === "turn_completed") {
      const entry: ExplainHistoryEntry = {
        id: active.id,
        createdAt: new Date().toISOString(),
        source: active.source,
        selection: active.selection,
        language: active.language,
        explanation: activeExplanation(active),
      };
      return {
        active: { ...active, status: "done" },
        entries: [entry, ...state.entries].slice(0, EXPLAIN_HISTORY_LIMIT),
      };
    }
    if (terminal.type === "turn_failed") {
      return { active: { ...active, status: "error", error: terminal.error } };
    }
    // A canceled turn keeps whatever had arrived, the way a user-pressed Stop does.
    const canceled = { ...active, status: "canceled" } as const;
    const partial = partialExplainEntry(active);
    return partial
      ? { active: canceled, entries: [partial, ...state.entries].slice(0, EXPLAIN_HISTORY_LIMIT) }
      : { active: canceled };
  });
  // The answer is settled; release the subscription and delete the daemon agent.
  disposeSession(activeId);
}

function failExplain(activeId: string, error: unknown): void {
  useExplainStore.setState((state) => {
    const active = state.active;
    if (active?.id !== activeId) return state;
    return {
      ...state,
      active: {
        ...active,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      },
    };
  });
  disposeSession(activeId);
}

async function runExplain(
  input: ExplainStartInput & { activeId: string; language: ExplainLanguage },
): Promise<void> {
  const { serverId, sourceAgentId, selection, source, language, activeId } = input;

  let client: DaemonClient | null = null;
  try {
    client = getHostRuntimeStore().getSnapshot(serverId)?.client ?? null;
    if (!client) throw new Error("explain.hostDisconnected");
    if (client.getLastServerInfoMessage()?.features?.backgroundAgents !== true) {
      throw new Error("explain.hostTooOld");
    }
    const agent = useSessionStore.getState().sessions[serverId]?.agents.get(sourceAgentId);
    if (!agent || !agent.cwd || !agent.workspaceId) throw new Error("explain.noChatConfig");

    const created = await client.createAgent({
      workspaceId: agent.workspaceId,
      background: true,
      labels: { [EXPLAIN_AGENT_LABEL]: "true" },
      config: {
        provider: agent.provider,
        cwd: agent.cwd,
        title: "Explain",
        systemPrompt: EXPLAIN_SYSTEM_PROMPT,
        ...(agent.model ? { model: agent.model } : {}),
        ...(agent.currentModeId ? { modeId: agent.currentModeId } : {}),
        ...(agent.thinkingOptionId != null ? { thinkingOptionId: agent.thinkingOptionId } : {}),
      },
    });
    useExplainStore.setState((state) =>
      state.active?.id === activeId ? { active: { ...state.active, agentId: created.id } } : state,
    );

    const subscription = client.subscribeAgentTimeline(created.id, (message) => {
      if (message.type === "agent.timeline.error") {
        failExplain(activeId, new Error(message.payload.error));
        return;
      }
      if (message.type !== "agent_stream") return;
      const event: AgentStreamEvent = message.payload.event;
      if (
        event.type === "turn_completed" ||
        event.type === "turn_failed" ||
        event.type === "turn_canceled"
      ) {
        settleExplain(activeId, event);
        return;
      }
      useExplainStore.setState((state) => {
        const active = state.active;
        if (active?.id !== activeId) return state;
        return { active: applyExplainStreamEvent(active, event) };
      });
    });
    sessions.set(activeId, {
      agentId: created.id,
      serverId,
      // Only ever called after the subscription exists: disposal happens from event handlers
      // or later, never during the constructor call below.
      release: () => subscription.release(),
    });
    await subscription.ready;
    await client.sendAgentMessage(created.id, buildExplainPrompt(selection, source, language), {
      messageId: crypto.randomUUID(),
    });
  } catch (error) {
    failExplain(activeId, error);
  }
}

export const useExplainStore = create<ExplainStoreState>()(
  persist(
    (set) => ({
      entries: [],
      active: null,
      panelWidth: null,
      setPanelWidth: (width) => set({ panelWidth: Math.round(width) }),
      panelPosition: null,
      setPanelPosition: (position) =>
        set({ panelPosition: { x: Math.round(position.x), y: Math.round(position.y) } }),
      panelCollapsed: false,
      setPanelCollapsed: (collapsed) => set({ panelCollapsed: collapsed }),
      panelPinned: false,
      setPanelPinned: (pinned) => set({ panelPinned: pinned }),
      language: null,
      standaloneHistoryOpen: false,
      openStandaloneHistory: () => set({ standaloneHistoryOpen: true }),
      start: (input) => {
        const current = useExplainStore.getState().active;
        if (current) {
          // Whatever the replaced explanation had said so far is not thrown away silently.
          landEntry(partialExplainEntry(current));
          disposeSession(current.id);
        }
        // The language an explanation runs in: the one this start names, else the last one the
        // user chose, else the default. Every start remembers its language for the next one.
        const language =
          input.language ?? useExplainStore.getState().language ?? DEFAULT_EXPLAIN_LANGUAGE;
        const active: ActiveExplain = {
          id: crypto.randomUUID(),
          serverId: input.serverId,
          sourceAgentId: input.sourceAgentId,
          source: input.source,
          selection: input.selection,
          language,
          status: "starting",
          agentId: null,
          messages: [],
          error: null,
        };
        set({ active, language, standaloneHistoryOpen: false });
        void runExplain({ ...input, language, activeId: active.id });
      },
      close: () => {
        const current = useExplainStore.getState().active;
        if (current) {
          landEntry(partialExplainEntry(current));
          disposeSession(current.id);
        }
        set({ active: null, standaloneHistoryOpen: false });
      },
      stop: () => {
        const current = useExplainStore.getState().active;
        if (!current || (current.status !== "starting" && current.status !== "streaming")) return;
        landEntry(partialExplainEntry(current));
        disposeSession(current.id);
        useExplainStore.setState((state) =>
          state.active?.id === current.id
            ? { active: { ...state.active, status: "canceled" } }
            : state,
        );
      },
      removeEntry: (id) =>
        set((state) => ({ entries: state.entries.filter((entry) => entry.id !== id) })),
      clearHistory: () => set({ entries: [] }),
    }),
    {
      name: EXPLAIN_STORE_STORAGE_KEY,
      version: EXPLAIN_STORE_VERSION,
      storage: createValidatedPersistStorage(AsyncStorage, ExplainHistoryPersistedStateSchema),
      partialize: (state) => ({
        entries: state.entries,
        // Undefined drops the key from the persisted JSON; null and absent read the same.
        language: state.language ?? undefined,
        panelWidth: state.panelWidth ?? undefined,
        panelPosition: state.panelPosition ?? undefined,
        panelCollapsed: state.panelCollapsed,
        panelPinned: state.panelPinned,
      }),
    },
  ),
);

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import {
  activeExplanation,
  applyExplainStreamEvent,
  EXPLAIN_AGENT_LABEL,
  useExplainStore,
  type ActiveExplain,
} from "./explain-store";

// The mocked host-runtime factory reads this before any test body runs.
const harness = vi.hoisted(() => ({
  currentClient: null as import("@getpaseo/client/internal/daemon-client").DaemonClient | null,
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getSnapshot: () => ({ client: harness.currentClient }),
  }),
}));

const SERVER_ID = "server-1";
const CHAT_AGENT_ID = "chat-agent";
const EXPLAIN_AGENT_ID = "explain-agent";
const TIMESTAMP = new Date("2026-12-17T00:00:00Z");

function baseActive(overrides: Partial<ActiveExplain> = {}): ActiveExplain {
  return {
    id: "explain-1",
    serverId: SERVER_ID,
    sourceAgentId: CHAT_AGENT_ID,
    source: "notes.md",
    selection: "the fibonacci spiral",
    language: "zh-en",
    status: "streaming",
    agentId: EXPLAIN_AGENT_ID,
    messages: [],
    error: null,
    ...overrides,
  };
}

describe("applyExplainStreamEvent", () => {
  it("concatenates same-message deltas the way the chat stream does", () => {
    const first = applyExplainStreamEvent(baseActive(), {
      type: "timeline",
      item: { type: "assistant_message", text: "It is a" },
      provider: "codex",
    });
    // The wire carries incremental deltas of one message, not whole-text replacements.
    const grown = applyExplainStreamEvent(first, {
      type: "timeline",
      item: { type: "assistant_message", text: " spiral" },
      provider: "codex",
    });
    expect(grown.messages).toEqual([{ messageId: null, text: "It is a spiral" }]);
  });

  it("appends a delta with a new message id as its own message, and skips empty ones", () => {
    const first = applyExplainStreamEvent(baseActive(), {
      type: "timeline",
      item: { type: "assistant_message", text: "part one", messageId: "m-1" },
      provider: "codex",
    });
    const empty = applyExplainStreamEvent(first, {
      type: "timeline",
      item: { type: "assistant_message", text: "", messageId: "m-1" },
      provider: "codex",
    });
    expect(empty.messages).toHaveLength(1);
    const second = applyExplainStreamEvent(empty, {
      type: "timeline",
      item: { type: "assistant_message", text: "part two", messageId: "m-2" },
      provider: "codex",
    });
    expect(second.messages).toHaveLength(2);
    expect(activeExplanation(second)).toBe("part one\n\npart two");
  });

  it("ignores stream events once the explanation has settled", () => {
    const done = applyExplainStreamEvent(baseActive({ status: "done" }), {
      type: "timeline",
      item: { type: "assistant_message", text: "late" },
      provider: "codex",
    });
    expect(done.messages).toEqual([]);
  });

  it("marks a starting explanation as streaming on its first turn", () => {
    const active = applyExplainStreamEvent(baseActive({ status: "starting" }), {
      type: "turn_started",
      provider: "codex",
    });
    expect(active.status).toBe("streaming");
  });
});

/**
 * The channel integration: the explanation runs on its own background agent and the chat's
 * transcript — the session store's session for the chat agent — is never touched.
 */
describe("explain channel", () => {
  let createAgent: ReturnType<typeof vi.fn>;
  let sendAgentMessage: ReturnType<typeof vi.fn>;
  let deleteAgent: ReturnType<typeof vi.fn>;
  let emit: (message: SessionOutboundMessage) => void;

  beforeEach(() => {
    useExplainStore.setState({
      entries: [],
      active: null,
      language: null,
      standaloneHistoryOpen: false,
    });
    const agent: Agent = {
      serverId: SERVER_ID,
      id: CHAT_AGENT_ID,
      provider: "codex",
      status: "idle",
      turn: { phase: "idle", cancellationRequestId: null },
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
      lastUserMessageAt: null,
      lastActivityAt: TIMESTAMP,
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: true,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
      },
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      title: "Chat",
      cwd: "/repo",
      model: null,
      thinkingOptionId: undefined,
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      archivedAt: null,
      parentAgentId: null,
      labels: {},
      workspaceId: "ws-1",
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [SERVER_ID]: { agents: new Map([[CHAT_AGENT_ID, agent]]) },
      } as unknown as typeof state.sessions,
    }));

    createAgent = vi.fn(async () => ({ id: EXPLAIN_AGENT_ID }));
    sendAgentMessage = vi.fn(async () => ({}));
    deleteAgent = vi.fn(async () => undefined);
    emit = () => {};
    harness.currentClient = {
      createAgent,
      sendAgentMessage,
      deleteAgent,
      getLastServerInfoMessage: () => ({ features: { backgroundAgents: true } }),
      subscribeAgentTimeline: (
        _agentId: string,
        handler: (message: SessionOutboundMessage) => void,
      ) => {
        emit = handler;
        const release = vi.fn(async () => undefined);
        const subscription = Object.assign(() => undefined, {
          ready: Promise.resolve(),
          release,
          subscriptionId: "sub-1",
        });
        return subscription;
      },
    } as unknown as DaemonClient;
  });

  function stream(message: SessionOutboundMessage) {
    emit(message);
  }

  function agentStream(event: unknown): SessionOutboundMessage {
    return {
      type: "agent_stream",
      payload: {
        agentId: EXPLAIN_AGENT_ID,
        event,
        seq: 1,
        epoch: "epoch",
        timestamp: TIMESTAMP.toISOString(),
      },
    } as unknown as SessionOutboundMessage;
  }

  it("explains over its own agent and leaves the chat transcript untouched", async () => {
    const sessionBefore = useSessionStore.getState().sessions[SERVER_ID];
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "the fibonacci spiral",
      source: "notes.md",
    });

    await vi.waitFor(() => {
      expect(createAgent).toHaveBeenCalledTimes(1);
    });
    const creation = createAgent.mock.calls[0][0] as Record<string, unknown>;
    expect(creation.background).toBe(true);
    expect(creation.workspaceId).toBe("ws-1");
    expect((creation.labels as Record<string, string>)[EXPLAIN_AGENT_LABEL]).toBe("true");
    expect(creation.initialPrompt).toBeUndefined();

    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });
    const [sentAgentId, sentText] = sendAgentMessage.mock.calls[0] as [string, string];
    expect(sentAgentId).toBe(EXPLAIN_AGENT_ID);
    expect(sentText).toContain("the fibonacci spiral");
    expect(sentText).toContain("notes.md");
    // The default language is Chinese.
    expect(sentText).toContain("Write the explanation in Chinese.");
    expect(sentText).not.toContain("English paragraph first");

    stream(agentStream({ type: "turn_started", provider: "codex" }));
    stream(
      agentStream({
        type: "timeline",
        item: { type: "assistant_message", text: "A growth pattern" },
        provider: "codex",
      }),
    );
    stream(
      agentStream({
        type: "timeline",
        item: { type: "assistant_message", text: " seen in shells" },
        provider: "codex",
      }),
    );
    stream(agentStream({ type: "turn_completed", provider: "codex" }));

    await vi.waitFor(() => {
      expect(useExplainStore.getState().active?.status).toBe("done");
    });
    expect(activeExplanation(useExplainStore.getState().active!)).toBe(
      "A growth pattern seen in shells",
    );

    // The explanation lands in the history store as a structured entry.
    const entries = useExplainStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].source).toBe("notes.md");
    expect(entries[0].selection).toBe("the fibonacci spiral");
    expect(entries[0].explanation).toBe("A growth pattern seen in shells");
    // Omitting the language uses the default: Chinese.
    expect(useExplainStore.getState().active?.language).toBe("zh");
    expect(entries[0].language).toBe("zh");

    // The explain agent is discarded once its answer landed.
    await vi.waitFor(() => {
      expect(deleteAgent).toHaveBeenCalledWith(EXPLAIN_AGENT_ID);
    });

    // Zero chat pollution: every message went to the explain agent, never the chat agent, and
    // the chat's session-store session — its transcript included — is the same object as before.
    for (const [agentId] of sendAgentMessage.mock.calls as [string][]) {
      expect(agentId).toBe(EXPLAIN_AGENT_ID);
    }
    const sessionAfter = useSessionStore.getState().sessions[SERVER_ID];
    expect(sessionAfter).toBe(sessionBefore);
    expect(sessionAfter.agents.has(CHAT_AGENT_ID)).toBe(true);
    expect(sessionAfter.agents.has(EXPLAIN_AGENT_ID)).toBe(false);
  });

  it("lands the partial answer in history when the dialog closes mid-stream", async () => {
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "closure semantics",
      source: "chat",
    });
    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });
    stream(agentStream({ type: "turn_started", provider: "codex" }));
    stream(
      agentStream({
        type: "timeline",
        item: { type: "assistant_message", text: "partial" },
        provider: "codex",
      }),
    );

    useExplainStore.getState().close();

    expect(useExplainStore.getState().active).toBeNull();
    await vi.waitFor(() => {
      expect(deleteAgent).toHaveBeenCalledWith(EXPLAIN_AGENT_ID);
    });
    // What had arrived is not thrown away: it is the newest history entry.
    const entries = useExplainStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].selection).toBe("closure semantics");
    expect(entries[0].explanation).toBe("partial");
  });

  it("records no history when the dialog closes before anything arrived", async () => {
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "silence",
      source: "chat",
    });
    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });

    useExplainStore.getState().close();

    expect(useExplainStore.getState().active).toBeNull();
    expect(useExplainStore.getState().entries).toHaveLength(0);
  });

  it("stops on demand: the agent is discarded, the partial lands, the status reads canceled", async () => {
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "stop semantics",
      source: "chat",
    });
    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });
    stream(agentStream({ type: "turn_started", provider: "codex" }));
    stream(
      agentStream({
        type: "timeline",
        item: { type: "assistant_message", text: "half an answer" },
        provider: "codex",
      }),
    );

    useExplainStore.getState().stop();

    const active = useExplainStore.getState().active;
    expect(active?.status).toBe("canceled");
    expect(activeExplanation(active!)).toBe("half an answer");
    expect(useExplainStore.getState().entries[0]?.explanation).toBe("half an answer");
    await vi.waitFor(() => {
      expect(deleteAgent).toHaveBeenCalledWith(EXPLAIN_AGENT_ID);
    });

    // Closing the stopped explanation does not land the partial a second time.
    useExplainStore.getState().close();
    expect(useExplainStore.getState().entries).toHaveLength(1);
  });

  it("lands a streaming answer in history when a new explanation replaces it", async () => {
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "first selection",
      source: "chat",
    });
    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });
    stream(agentStream({ type: "turn_started", provider: "codex" }));
    stream(
      agentStream({
        type: "timeline",
        item: { type: "assistant_message", text: "the old language's answer so far" },
        provider: "codex",
      }),
    );

    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "first selection",
      source: "chat",
      language: "en",
    });

    const entries = useExplainStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].explanation).toBe("the old language's answer so far");
    expect(useExplainStore.getState().active?.id).not.toBe(entries[0].id);
  });

  it("lands whatever arrived when the daemon cancels the turn", async () => {
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "external cancel",
      source: "chat",
    });
    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });
    stream(agentStream({ type: "turn_started", provider: "codex" }));
    stream(
      agentStream({
        type: "timeline",
        item: { type: "assistant_message", text: "up to here" },
        provider: "codex",
      }),
    );
    stream(agentStream({ type: "turn_canceled", provider: "codex" }));

    await vi.waitFor(() => {
      expect(useExplainStore.getState().active?.status).toBe("canceled");
    });
    expect(useExplainStore.getState().entries[0]?.explanation).toBe("up to here");
  });

  it("keeps a failed explanation out of the history", async () => {
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "anything",
      source: "chat",
    });
    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });
    stream(agentStream({ type: "turn_failed", provider: "codex", error: "provider down" }));

    const active = useExplainStore.getState().active;
    expect(active?.status).toBe("error");
    expect(active?.error).toBe("provider down");
    expect(useExplainStore.getState().entries).toHaveLength(0);
    await vi.waitFor(() => {
      expect(deleteAgent).toHaveBeenCalledWith(EXPLAIN_AGENT_ID);
    });
  });

  it("passes the requested language through to the prompt, the active explain, and history", async () => {
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "closure semantics",
      source: "notes.md",
      language: "zh",
    });

    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });
    const [, sentText] = sendAgentMessage.mock.calls[0] as [string, string];
    expect(sentText).toContain("Write the explanation in Chinese.");
    expect(sentText).not.toContain("English paragraph first");
    expect(useExplainStore.getState().active?.language).toBe("zh");

    stream(agentStream({ type: "turn_started", provider: "codex" }));
    stream(
      agentStream({
        type: "timeline",
        item: { type: "assistant_message", text: "一种闭包语义" },
        provider: "codex",
      }),
    );
    stream(agentStream({ type: "turn_completed", provider: "codex" }));

    await vi.waitFor(() => {
      expect(useExplainStore.getState().entries[0]?.language).toBe("zh");
    });
  });

  it("remembers the last chosen language for the next explanation", async () => {
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "first selection",
      source: "notes.md",
      language: "en",
    });
    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    });

    // A new explanation without an explicit language reuses the remembered one.
    useExplainStore.getState().start({
      serverId: SERVER_ID,
      sourceAgentId: CHAT_AGENT_ID,
      selection: "second selection",
      source: "notes.md",
    });
    await vi.waitFor(() => {
      expect(sendAgentMessage).toHaveBeenCalledTimes(2);
    });
    const [, sentText] = sendAgentMessage.mock.calls[1] as [string, string];
    expect(sentText).toContain("Write the explanation in English.");
    expect(useExplainStore.getState().active?.language).toBe("en");
    expect(useExplainStore.getState().language).toBe("en");
  });
});

describe("explain panel geometry", () => {
  beforeEach(() => {
    useExplainStore.setState({
      entries: [],
      active: null,
      panelWidth: null,
      panelPosition: null,
      panelCollapsed: false,
      panelPinned: false,
    });
  });

  it("remembers the width the panel was dragged to, and the collapsed and pinned state", () => {
    useExplainStore.getState().setPanelWidth(400);
    useExplainStore.getState().setPanelCollapsed(true);
    useExplainStore.getState().setPanelPinned(true);
    const state = useExplainStore.getState();
    expect(state.panelWidth).toBe(400);
    expect(state.panelCollapsed).toBe(true);
    expect(state.panelPinned).toBe(true);
  });

  it("remembers where the title bar dragged the panel to, rounded to whole pixels", () => {
    useExplainStore.getState().setPanelPosition({ x: 320, y: 240 });
    expect(useExplainStore.getState().panelPosition).toEqual({ x: 320, y: 240 });
    useExplainStore.getState().setPanelPosition({ x: 320.4, y: 239.6 });
    expect(useExplainStore.getState().panelPosition).toEqual({ x: 320, y: 240 });
  });
});

describe("standalone history", () => {
  it("opens on demand and closes with the panel", () => {
    useExplainStore.setState({ entries: [], active: null, standaloneHistoryOpen: false });
    useExplainStore.getState().openStandaloneHistory();
    expect(useExplainStore.getState().standaloneHistoryOpen).toBe(true);
    useExplainStore.getState().close();
    expect(useExplainStore.getState().standaloneHistoryOpen).toBe(false);
  });
});

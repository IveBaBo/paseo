import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { TFunction } from "i18next";
import {
  History,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  PinOff,
  Square,
  Trash2,
  X,
} from "lucide-react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ScrollView, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { AppearanceText } from "@/appearance/text";
import { OVERLAY_Z, getOverlayRoot } from "@/lib/overlay-root";
import { formatAgo } from "@/usage/format";
import type { Theme } from "@/styles/theme";
import {
  activeExplanation,
  useExplainStore,
  type ActiveExplain,
  type ExplainHistoryEntry,
} from "./explain-store";
import { mapExplainError, type ExplainErrorKey, type ExplainLanguage } from "./model";

const PANEL_MAX_WIDTH_PX = 456;
/** The narrowest panel that still fits the header buttons and the language selector. */
const PANEL_MIN_WIDTH_PX = 320;
/** The tallest the auto-height panel may grow before its body starts scrolling. */
const PANEL_MAX_HEIGHT_PX = 720;
/** The breathing room the floating panel keeps from the viewport edges. */
const VIEWPORT_INSET_PX = 16;
/** The folded state's whole width: a strip with one expand button. */
const PANEL_COLLAPSED_WIDTH_PX = 32;
/**
 * How much of the panel dragging may strand off either side of the viewport: at least this much
 * width stays visible, and vertically the header row always stays on screen — the window can be
 * dragged partially out of view but never lost, because its drag handle and close button remain
 * reachable.
 */
const MIN_VISIBLE_WIDTH_PX = 120;
const MIN_HEADER_REACHABLE_PX = 44;
/** The selection excerpt stays a peek, not the conversation; the explanation scrolls instead. */
const SELECTION_BLOCK_MAX_HEIGHT_PX = 240;
/** How long the clear-history confirmation stays armed before it stands itself down. */
const CLEAR_CONFIRM_TIMEOUT_MS = 4000;

interface ExplainDialogLabels {
  title: string;
  pin: string;
  unpin: string;
  history: string;
  close: string;
  back: string;
  clearHistory: string;
  clearHistoryConfirm: string;
  removeEntry: string;
  emptyHistory: string;
  emptyHistoryHint: string;
  historyToday: string;
  historyYesterday: string;
  historyEarlier: string;
  working: string;
  stop: string;
  failed: string;
  canceled: string;
  collapsePanel: string;
  expandPanel: string;
  languageZh: string;
  languageEn: string;
  languageZhEn: string;
  errors: Record<ExplainErrorKey, string>;
}

interface PanelPosition {
  x: number;
  y: number;
}

type HistoryGroupKey = "today" | "yesterday" | "earlier";

const stylesheet = StyleSheet.create((theme) => ({
  headerTitle: {
    flex: 1,
    paddingLeft: theme.spacing[2],
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  selectionBlock: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[3],
    marginBottom: theme.spacing[3],
    maxHeight: SELECTION_BLOCK_MAX_HEIGHT_PX,
  },
  selectionText: {
    marginTop: theme.spacing[1],
    color: theme.colors.foreground,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  bodyText: {
    color: theme.colors.foreground,
  },
  danger: {
    color: theme.colors.destructive,
  },
  muted: {
    color: theme.colors.foregroundMuted,
  },
  historyGroup: {
    gap: theme.spacing[1.5],
    marginTop: theme.spacing[4],
  },
  historyGroupFirst: {
    gap: theme.spacing[1.5],
  },
  // The day's name is barely there: small, muted, flush to the rows' left rail.
  historyGroupLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    paddingLeft: theme.spacing[0.5],
  },
  historyRowOpenTarget: {
    flex: 1,
    minWidth: 0,
    // The press target lands on a native <button>; clear its UA chrome so only the card shows.
    backgroundColor: "transparent",
    borderWidth: 0,
    textAlign: "left",
    paddingVertical: theme.spacing[2],
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[2],
    alignItems: "flex-start",
  },
  historySummary: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    alignSelf: "stretch",
  },
  historyRowMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    marginTop: theme.spacing[1],
    alignSelf: "stretch",
  },
  historyMetaTime: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
  // Source and language share one light chip rather than a line of their own.
  historyChip: {
    flexShrink: 1,
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: 1,
  },
  historyChipText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  clearRow: {
    marginTop: theme.spacing[4],
    alignSelf: "flex-start",
  },
  emptyState: {
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[8],
    alignItems: "center",
  },
  backRow: {
    marginBottom: theme.spacing[2],
  },
  languageRow: {
    marginBottom: theme.spacing[2],
    alignSelf: "flex-start",
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginBottom: theme.spacing[3],
  },
  stopButton: {
    marginLeft: "auto",
  },
  collapsedStrip: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
}));

/** The shadow token as the CSS property the plain DOM node needs. */
function webBoxShadow(shadow: Theme["shadow"][keyof Theme["shadow"]]): string {
  return `${shadow.shadowOffset.width}px ${shadow.shadowOffset.height}px ${shadow.shadowRadius}px ${shadow.shadowColor}`;
}

/**
 * A plain DOM node rather than a React Native View, for the same reason as the selection menu:
 * `position: fixed` is not part of the React Native style vocabulary, and the panel lives in a
 * portal at the overlay root anyway. The panel is a free-floating window: it starts docked to
 * the right, and goes wherever its title bar drags it — including the middle of the screen.
 * Its height fits the content up to a maximum, past which the body scrolls. Percentages on a
 * fixed element resolve against the viewport, so the maximum expresses itself in plain CSS.
 */
function panelFrame(theme: Theme, width: number, position: PanelPosition): CSSProperties {
  return {
    position: "fixed",
    left: position.x,
    top: position.y,
    width: `${width}px`,
    maxHeight: `min(${PANEL_MAX_HEIGHT_PX}px, calc(100% - ${VIEWPORT_INSET_PX * 2}px))`,
    display: "flex",
    flexDirection: "column",
    backgroundColor: theme.colors.surface1,
    border: `${theme.borderWidth[1]}px solid ${theme.colors.border}`,
    borderRadius: theme.borderRadius.lg,
    boxShadow: webBoxShadow(theme.shadow.md),
    zIndex: OVERLAY_Z.floating,
    pointerEvents: "auto",
    overflow: "hidden",
  };
}

function collapsedFrame(theme: Theme, position: PanelPosition): CSSProperties {
  const frame = panelFrame(theme, PANEL_COLLAPSED_WIDTH_PX, position);
  return { ...frame, maxHeight: `${MIN_HEADER_REACHABLE_PX * 2}px` };
}

/** The header doubles as the drag handle; the row's own layout is plain CSS for that. */
function headerBar(theme: Theme): CSSProperties {
  return {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    padding: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    cursor: "move",
    touchAction: "none",
  };
}

function bodyScroll(theme: Theme): CSSProperties {
  return {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    padding: theme.spacing[3],
  };
}

/**
 * The width the panel renders at: the remembered drag clamped into today's viewport, or the
 * default when nothing was dragged yet. The viewport may have shrunk since the width was saved.
 */
function panelWidth(stored: number | null): number {
  const available = Math.max(
    Math.min(PANEL_MAX_WIDTH_PX, window.innerWidth - VIEWPORT_INSET_PX),
    PANEL_MIN_WIDTH_PX,
  );
  if (stored == null) return available;
  return Math.min(Math.max(stored, PANEL_MIN_WIDTH_PX), available);
}

/** Where each explanation starts: docked to the right, vertically centered. */
function defaultPanelPosition(width: number): PanelPosition {
  const height = Math.min(PANEL_MAX_HEIGHT_PX, window.innerHeight - VIEWPORT_INSET_PX * 2);
  return {
    x: Math.round(window.innerWidth - width - VIEWPORT_INSET_PX),
    y: Math.round((window.innerHeight - height) / 2),
  };
}

/** A dragged panel may hang off an edge, but never so far that it cannot be grabbed back. */
function clampPanelPosition(position: PanelPosition, width: number): PanelPosition {
  const maxX = window.innerWidth - MIN_VISIBLE_WIDTH_PX;
  const minX = MIN_VISIBLE_WIDTH_PX - width;
  const maxY = window.innerHeight - MIN_HEADER_REACHABLE_PX;
  return {
    x: Math.round(Math.min(Math.max(position.x, minX), maxX)),
    y: Math.round(Math.min(Math.max(position.y, 0), maxY)),
  };
}

/** Splits the newest-first history into today / yesterday / earlier, skipping empty buckets. */
function historyGroups(entries: ExplainHistoryEntry[]): {
  key: HistoryGroupKey;
  entries: ExplainHistoryEntry[];
}[] {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const buckets: Record<HistoryGroupKey, ExplainHistoryEntry[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  };
  for (const entry of entries) {
    const time = new Date(entry.createdAt).getTime();
    if (time >= startOfToday) buckets.today.push(entry);
    else if (time >= startOfYesterday) buckets.yesterday.push(entry);
    else buckets.earlier.push(entry);
  }
  return (["today", "yesterday", "earlier"] as const)
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, entries: buckets[key] }));
}

/**
 * The meta line's clock: within today it is relative ("3m ago"), yesterday names itself with its
 * clock time ("Yesterday 14:22"), and anything older is a short date. The relative ladder reuses
 * the providerUsage vocabulary, which every language already pluralizes.
 */
function entryTimeLabel(entry: ExplainHistoryEntry, t: TFunction): string {
  const date = new Date(entry.createdAt);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (date.getTime() >= startOfToday.getTime()) {
    return formatAgo(entry.createdAt, Date.now(), t) ?? entry.createdAt;
  }
  if (date.getTime() >= startOfToday.getTime() - 86_400_000) {
    return t("selectionActions.dialog.historyYesterdayAt", {
      time: date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
    });
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * The explain dialog: a free-floating window that starts docked to the right of the viewport and
 * can be dragged anywhere by its title bar, as wide as it was last dragged to be, foldable into
 * a thin strip that keeps the session alive. Unpinned it closes on Escape or an outside click
 * like any popover — with whatever had streamed so far landed in history first; pinned it stays
 * put until its close button is pressed, so a long explanation can be read against the document
 * it came from. The dialog never takes focus and never edits anything under itself — it only
 * reads the selection the menu already captured, and the explanation arrives over the explain
 * channel, never the chat's.
 */
export function ExplainDialog() {
  const active = useExplainStore((state) => state.active);
  const entries = useExplainStore((state) => state.entries);
  const closeExplain = useExplainStore((state) => state.close);
  const clearHistory = useExplainStore((state) => state.clearHistory);
  const removeEntry = useExplainStore((state) => state.removeEntry);
  const storedPanelWidth = useExplainStore((state) => state.panelWidth);
  const setPanelWidth = useExplainStore((state) => state.setPanelWidth);
  const storedPanelPosition = useExplainStore((state) => state.panelPosition);
  const setPanelPosition = useExplainStore((state) => state.setPanelPosition);
  const collapsed = useExplainStore((state) => state.panelCollapsed);
  const setPanelCollapsed = useExplainStore((state) => state.setPanelCollapsed);
  const pinned = useExplainStore((state) => state.panelPinned);
  const setPanelPinned = useExplainStore((state) => state.setPanelPinned);
  const standaloneHistoryOpen = useExplainStore((state) => state.standaloneHistoryOpen);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [viewingEntryId, setViewingEntryId] = useState<string | null>(null);
  /** The entry last opened from the list; its row stays highlighted after Back. */
  const [highlightEntryId, setHighlightEntryId] = useState<string | null>(null);
  /**
   * Where this open of the panel sits: resolved once when the panel opens — the remembered drag
   * clamped into the viewport, else the right-docked default — so a later width change moves
   * only the right edge, and the panel never slides out from under an in-flight resize drag.
   */
  const [sessionPosition, setSessionPosition] = useState<PanelPosition | null>(null);
  /** The width while a resize drag is running; committed to the store when it ends. */
  const [livePanelWidth, setLivePanelWidth] = useState<number | null>(null);
  /** The position while a title-bar drag is running; committed to the store when it ends. */
  const [livePosition, setLivePosition] = useState<PanelPosition | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    last: PanelPosition;
  } | null>(null);
  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    width: number;
  } | null>(null);
  const { t } = useTranslation();

  const open = active !== null || standaloneHistoryOpen;
  const width = livePanelWidth ?? panelWidth(storedPanelWidth);
  const position =
    livePosition ??
    sessionPosition ??
    clampPanelPosition(storedPanelPosition ?? defaultPanelPosition(width), width);

  // Each open resolves its starting spot once: the remembered position clamped into today's
  // viewport — a first-ever panel starts docked to the right, vertically centered. The viewport
  // may have shrunk since the position was saved; after this, only a drag moves the panel.
  useEffect(() => {
    if (!open) return;
    const state = useExplainStore.getState();
    const startWidth = panelWidth(state.panelWidth);
    setSessionPosition(
      clampPanelPosition(state.panelPosition ?? defaultPanelPosition(startWidth), startWidth),
    );
  }, [open]);

  // A new explanation, or the panel opening on history, is shown — not left in the strip.
  useEffect(() => {
    if (active || standaloneHistoryOpen) setPanelCollapsed(false);
  }, [active, standaloneHistoryOpen, setPanelCollapsed]);

  // A new explanation arriving leaves the history view to show its answer.
  const activeId = active?.id ?? null;
  useEffect(() => {
    if (activeId) {
      setHistoryOpen(false);
      setViewingEntryId(null);
      // The panel is now the explanation's, not the standalone history view's.
      useExplainStore.setState({ standaloneHistoryOpen: false });
    }
  }, [activeId]);

  // The panel opened on the history list from outside (the selection menu's history button)
  // starts on the list, the way the in-panel history toggle does.
  useEffect(() => {
    if (standaloneHistoryOpen) {
      setViewingEntryId(null);
      setHistoryOpen(true);
    }
  }, [standaloneHistoryOpen]);

  const closeAll = useCallback(() => {
    setHistoryOpen(false);
    setViewingEntryId(null);
    closeExplain();
  }, [closeExplain]);

  const handleTogglePin = useCallback(() => {
    setPanelPinned(!pinned);
  }, [pinned, setPanelPinned]);
  const handleCollapse = useCallback(() => {
    setPanelCollapsed(true);
  }, [setPanelCollapsed]);
  const handleExpand = useCallback(() => {
    setPanelCollapsed(false);
  }, [setPanelCollapsed]);
  const handleToggleHistory = useCallback(() => {
    setViewingEntryId(null);
    setHistoryOpen((value) => !value);
  }, []);
  const handleBack = useCallback(() => {
    setViewingEntryId(null);
  }, []);
  const handleOpenEntry = useCallback((id: string) => {
    setViewingEntryId(id);
    setHighlightEntryId(id);
  }, []);
  const handleRemoveEntry = useCallback(
    (id: string) => {
      removeEntry(id);
      setViewingEntryId((current) => (current === id ? null : current));
      setHighlightEntryId((current) => (current === id ? null : current));
    },
    [removeEntry],
  );
  const handleLanguageChange = useCallback((language: ExplainLanguage) => {
    const current = useExplainStore.getState().active;
    if (!current || current.language === language) return;
    // Switching language asks the same selection again; whatever the old language had answered
    // so far lands in history first, the way every other end of a running explanation does.
    useExplainStore.getState().start({
      serverId: current.serverId,
      sourceAgentId: current.sourceAgentId,
      selection: current.selection,
      source: current.source,
      language,
    });
  }, []);

  const formatEntryTime = useCallback(
    (entry: ExplainHistoryEntry) => entryTimeLabel(entry, t),
    [t],
  );

  const handleWindowDragMove = useCallback((event: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    const next = {
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    };
    const widthNow = dialogRef.current?.getBoundingClientRect().width ?? panelWidth(null);
    drag.last = clampPanelPosition(next, widthNow);
    setLivePosition(drag.last);
  }, []);

  const endDrag = useCallback(
    (event: PointerEvent) => {
      const drag = dragRef.current;
      if (drag?.pointerId !== event.pointerId) return;
      dragRef.current = null;
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", handleWindowDragMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      setLivePosition(null);
      // The drag is over: where the panel landed is where it stays, and where the next one opens.
      setSessionPosition(drag.last);
      setPanelPosition(drag.last);
    },
    [handleWindowDragMove, setPanelPosition],
  );

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      // The header's own buttons stay buttons, not drag starts — native buttons and the
      // role-marked divs React Native Web renders for its Pressables alike.
      if (event.target instanceof Element && event.target.closest("button, [role='button']")) {
        return;
      }
      event.preventDefault();
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: position.x,
        originY: position.y,
        last: position,
      };
      document.body.style.userSelect = "none";
      window.addEventListener("pointermove", handleWindowDragMove);
      window.addEventListener("pointerup", endDrag);
      window.addEventListener("pointercancel", endDrag);
    },
    [endDrag, handleWindowDragMove, position],
  );

  const handleWindowResizeMove = useCallback((event: PointerEvent) => {
    const resize = resizeRef.current;
    if (!resize || event.pointerId !== resize.pointerId) return;
    event.preventDefault();
    // The floating panel's left edge stays put; dragging the right handle only argues the width.
    const available = Math.max(
      Math.min(PANEL_MAX_WIDTH_PX, window.innerWidth - VIEWPORT_INSET_PX),
      PANEL_MIN_WIDTH_PX,
    );
    resize.width = Math.min(
      Math.max(resize.startWidth + (event.clientX - resize.startX), PANEL_MIN_WIDTH_PX),
      available,
    );
    setLivePanelWidth(resize.width);
  }, []);

  const endResize = useCallback(
    (event: PointerEvent) => {
      const resize = resizeRef.current;
      if (resize?.pointerId !== event.pointerId) return;
      resizeRef.current = null;
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", handleWindowResizeMove);
      window.removeEventListener("pointerup", endResize);
      window.removeEventListener("pointercancel", endResize);
      setLivePanelWidth(null);
      setPanelWidth(resize.width);
    },
    [handleWindowResizeMove, setPanelWidth],
  );

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const current = dialogRef.current?.getBoundingClientRect().width ?? width;
      resizeRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: current,
        width: current,
      };
      document.body.style.userSelect = "none";
      window.addEventListener("pointermove", handleWindowResizeMove);
      window.addEventListener("pointerup", endResize);
      window.addEventListener("pointercancel", endResize);
    },
    [endResize, handleWindowResizeMove, width],
  );

  useEffect(() => {
    if (!open) return;
    const onDocumentMouseDown = (event: MouseEvent) => {
      if (pinned) return;
      if (event.target instanceof Node && dialogRef.current?.contains(event.target)) return;
      closeAll();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pinned) closeAll();
    };
    document.addEventListener("mousedown", onDocumentMouseDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onDocumentMouseDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [closeAll, open, pinned]);

  const labels = useMemo<ExplainDialogLabels>(
    () => ({
      title: t("selectionActions.explain"),
      pin: t("selectionActions.dialog.pin"),
      unpin: t("selectionActions.dialog.unpin"),
      history: t("selectionActions.dialog.history"),
      close: t("selectionActions.dialog.close"),
      back: t("selectionActions.dialog.back"),
      clearHistory: t("selectionActions.dialog.clearHistory"),
      clearHistoryConfirm: t("selectionActions.dialog.clearHistoryConfirm"),
      removeEntry: t("selectionActions.dialog.removeEntry"),
      emptyHistory: t("selectionActions.dialog.emptyHistory"),
      emptyHistoryHint: t("selectionActions.dialog.emptyHistoryHint"),
      historyToday: t("selectionActions.dialog.historyToday"),
      historyYesterday: t("selectionActions.dialog.historyYesterday"),
      historyEarlier: t("selectionActions.dialog.historyEarlier"),
      working: t("selectionActions.dialog.working"),
      stop: t("selectionActions.dialog.stop"),
      failed: t("selectionActions.dialog.failed"),
      canceled: t("selectionActions.dialog.canceled"),
      collapsePanel: t("selectionActions.dialog.collapsePanel"),
      expandPanel: t("selectionActions.dialog.expandPanel"),
      languageZh: t("selectionActions.languageZh"),
      languageEn: t("selectionActions.languageEn"),
      languageZhEn: t("selectionActions.languageZhEn"),
      errors: {
        hostTooOld: t("selectionActions.dialog.errors.hostTooOld"),
        hostDisconnected: t("selectionActions.dialog.errors.hostDisconnected"),
        noChatConfig: t("selectionActions.dialog.errors.noChatConfig"),
      },
    }),
    [t],
  );

  const viewingEntry = viewingEntryId
    ? (entries.find((entry) => entry.id === viewingEntryId) ?? null)
    : null;

  if (!open) {
    // Closed, the panel is gone entirely: the history entry point lives in the selection menu.
    return null;
  }

  if (collapsed) {
    return createPortal(
      <ThemedExplainCollapsedStrip
        ref={dialogRef}
        title={labels.title}
        expandLabel={labels.expandPanel}
        onExpand={handleExpand}
        position={position}
      />,
      getOverlayRoot(),
    );
  }

  return createPortal(
    <ThemedExplainDialogPanel
      ref={dialogRef}
      labels={labels}
      pinned={pinned}
      historyOpen={historyOpen}
      viewingEntry={viewingEntry}
      highlightEntryId={highlightEntryId}
      entries={entries}
      active={active}
      width={width}
      position={position}
      formatEntryTime={formatEntryTime}
      onHeaderPointerDown={handleHeaderPointerDown}
      onResizePointerDown={handleResizePointerDown}
      onTogglePin={handleTogglePin}
      onToggleHistory={handleToggleHistory}
      onCollapse={handleCollapse}
      onClose={closeAll}
      onBack={handleBack}
      onOpenEntry={handleOpenEntry}
      onRemoveEntry={handleRemoveEntry}
      onClearHistory={clearHistory}
      onLanguageChange={handleLanguageChange}
    />,
    getOverlayRoot(),
  );
}

interface ExplainDialogPanelProps {
  ref: React.RefObject<HTMLDivElement | null>;
  labels: ExplainDialogLabels;
  pinned: boolean;
  historyOpen: boolean;
  viewingEntry: ExplainHistoryEntry | null;
  /** The entry whose list row stays highlighted as the one being read. */
  highlightEntryId: string | null;
  entries: ExplainHistoryEntry[];
  active: ActiveExplain | null;
  width: number;
  position: PanelPosition;
  formatEntryTime(entry: ExplainHistoryEntry): string;
  onHeaderPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onResizePointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onTogglePin(): void;
  onToggleHistory(): void;
  onCollapse(): void;
  onClose(): void;
  onBack(): void;
  onOpenEntry(id: string): void;
  onRemoveEntry(id: string): void;
  onClearHistory(): void;
  onLanguageChange(language: ExplainLanguage): void;
  theme: Theme;
}

function ExplainDialogPanel(props: ExplainDialogPanelProps) {
  const { theme, labels } = props;
  const frame = useMemo(
    () => panelFrame(theme, props.width, props.position),
    [props.width, props.position, theme],
  );
  const header = useMemo(() => headerBar(theme), [theme]);
  const handle = useMemo(() => resizeHandleBar(theme), [theme]);
  return (
    <div ref={props.ref} role="dialog" aria-label={labels.title} style={frame}>
      <div
        style={header}
        data-explain-dialog-header="true"
        onPointerDown={props.onHeaderPointerDown}
      >
        <AppearanceText style={stylesheet.headerTitle}>{labels.title}</AppearanceText>
        <Button
          variant="ghost"
          size="sm"
          accessibilityLabel={labels.history}
          onPress={props.onToggleHistory}
          leftIcon={History}
        />
        <Button
          variant={props.pinned ? "secondary" : "ghost"}
          size="sm"
          accessibilityLabel={props.pinned ? labels.unpin : labels.pin}
          onPress={props.onTogglePin}
          leftIcon={props.pinned ? PinOff : Pin}
        />
        <Button
          variant="ghost"
          size="sm"
          accessibilityLabel={labels.collapsePanel}
          onPress={props.onCollapse}
          leftIcon={PanelRightClose}
        />
        <Button
          variant="ghost"
          size="sm"
          accessibilityLabel={labels.close}
          onPress={props.onClose}
          leftIcon={X}
        />
      </div>
      {renderPanelBody(props, theme)}
      <div
        style={handle}
        data-explain-dialog-resize="true"
        onPointerDown={props.onResizePointerDown}
      />
    </div>
  );
}

/**
 * The right edge the floating panel is widened and narrowed by: the only size it has an opinion
 * about. `ew-resize` names the direction and `touch-action: none` keeps a touch drag from
 * scrolling instead of resizing.
 */
function resizeHandleBar(theme: Theme): CSSProperties {
  return {
    position: "absolute",
    right: 0,
    top: 0,
    bottom: 0,
    width: 8,
    cursor: "ew-resize",
    touchAction: "none",
    color: theme.colors.foregroundMuted,
  };
}

/** The panel's content: one history entry, the history list, or the live explanation. */
function renderPanelBody(props: ExplainDialogPanelProps, theme: Theme) {
  if (props.viewingEntry) {
    return (
      <ExplainDialogEntryBody
        entry={props.viewingEntry}
        labels={props.labels}
        theme={theme}
        onBack={props.onBack}
      />
    );
  }
  if (props.historyOpen) {
    return (
      <ExplainDialogHistoryList
        entries={props.entries}
        labels={props.labels}
        theme={theme}
        currentEntryId={props.highlightEntryId}
        formatEntryTime={props.formatEntryTime}
        onOpenEntry={props.onOpenEntry}
        onRemoveEntry={props.onRemoveEntry}
        onClearHistory={props.onClearHistory}
      />
    );
  }
  if (props.active) {
    return (
      <ExplainDialogLiveBody
        active={props.active}
        labels={props.labels}
        theme={theme}
        onLanguageChange={props.onLanguageChange}
      />
    );
  }
  return null;
}

const ThemedExplainDialogPanel = withUnistyles(ExplainDialogPanel, (theme: Theme) => ({ theme }));

const ThemedHistory = withUnistyles(History);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/**
 * The folded panel: a thin floating strip where the panel was, holding nothing but the expand
 * button. The session it stands for keeps running; nothing is closed or cancelled by folding.
 */
function ExplainCollapsedStrip({
  ref,
  title,
  expandLabel,
  onExpand,
  position,
  theme,
}: {
  ref: React.RefObject<HTMLDivElement | null>;
  title: string;
  expandLabel: string;
  onExpand(): void;
  position: PanelPosition;
  theme: Theme;
}) {
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={title}
      data-explain-dialog-collapsed="true"
      style={collapsedFrame(theme, position)}
    >
      <View style={stylesheet.collapsedStrip}>
        <Button
          variant="ghost"
          size="sm"
          accessibilityLabel={expandLabel}
          onPress={onExpand}
          leftIcon={PanelRightOpen}
        />
      </View>
    </div>
  );
}

const ThemedExplainCollapsedStrip = withUnistyles(ExplainCollapsedStrip, (theme: Theme) => ({
  theme,
}));

/** The quoted selection above the explanation, shared by the live view and history entries. */
function ExplainSelectionBlock(props: { selection: string; header?: ReactNode }) {
  return (
    <View style={stylesheet.selectionBlock}>
      {props.header}
      <ScrollView>
        <AppearanceText style={stylesheet.selectionText} selectable>
          {props.selection}
        </AppearanceText>
      </ScrollView>
    </View>
  );
}

/** What the live view says before, during and after the explanation. */
function ExplainLiveContent(props: { active: ActiveExplain; labels: ExplainDialogLabels }) {
  const { active, labels } = props;
  if (active.status === "error") {
    const mapped = mapExplainError(active.error);
    const detail = mapped ? labels.errors[mapped] : active.error;
    return (
      <AppearanceText style={stylesheet.danger}>
        {labels.failed}: {detail}
      </AppearanceText>
    );
  }
  const canceled = active.status === "canceled";
  if (active.messages.length === 0) {
    return <AppearanceText style={stylesheet.muted}>{labels.working}</AppearanceText>;
  }
  return (
    <>
      <MarkdownRenderer
        text={activeExplanation(active)}
        streaming={active.status === "starting" || active.status === "streaming"}
        destinations="https"
      />
      {/* A stopped explanation keeps what had arrived on screen; it is already in history too. */}
      {canceled ? (
        <AppearanceText style={stylesheet.muted}>{labels.canceled}</AppearanceText>
      ) : null}
    </>
  );
}

function ExplainDialogLiveBody(props: {
  active: ActiveExplain;
  labels: ExplainDialogLabels;
  theme: Theme;
  onLanguageChange(language: ExplainLanguage): void;
}) {
  const { active, theme, labels } = props;
  const stopExplain = useExplainStore((state) => state.stop);
  const running = active.status === "starting" || active.status === "streaming";
  // The language selector lives on the quote's header row: a per-answer setting, not chrome.
  const selectionHeader = useMemo(
    () => (
      <View style={stylesheet.languageRow}>
        <SegmentedControl
          options={[
            { value: "zh-en" as const, label: labels.languageZhEn },
            { value: "zh" as const, label: labels.languageZh },
            { value: "en" as const, label: labels.languageEn },
          ]}
          value={active.language}
          onValueChange={props.onLanguageChange}
          size="sm"
        />
      </View>
    ),
    [active.language, labels, props.onLanguageChange],
  );
  return (
    <div style={bodyScroll(theme)}>
      <ExplainSelectionBlock selection={active.selection} header={selectionHeader} />
      {running ? (
        <View style={stylesheet.statusRow}>
          <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
          <AppearanceText style={stylesheet.muted}>{labels.working}</AppearanceText>
          <Button
            variant="ghost"
            size="sm"
            accessibilityLabel={labels.stop}
            onPress={stopExplain}
            leftIcon={Square}
            style={stylesheet.stopButton}
          >
            {labels.stop}
          </Button>
        </View>
      ) : null}
      <ExplainLiveContent active={active} labels={props.labels} />
    </div>
  );
}

function ExplainDialogHistoryList(props: {
  entries: ExplainHistoryEntry[];
  labels: ExplainDialogLabels;
  theme: Theme;
  currentEntryId: string | null;
  formatEntryTime(entry: ExplainHistoryEntry): string;
  onOpenEntry(id: string): void;
  onRemoveEntry(id: string): void;
  onClearHistory(): void;
}) {
  const { entries, labels, theme, formatEntryTime, onClearHistory } = props;
  const [confirmingClear, setConfirmingClear] = useState(false);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
    },
    [],
  );

  // Clearing is a two-step button: the first press arms a destructive confirmation that stands
  // itself down after a pause, so a slip cannot drop the whole history.
  const handleClearHistory = useCallback(() => {
    if (!confirmingClear) {
      setConfirmingClear(true);
      confirmTimer.current = setTimeout(() => setConfirmingClear(false), CLEAR_CONFIRM_TIMEOUT_MS);
      return;
    }
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
    setConfirmingClear(false);
    onClearHistory();
  }, [confirmingClear, onClearHistory]);

  const groups = useMemo(() => historyGroups(entries), [entries]);
  const cardStyles = useMemo(() => historyCardStyles(theme), [theme]);

  return (
    <div style={bodyScroll(theme)}>
      {entries.length === 0 ? (
        <View style={stylesheet.emptyState}>
          <ThemedHistory size={20} uniProps={mutedIconMapping} />
          <AppearanceText style={stylesheet.bodyText}>{labels.emptyHistory}</AppearanceText>
          <AppearanceText style={stylesheet.meta}>{labels.emptyHistoryHint}</AppearanceText>
        </View>
      ) : (
        <>
          {groups.map((group, index) => (
            <View
              key={group.key}
              style={index === 0 ? stylesheet.historyGroupFirst : stylesheet.historyGroup}
            >
              <AppearanceText style={stylesheet.historyGroupLabel}>
                {historyGroupLabel(labels, group.key)}
              </AppearanceText>
              {group.entries.map((entry) => (
                <ExplainHistoryRow
                  key={entry.id}
                  entry={entry}
                  labels={labels}
                  current={entry.id === props.currentEntryId}
                  formatTime={formatEntryTime}
                  styles={cardStyles}
                  onOpen={props.onOpenEntry}
                  onRemove={props.onRemoveEntry}
                />
              ))}
            </View>
          ))}
          <Button
            variant={confirmingClear ? "destructive" : "ghost"}
            size="sm"
            onPress={handleClearHistory}
            style={stylesheet.clearRow}
          >
            {confirmingClear ? labels.clearHistoryConfirm : labels.clearHistory}
          </Button>
        </>
      )}
    </div>
  );
}

function historyGroupLabel(labels: ExplainDialogLabels, key: HistoryGroupKey): string {
  if (key === "today") return labels.historyToday;
  if (key === "yesterday") return labels.historyYesterday;
  return labels.historyEarlier;
}

/** The label of the language an entry was explained in, reusing the selector's vocabulary. */
function explainLanguageLabel(labels: ExplainDialogLabels, language: ExplainLanguage): string {
  if (language === "zh") return labels.languageZh;
  if (language === "en") return labels.languageEn;
  return labels.languageZhEn;
}

/** One history row, in the shape of the ChatGPT/Claude history sidebars: a quiet card whose one
 * line of summary is the whole point, meta shrunk to a relative time and a single source/language
 * chip, the delete affordance held back until hover, and the entry being read marked by a thin
 * accent bar rather than a tinted row.
 */
function ExplainHistoryRow(props: {
  entry: ExplainHistoryEntry;
  labels: ExplainDialogLabels;
  current: boolean;
  formatTime(entry: ExplainHistoryEntry): string;
  styles: ReturnType<typeof historyCardStyles>;
  onOpen(id: string): void;
  onRemove(id: string): void;
}) {
  const { entry, labels, current, formatTime, styles, onOpen, onRemove } = props;
  const [hovered, setHovered] = useState(false);
  const handleOpen = useCallback(() => onOpen(entry.id), [entry.id, onOpen]);
  const handleRemove = useCallback(() => onRemove(entry.id), [entry.id, onRemove]);
  const handleHoverIn = useCallback(() => setHovered(true), []);
  const handleHoverOut = useCallback(() => setHovered(false), []);
  return (
    // A plain DOM node: the card's hover lift and the row's hit target are web-only concerns,
    // and the hover tracker stays a plain element per docs/hover.md, with the press on its own
    // inner Pressable.
    <div
      style={hovered ? styles.cardHovered : styles.card}
      onPointerEnter={handleHoverIn}
      onPointerLeave={handleHoverOut}
      data-history-entry={entry.id}
    >
      {current ? <span style={styles.currentBar} aria-hidden="true" /> : null}
      <PressHighlight
        accessibilityRole="button"
        onPress={handleOpen}
        style={stylesheet.historyRowOpenTarget}
      >
        <AppearanceText style={stylesheet.historySummary} numberOfLines={1}>
          {entry.selection}
        </AppearanceText>
        <View style={stylesheet.historyRowMeta}>
          <AppearanceText style={stylesheet.historyMetaTime} numberOfLines={1}>
            {formatTime(entry)}
          </AppearanceText>
          <View style={stylesheet.historyChip}>
            <AppearanceText style={stylesheet.historyChipText} numberOfLines={1}>
              {entry.source} · {explainLanguageLabel(labels, entry.language)}
            </AppearanceText>
          </View>
        </View>
      </PressHighlight>
      <span style={hovered ? styles.removeVisible : styles.removeHidden}>
        <Button
          variant="ghost"
          size="sm"
          accessibilityLabel={labels.removeEntry}
          onPress={handleRemove}
          leftIcon={Trash2}
        />
      </span>
    </div>
  );
}

/** The current-entry marker: a hair of accent at the card's left edge. */
const HISTORY_CURRENT_BAR_WIDTH_PX = 2.5;
/** The hover lift: one pixel, enough to feel without jumping. */
const HISTORY_HOVER_LIFT_PX = 1;
/** The card settles into its hover state rather than snapping. */
const HISTORY_CARD_TRANSITION =
  "transform 120ms ease, box-shadow 120ms ease, border-color 120ms ease";

/**
 * The row card's DOM frame. The delete slot is always mounted and only faded, per docs/hover.md:
 * mounting it on hover would reflow the summary under the cursor, and its fixed footprint keeps
 * every row's left edge on the same rail whether or not the pointer is on it.
 */
function historyCardStyles(theme: Theme) {
  const card = {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: theme.spacing[0.5],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: "transparent",
    overflow: "hidden",
    transition: HISTORY_CARD_TRANSITION,
  } satisfies CSSProperties;
  return {
    card,
    cardHovered: {
      ...card,
      transform: `translateY(-${HISTORY_HOVER_LIFT_PX}px)`,
      boxShadow: webBoxShadow(theme.shadow.sm),
      borderColor: theme.colors.borderAccent,
    } satisfies CSSProperties,
    /** The thin bar marking the entry being read; the card itself is never tinted. */
    currentBar: {
      position: "absolute",
      left: 0,
      top: theme.spacing[1],
      bottom: theme.spacing[1],
      width: HISTORY_CURRENT_BAR_WIDTH_PX,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.accent,
    } satisfies CSSProperties,
    removeHidden: { opacity: 0, pointerEvents: "none" } satisfies CSSProperties,
    removeVisible: { opacity: 1 } satisfies CSSProperties,
  };
}

function ExplainDialogEntryBody(props: {
  entry: ExplainHistoryEntry;
  labels: ExplainDialogLabels;
  theme: Theme;
  onBack(): void;
}) {
  const { entry, labels, theme } = props;
  return (
    <div style={bodyScroll(theme)}>
      <View style={stylesheet.backRow}>
        <Button variant="ghost" size="sm" onPress={props.onBack}>
          {labels.back}
        </Button>
      </View>
      <ExplainSelectionBlock selection={entry.selection} />
      <MarkdownRenderer text={entry.explanation} destinations="https" />
    </div>
  );
}

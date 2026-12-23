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
import { ScrollView, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { AppearanceText } from "@/appearance/text";
import { OVERLAY_Z, getOverlayRoot } from "@/lib/overlay-root";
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
/** The room the docked panel leaves the workspace beside it. */
const VIEWPORT_INSET_PX = 16;
/** The folded state's whole width: a strip with one expand button. */
const PANEL_COLLAPSED_WIDTH_PX = 32;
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
  historyList: {
    gap: theme.spacing[2],
  },
  historyRow: {
    flex: 1,
    alignItems: "flex-start",
  },
  historyRowText: {
    gap: theme.spacing[0.5],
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
function webBoxShadow(shadow: Theme["shadow"]["md"]): string {
  return `${shadow.shadowOffset.width}px ${shadow.shadowOffset.height}px ${shadow.shadowRadius}px ${shadow.shadowColor}`;
}

/**
 * A plain DOM node rather than a React Native View, for the same reason as the selection menu:
 * `position: fixed` is not part of the React Native style vocabulary, and the panel lives in a
 * portal at the overlay root anyway. The panel docks against the viewport's right edge for its
 * full height — there is no free dragging and no position to lose, only the width to argue about.
 */
function panelFrame(theme: Theme, width: number): CSSProperties {
  return {
    position: "fixed",
    top: 0,
    right: 0,
    bottom: 0,
    width: `${width}px`,
    display: "flex",
    flexDirection: "column",
    backgroundColor: theme.colors.surface1,
    borderLeft: `${theme.borderWidth[1]}px solid ${theme.colors.border}`,
    borderRadius: `${theme.borderRadius.lg}px 0 0 ${theme.borderRadius.lg}px`,
    boxShadow: webBoxShadow(theme.shadow.md),
    zIndex: OVERLAY_Z.floating,
    pointerEvents: "auto",
  };
}

function collapsedFrame(theme: Theme): CSSProperties {
  return panelFrame(theme, PANEL_COLLAPSED_WIDTH_PX);
}

function headerBar(theme: Theme): CSSProperties {
  return {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    padding: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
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

/**
 * The explain dialog: a panel docked to the viewport's right edge, as wide as it was last dragged
 * to be, foldable into a thin strip that keeps the session alive. Unpinned it closes on Escape or
 * an outside click like any popover — with whatever had streamed so far landed in history first;
 * pinned it stays put until its close button is pressed, so a long explanation can be read
 * against the document it came from. The dialog never takes focus and never edits anything under
 * itself — it only reads the selection the menu already captured, and the explanation arrives over
 * the explain channel, never the chat's.
 */
export function ExplainDialog() {
  const active = useExplainStore((state) => state.active);
  const entries = useExplainStore((state) => state.entries);
  const closeExplain = useExplainStore((state) => state.close);
  const clearHistory = useExplainStore((state) => state.clearHistory);
  const removeEntry = useExplainStore((state) => state.removeEntry);
  const storedPanelWidth = useExplainStore((state) => state.panelWidth);
  const setPanelWidth = useExplainStore((state) => state.setPanelWidth);
  const collapsed = useExplainStore((state) => state.panelCollapsed);
  const setPanelCollapsed = useExplainStore((state) => state.setPanelCollapsed);
  const pinned = useExplainStore((state) => state.panelPinned);
  const setPanelPinned = useExplainStore((state) => state.setPanelPinned);
  const standaloneHistoryOpen = useExplainStore((state) => state.standaloneHistoryOpen);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [viewingEntryId, setViewingEntryId] = useState<string | null>(null);
  /** The width while a resize drag is running; committed to the store when it ends. */
  const [livePanelWidth, setLivePanelWidth] = useState<number | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    width: number;
  } | null>(null);
  const { t } = useTranslation();

  const open = active !== null || standaloneHistoryOpen;
  const width = livePanelWidth ?? panelWidth(storedPanelWidth);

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
  }, []);
  const handleRemoveEntry = useCallback(
    (id: string) => {
      removeEntry(id);
      setViewingEntryId((current) => (current === id ? null : current));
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

  const handleWindowResizeMove = useCallback((event: PointerEvent) => {
    const resize = resizeRef.current;
    if (!resize || event.pointerId !== resize.pointerId) return;
    event.preventDefault();
    // The right edge is the dock; dragging the left handle can only argue about the width.
    const available = Math.max(
      Math.min(PANEL_MAX_WIDTH_PX, window.innerWidth - VIEWPORT_INSET_PX),
      PANEL_MIN_WIDTH_PX,
    );
    resize.width = Math.min(
      Math.max(resize.startWidth + (resize.startX - event.clientX), PANEL_MIN_WIDTH_PX),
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
      entries={entries}
      active={active}
      width={width}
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
  entries: ExplainHistoryEntry[];
  active: ActiveExplain | null;
  width: number;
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
  const frame = useMemo(() => panelFrame(theme, props.width), [props.width, theme]);
  const header = useMemo(() => headerBar(theme), [theme]);
  const handle = useMemo(() => resizeHandleBar(theme), [theme]);
  return (
    <div ref={props.ref} role="dialog" aria-label={labels.title} style={frame}>
      <div style={header} data-explain-dialog-header="true">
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
 * The left edge the docked panel is widened and narrowed by: the only size it has an opinion
 * about. `ew-resize` names the direction and `touch-action: none` keeps a touch drag from
 * scrolling instead of resizing.
 */
function resizeHandleBar(theme: Theme): CSSProperties {
  return {
    position: "absolute",
    left: 0,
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

/**
 * The folded panel: a thin strip docked to the right edge holding nothing but the expand button.
 * The session it stands for keeps running; nothing is closed or cancelled by folding.
 */
function ExplainCollapsedStrip({
  ref,
  title,
  expandLabel,
  onExpand,
  theme,
}: {
  ref: React.RefObject<HTMLDivElement | null>;
  title: string;
  expandLabel: string;
  onExpand(): void;
  theme: Theme;
}) {
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={title}
      data-explain-dialog-collapsed="true"
      style={collapsedFrame(theme)}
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
  onOpenEntry(id: string): void;
  onRemoveEntry(id: string): void;
  onClearHistory(): void;
}) {
  const { entries, labels, theme, onClearHistory } = props;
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

  return (
    <div style={bodyScroll(theme)}>
      {entries.length === 0 ? (
        <AppearanceText style={stylesheet.muted}>{labels.emptyHistory}</AppearanceText>
      ) : (
        <View style={stylesheet.historyList}>
          {entries.map((entry) => (
            <ExplainHistoryRow
              key={entry.id}
              entry={entry}
              labels={labels}
              onOpen={props.onOpenEntry}
              onRemove={props.onRemoveEntry}
            />
          ))}
          <Button
            variant={confirmingClear ? "destructive" : "ghost"}
            size="sm"
            onPress={handleClearHistory}
          >
            {confirmingClear ? labels.clearHistoryConfirm : labels.clearHistory}
          </Button>
        </View>
      )}
    </div>
  );
}

/** The label of the language an entry was explained in, reusing the selector's vocabulary. */
function explainLanguageLabel(labels: ExplainDialogLabels, language: ExplainLanguage): string {
  if (language === "zh") return labels.languageZh;
  if (language === "en") return labels.languageEn;
  return labels.languageZhEn;
}

/** One history row: when, where and in which language it was explained, and the selection asked about. */
function ExplainHistoryRow(props: {
  entry: ExplainHistoryEntry;
  labels: ExplainDialogLabels;
  onOpen(id: string): void;
  onRemove(id: string): void;
}) {
  const { entry, labels, onOpen, onRemove } = props;
  const [hovered, setHovered] = useState(false);
  const openedAt = `${new Date(entry.createdAt).toLocaleString()} · ${entry.source} · ${explainLanguageLabel(labels, entry.language)}`;
  const handleOpen = useCallback(() => onOpen(entry.id), [entry.id, onOpen]);
  const handleRemove = useCallback(() => onRemove(entry.id), [entry.id, onRemove]);
  const handleHoverIn = useCallback(() => setHovered(true), []);
  const handleHoverOut = useCallback(() => setHovered(false), []);
  return (
    <div style={HISTORY_ROW_OUTER} onMouseEnter={handleHoverIn} onMouseLeave={handleHoverOut}>
      <Button variant="secondary" onPress={handleOpen} style={stylesheet.historyRow}>
        <View style={stylesheet.historyRowText}>
          <AppearanceText style={stylesheet.meta} numberOfLines={1}>
            {openedAt}
          </AppearanceText>
          <AppearanceText style={stylesheet.bodyText} numberOfLines={2}>
            {entry.selection}
          </AppearanceText>
        </View>
      </Button>
      {hovered ? (
        <Button
          variant="ghost"
          size="sm"
          accessibilityLabel={labels.removeEntry}
          onPress={handleRemove}
          leftIcon={Trash2}
        />
      ) : null}
    </div>
  );
}

/** A plain DOM node for the row wrapper: hover events are web-only and not in the View vocabulary. */
const HISTORY_ROW_OUTER: CSSProperties = { display: "flex", alignItems: "flex-start", gap: 4 };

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

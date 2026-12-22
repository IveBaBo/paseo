import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { History, Pin, PinOff, X } from "lucide-react-native";
import { ScrollView, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { AppearanceText } from "@/appearance/text";
import type { Theme } from "@/styles/theme";
import {
  activeExplanation,
  useExplainStore,
  type ActiveExplain,
  type ExplainHistoryEntry,
} from "./explain-store";
import type { ExplainLanguage } from "./model";

const PANEL_MAX_WIDTH_PX = 456;
const PANEL_MAX_HEIGHT_PX = 720;
/** The breathing room the docked default position keeps from the viewport edges. */
const VIEWPORT_INSET_PX = 16;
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
const PANEL_Z_INDEX = 1000;

interface ExplainDialogLabels {
  title: string;
  pin: string;
  unpin: string;
  history: string;
  close: string;
  back: string;
  clearHistory: string;
  emptyHistory: string;
  working: string;
  failed: string;
  canceled: string;
  languageZh: string;
  languageEn: string;
  languageZhEn: string;
}

interface PanelPosition {
  x: number;
  y: number;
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
    alignItems: "flex-start",
  },
  historyRowText: {
    gap: theme.spacing[0.5],
  },
  backRow: {
    marginBottom: theme.spacing[2],
  },
  languageRow: {
    marginBottom: theme.spacing[3],
    alignSelf: "flex-start",
  },
}));

/** The shadow token as the CSS property the plain DOM node needs; the menu builds it the same way. */
function webBoxShadow(shadow: Theme["shadow"]["md"]): string {
  return `${shadow.shadowOffset.width}px ${shadow.shadowOffset.height}px ${shadow.shadowRadius}px ${shadow.shadowColor}`;
}

/**
 * A plain DOM node rather than a React Native View, for the same reason as the selection menu:
 * `position: fixed` is not part of the React Native style vocabulary, and the panel lives in a
 * portal at the document root anyway. Percentages resolve against the viewport for fixed
 * elements, so the size expresses itself without viewport units.
 */
function panelFrame(theme: Theme, position: PanelPosition): CSSProperties {
  return {
    position: "fixed",
    left: position.x,
    top: position.y,
    width: `min(${PANEL_MAX_WIDTH_PX}px, calc(100% - ${VIEWPORT_INSET_PX * 2}px))`,
    height: `min(${PANEL_MAX_HEIGHT_PX}px, calc(100% - ${VIEWPORT_INSET_PX * 2}px))`,
    display: "flex",
    flexDirection: "column",
    backgroundColor: theme.colors.surface1,
    border: `${theme.borderWidth[1]}px solid ${theme.colors.borderAccent}`,
    borderRadius: theme.borderRadius.lg,
    boxShadow: webBoxShadow(theme.shadow.md),
    zIndex: PANEL_Z_INDEX,
    overflow: "hidden",
  };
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
    borderBottomColor: theme.colors.borderAccent,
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

function panelSize(): { width: number; height: number } {
  return {
    width: Math.min(PANEL_MAX_WIDTH_PX, window.innerWidth - VIEWPORT_INSET_PX * 2),
    height: Math.min(PANEL_MAX_HEIGHT_PX, window.innerHeight - VIEWPORT_INSET_PX * 2),
  };
}

/** Where each explanation starts: docked to the right, vertically centered. */
function defaultPanelPosition(): PanelPosition {
  const { width, height } = panelSize();
  return {
    x: Math.round(window.innerWidth - width - VIEWPORT_INSET_PX),
    y: Math.round((window.innerHeight - height) / 2),
  };
}

function clampPanelPosition(position: PanelPosition, size: { width: number; height: number }) {
  const maxX = window.innerWidth - MIN_VISIBLE_WIDTH_PX;
  const minX = MIN_VISIBLE_WIDTH_PX - size.width;
  const maxY = window.innerHeight - MIN_HEADER_REACHABLE_PX;
  return {
    x: Math.min(Math.max(position.x, minX), maxX),
    y: Math.min(Math.max(position.y, 0), maxY),
  };
}

/**
 * The explain dialog: a floating panel that starts docked to the right of the viewport and can
 * be dragged anywhere by its title bar. Unpinned it closes on Escape or an outside click like
 * any popover; pinned it stays put until its close button is pressed, so a long explanation can
 * be read against the document it came from. The dialog never takes focus and never edits
 * anything under itself — it only reads the selection the menu already captured, and the
 * explanation arrives over the explain channel, never the chat's.
 */
export function ExplainDialog() {
  const active = useExplainStore((state) => state.active);
  const entries = useExplainStore((state) => state.entries);
  const closeExplain = useExplainStore((state) => state.close);
  const clearHistory = useExplainStore((state) => state.clearHistory);
  const [pinned, setPinned] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [viewingEntryId, setViewingEntryId] = useState<string | null>(null);
  const [position, setPosition] = useState<PanelPosition>(() => defaultPanelPosition());
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);
  const { t } = useTranslation();

  const open = active !== null;

  // Every explanation starts docked to the right; within one dialog it stays where dragged.
  useEffect(() => {
    if (open) setPosition(defaultPanelPosition());
  }, [open]);

  const closeAll = useCallback(() => {
    setHistoryOpen(false);
    setViewingEntryId(null);
    setPinned(false);
    closeExplain();
  }, [closeExplain]);

  const handleTogglePin = useCallback(() => {
    setPinned((value) => !value);
  }, []);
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
  const handleLanguageChange = useCallback((language: ExplainLanguage) => {
    const current = useExplainStore.getState().active;
    if (!current || current.language === language) return;
    // Switching language asks the same selection again; the settled answer stays in history.
    useExplainStore.getState().start({
      serverId: current.serverId,
      sourceAgentId: current.sourceAgentId,
      selection: current.selection,
      source: current.source,
      language,
    });
  }, []);

  const handleWindowPointerMove = useCallback((event: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    const rect = dialogRef.current?.getBoundingClientRect();
    const size = rect ? { width: rect.width, height: rect.height } : panelSize();
    // The deltas are computed before the state update is scheduled: the updater must not read
    // the mutable drag record, which is advanced below and may run after React batches it.
    const deltaX = event.clientX - drag.lastX;
    const deltaY = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    setPosition((current) =>
      clampPanelPosition({ x: current.x + deltaX, y: current.y + deltaY }, size),
    );
  }, []);

  const endDrag = useCallback(
    (event: PointerEvent) => {
      if (dragRef.current?.pointerId !== event.pointerId) return;
      dragRef.current = null;
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    },
    [handleWindowPointerMove],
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
        lastX: event.clientX,
        lastY: event.clientY,
      };
      document.body.style.userSelect = "none";
      window.addEventListener("pointermove", handleWindowPointerMove);
      window.addEventListener("pointerup", endDrag);
      window.addEventListener("pointercancel", endDrag);
    },
    [endDrag, handleWindowPointerMove],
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
      emptyHistory: t("selectionActions.dialog.emptyHistory"),
      working: t("selectionActions.dialog.working"),
      failed: t("selectionActions.dialog.failed"),
      canceled: t("selectionActions.dialog.canceled"),
      languageZh: t("selectionActions.languageZh"),
      languageEn: t("selectionActions.languageEn"),
      languageZhEn: t("selectionActions.languageZhEn"),
    }),
    [t],
  );

  if (!open) return null;
  const viewingEntry = viewingEntryId
    ? (entries.find((entry) => entry.id === viewingEntryId) ?? null)
    : null;

  return createPortal(
    <ThemedExplainDialogPanel
      ref={dialogRef}
      labels={labels}
      pinned={pinned}
      historyOpen={historyOpen}
      viewingEntry={viewingEntry}
      entries={entries}
      active={active}
      position={position}
      onHeaderPointerDown={handleHeaderPointerDown}
      onTogglePin={handleTogglePin}
      onToggleHistory={handleToggleHistory}
      onClose={closeAll}
      onBack={handleBack}
      onOpenEntry={handleOpenEntry}
      onClearHistory={clearHistory}
      onLanguageChange={handleLanguageChange}
    />,
    document.body,
  );
}

interface ExplainDialogPanelProps {
  ref: RefObject<HTMLDivElement | null>;
  labels: ExplainDialogLabels;
  pinned: boolean;
  historyOpen: boolean;
  viewingEntry: ExplainHistoryEntry | null;
  entries: ExplainHistoryEntry[];
  active: ActiveExplain | null;
  position: PanelPosition;
  onHeaderPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onTogglePin(): void;
  onToggleHistory(): void;
  onClose(): void;
  onBack(): void;
  onOpenEntry(id: string): void;
  onClearHistory(): void;
  onLanguageChange(language: ExplainLanguage): void;
  theme: Theme;
}

function ExplainDialogPanel(props: ExplainDialogPanelProps) {
  const { theme, labels } = props;
  const frame = useMemo(() => panelFrame(theme, props.position), [props.position, theme]);
  const header = useMemo(() => headerBar(theme), [theme]);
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
          accessibilityLabel={labels.close}
          onPress={props.onClose}
          leftIcon={X}
        />
      </div>
      {renderPanelBody(props, theme)}
    </div>
  );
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

/** The quoted selection above the explanation, shared by the live view and history entries. */
function ExplainSelectionBlock(props: { selection: string }) {
  return (
    <View style={stylesheet.selectionBlock}>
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
    return (
      <AppearanceText style={stylesheet.danger}>
        {labels.failed}: {active.error}
      </AppearanceText>
    );
  }
  if (active.status === "canceled") {
    return <AppearanceText style={stylesheet.muted}>{labels.canceled}</AppearanceText>;
  }
  if (active.messages.length === 0) {
    return <AppearanceText style={stylesheet.muted}>{labels.working}</AppearanceText>;
  }
  return (
    <MarkdownRenderer
      text={activeExplanation(active)}
      streaming={active.status !== "done"}
      destinations="https"
    />
  );
}

function ExplainDialogLiveBody(props: {
  active: ActiveExplain;
  labels: ExplainDialogLabels;
  theme: Theme;
  onLanguageChange(language: ExplainLanguage): void;
}) {
  const { active, theme, labels } = props;
  const languageOptions = [
    { value: "zh-en" as const, label: labels.languageZhEn },
    { value: "zh" as const, label: labels.languageZh },
    { value: "en" as const, label: labels.languageEn },
  ];
  return (
    <div style={bodyScroll(theme)}>
      <View style={stylesheet.languageRow}>
        <SegmentedControl
          options={languageOptions}
          value={active.language}
          onValueChange={props.onLanguageChange}
          size="sm"
        />
      </View>
      <ExplainSelectionBlock selection={active.selection} />
      <ExplainLiveContent active={active} labels={props.labels} />
    </div>
  );
}

function ExplainDialogHistoryList(props: {
  entries: ExplainHistoryEntry[];
  labels: ExplainDialogLabels;
  theme: Theme;
  onOpenEntry(id: string): void;
  onClearHistory(): void;
}) {
  const { entries, labels, theme } = props;
  return (
    <div style={bodyScroll(theme)}>
      {entries.length === 0 ? (
        <AppearanceText style={stylesheet.muted}>{labels.emptyHistory}</AppearanceText>
      ) : (
        <View style={stylesheet.historyList}>
          {entries.map((entry) => (
            <ExplainHistoryRow key={entry.id} entry={entry} onOpen={props.onOpenEntry} />
          ))}
          <Button variant="ghost" size="sm" onPress={props.onClearHistory}>
            {labels.clearHistory}
          </Button>
        </View>
      )}
    </div>
  );
}

/** One history row: when and where it was explained, and the selection that was asked about. */
function ExplainHistoryRow(props: { entry: ExplainHistoryEntry; onOpen(id: string): void }) {
  const { entry, onOpen } = props;
  const openedAt = `${new Date(entry.createdAt).toLocaleString()} · ${entry.source}`;
  const handleOpen = useCallback(() => onOpen(entry.id), [entry.id, onOpen]);
  return (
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
  );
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

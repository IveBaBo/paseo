import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { History, MoreHorizontal, Sparkles, TextQuote } from "lucide-react-native";
import {
  MenuItem,
  MenuRoot,
  MenuSubTrigger,
  MenuSurface,
  useMenuContext,
} from "@/components/ui/menu";
import { useAppSettings } from "@/hooks/use-settings";
import type { Theme } from "@/styles/theme";
import { readSelectionInContainer, type SelectionCapture } from "./model";
import {
  FOREIGN_SELECTION_EVENT,
  type ForeignSelectionDetail,
  type ForeignSelectionRect,
} from "./foreign-selection";
import { useExplainStore } from "./explain-store";
import type { SelectionChatActions } from "./use-selection-chat-actions";

interface SelectionChatActionsSurfaceProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** The actions to offer on a selection; null when no chat can receive them. */
  actions: SelectionChatActions | null;
  /** Where the selection came from, named in the explain request. */
  sourceLabel: string;
}

/**
 * How long the selection has to rest after the mouse lifts before the toolbar appears: a quick
 * select-and-copy (Cmd+C) or a drag passing through never sees it.
 */
const MENU_OPEN_DELAY_MS = 200;

/**
 * Offers the chat actions on a text selection: a small menu of Explain, Quote and an overflow row
 * floats beside a non-empty selection made with the mouse inside this surface. It is an ordinary
 * anchored popover from the menu system — measured width, flip, keyboard focus, Escape and
 * outside-click dismissal all come from there — opened ~200ms after the mouseup so a selection
 * made only to copy is never interrupted. Scrolling no longer dismisses it: the menu re-anchors
 * to the selection and closes only once the selection itself is gone or has left the viewport.
 *
 * A selection made inside a sandboxed preview frame reaches this surface as a
 * {@link FOREIGN_SELECTION_EVENT} bubbling from the frame (see foreign-selection.ts) and is offered
 * the same toolbar with the same delay, settings gate and re-anchoring.
 */
export function SelectionChatActionsSurface({
  children,
  style,
  actions,
  sourceLabel,
}: SelectionChatActionsSurfaceProps) {
  const { settings } = useAppSettings();
  return (
    <MenuRoot compactMode="popover">
      <SelectionActionsMenuSurface
        style={style}
        actions={actions}
        sourceLabel={sourceLabel}
        enabled={settings.selectionToolbarEnabled}
      >
        {children}
      </SelectionActionsMenuSurface>
    </MenuRoot>
  );
}

function SelectionActionsMenuSurface({
  children,
  style,
  actions,
  sourceLabel,
  enabled,
}: SelectionChatActionsSurfaceProps & { enabled: boolean }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  /** The selection's range, kept so the menu can re-anchor while its content scrolls under it. */
  const rangeRef = useRef<Range | null>(null);
  /** The foreign selection's live anchor, when the open menu belongs to one (see foreign-selection.ts). */
  const foreignAnchorRef = useRef<(() => ForeignSelectionRect | null) | null>(null);
  const captureRef = useRef<SelectionCapture | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menu = useMenuContext("SelectionActionsMenuSurface");
  const { setOpen, setAnchorRect } = menu;
  const { t } = useTranslation();

  const cancelTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Pressing a menu row collapses the DOM selection as a side effect of the click; that collapse
  // is the menu being used, not the selection being given up, so it must not stand the menu down.
  // The same listener snapshots the selection as each press begins, so a mouseup can tell a
  // selection the press just made from an old one the press merely failed to clear.
  const pressInMenuRef = useRef(false);
  const selectionAtPressRef = useRef<SelectionSnapshot>(null);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      pressInMenuRef.current =
        event.target instanceof Element &&
        event.target.closest('[data-menu-surface="true"]') !== null;
      selectionAtPressRef.current = readSelectionSnapshot();
    };
    const onPointerUp = () => {
      // The browser collapses the selection as the click's own default action, after pointerup;
      // the guard must outlive the press by one task to cover that collapse.
      setTimeout(() => {
        pressInMenuRef.current = false;
      }, 0);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
    };
  }, []);

  useEffect(() => cancelTimer, [cancelTimer]);

  const openMenuForSelection = useCallback(() => {
    const capture = readSelectionInContainer(containerRef.current);
    if (!capture) return;
    captureRef.current = capture;
    rangeRef.current = window.getSelection()?.getRangeAt(0).cloneRange() ?? null;
    foreignAnchorRef.current = null;
    setAnchorRect({
      x: capture.rect.left,
      y: capture.rect.top,
      width: capture.rect.width,
      height: capture.rect.height,
    });
    setOpen(true);
  }, [setAnchorRect, setOpen]);

  const openMenuForForeignSelection = useCallback(
    (detail: ForeignSelectionDetail) => {
      const rect = detail.anchor?.() ?? null;
      // The selection was released, or scrolled out of the viewport entirely: stand down.
      if (!rectHolds(rect)) {
        setOpen(false);
        return;
      }
      captureRef.current = {
        text: detail.capture!.text,
        rect: {
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          bottom: rect.top + rect.height,
        },
      };
      rangeRef.current = null;
      foreignAnchorRef.current = detail.anchor ?? null;
      setAnchorRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
      setOpen(true);
    },
    [setAnchorRect, setOpen],
  );

  // A selection relayed from a sandboxed frame: cleared stands everything down, a fresh capture is
  // gated by the same anti-nuisance delay as a mouse selection, and a capture arriving while the
  // menu is already open re-anchors it — that is the frame reporting its own scroll.
  const handleForeignSelection = useCallback(
    (detail: ForeignSelectionDetail) => {
      if (!detail.capture || !detail.anchor) {
        captureRef.current = null;
        foreignAnchorRef.current = null;
        if (pressInMenuRef.current) return;
        cancelTimer();
        setOpen(false);
        return;
      }
      if (menu.open) {
        openMenuForForeignSelection(detail);
        return;
      }
      cancelTimer();
      if (!enabled || !actions) return;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        openMenuForForeignSelection(detail);
      }, MENU_OPEN_DELAY_MS);
    },
    [actions, cancelTimer, enabled, menu.open, openMenuForForeignSelection, setOpen],
  );

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const onForeignSelection = (event: Event) => {
      const { detail } = event as CustomEvent<ForeignSelectionDetail>;
      if (detail) handleForeignSelection(detail);
    };
    element.addEventListener(FOREIGN_SELECTION_EVENT, onForeignSelection);
    return () => element.removeEventListener(FOREIGN_SELECTION_EVENT, onForeignSelection);
  }, [handleForeignSelection]);

  const handleMouseUp = useCallback(() => {
    cancelTimer();
    if (!enabled || !actions) return;
    // Only a press that ends with a selection it did not begin with is a selection being made.
    // A click on unselectable chrome leaves an old selection exactly as it was; that mouseup
    // re-arming the timer is the toolbar coming back after the user just clicked it away.
    if (sameSelection(selectionAtPressRef.current, readSelectionSnapshot())) return;
    // The delay is the anti-nuisance gate: the selection is re-read when it fires, so a selection
    // that was released in the meantime never opens anything.
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      openMenuForSelection();
    }, MENU_OPEN_DELAY_MS);
  }, [actions, cancelTimer, enabled, openMenuForSelection]);

  // A press outside the menu is the user moving on, and it stands the toolbar down the moment it
  // lands, like any native popover. Waiting for the selection to go is not enough on its own: a
  // click on unselectable chrome never collapses the selection, so no selectionchange ever
  // arrives to close on, and while a selection lives the backdrop's own press responder can
  // swallow the click instead of dismissing.
  useEffect(() => {
    if (!menu.open) return;
    const onOutsidePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('[data-menu-surface="true"]') !== null
      ) {
        return;
      }
      cancelTimer();
      setOpen(false);
    };
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => window.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [menu.open, cancelTimer, setOpen]);

  // A collapsed selection (typing, clearing) stands the pending opening and the open menu down —
  // unless the collapse is the side effect of pressing one of the menu's own rows.
  useEffect(() => {
    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) {
        if (pressInMenuRef.current) return;
        cancelTimer();
        setOpen(false);
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [cancelTimer, setOpen]);

  // Scrolling re-anchors the open menu to where its selection now sits; it closes only when the
  // selection has left the viewport entirely or has been released. A foreign selection has no Range
  // to read, so its anchor closure stands in for one.
  useEffect(() => {
    if (!menu.open) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect =
          rangeRef.current?.getBoundingClientRect() ?? foreignAnchorRef.current?.() ?? null;
        if (!rectHolds(rect)) {
          setOpen(false);
          return;
        }
        setAnchorRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
      });
    };
    window.addEventListener("scroll", onScroll, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu.open, setAnchorRect, setOpen]);

  const runAction = useCallback(
    (action: "explain" | "quote") => {
      const capture = captureRef.current;
      if (!actions || !capture) return;
      window.getSelection()?.removeAllRanges();
      if (action === "explain") void actions.explain(capture.text, sourceLabel);
      else actions.quote(capture.text);
    },
    [actions, sourceLabel],
  );

  const handleExplain = useCallback(() => runAction("explain"), [runAction]);
  const handleQuote = useCallback(() => runAction("quote"), [runAction]);
  // History needs neither the selection nor a chat target; it lives behind the overflow row
  // because the panel's header already carries a history entry point.
  const handleOpenHistory = useCallback(() => {
    useExplainStore.getState().openStandaloneHistory();
  }, []);

  const labels = useMemo(
    () => ({
      explain: t("selectionActions.explain"),
      quote: t("selectionActions.quote"),
      more: t("selectionActions.more"),
      history: t("selectionActions.dialog.history"),
    }),
    [t],
  );
  const pages = useMemo(
    () => [
      {
        id: "history",
        title: labels.history,
        content: (
          <MenuItem
            leading={HISTORY_ROW_ICON}
            onSelect={handleOpenHistory}
            testID="selection-actions-history"
          >
            {labels.history}
          </MenuItem>
        ),
      },
    ],
    [handleOpenHistory, labels.history],
  );

  return (
    <div ref={containerRef} style={DISPLAY_CONTENTS} onMouseUp={handleMouseUp}>
      <View style={style}>{children}</View>
      <MenuSurface
        side="top"
        align="center"
        minWidth={200}
        testID="selection-actions-menu"
        pages={pages}
      >
        <MenuItem
          testID="selection-actions-explain"
          leading={EXPLAIN_ROW_ICON}
          onSelect={handleExplain}
        >
          {labels.explain}
        </MenuItem>
        <MenuItem testID="selection-actions-quote" leading={QUOTE_ROW_ICON} onSelect={handleQuote}>
          {labels.quote}
        </MenuItem>
        <MenuSubTrigger id="history" testID="selection-actions-more" leading={MORE_ROW_ICON}>
          {labels.more}
        </MenuSubTrigger>
      </MenuSurface>
    </div>
  );
}

const DISPLAY_CONTENTS = { display: "contents" } as const;

/**
 * The DOM selection as one press found it — identified by its endpoints, not its text, so
 * re-selecting the same words elsewhere still counts as a change. Null when there was no
 * selection or only a caret.
 */
type SelectionSnapshot = {
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
} | null;

function readSelectionSnapshot(): SelectionSnapshot {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  return {
    anchorNode: selection.anchorNode,
    anchorOffset: selection.anchorOffset,
    focusNode: selection.focusNode,
    focusOffset: selection.focusOffset,
  };
}

function sameSelection(a: SelectionSnapshot, b: SelectionSnapshot): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.anchorNode === b.anchorNode &&
    a.anchorOffset === b.anchorOffset &&
    a.focusNode === b.focusNode &&
    a.focusOffset === b.focusOffset
  );
}

/** Whether an anchor rect (a DOMRect or a foreign relay) still holds a selection worth anchoring to. */
function rectHolds(
  rect: { top: number; left: number; width: number; height: number } | null,
): rect is { top: number; left: number; width: number; height: number } {
  return (
    rect !== null &&
    !(rect.width === 0 && rect.height === 0) &&
    rect.top + rect.height >= 0 &&
    rect.top <= window.innerHeight &&
    rect.left + rect.width >= 0 &&
    rect.left <= window.innerWidth
  );
}

const ThemedSparkles = withUnistyles(Sparkles);
const ThemedTextQuote = withUnistyles(TextQuote);
const ThemedMoreHorizontal = withUnistyles(MoreHorizontal);
const ThemedHistory = withUnistyles(History);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/** Row icons as stable elements: memoized components take them as props without re-rendering. */
const EXPLAIN_ROW_ICON = <ThemedSparkles size={16} uniProps={mutedIconMapping} />;
const QUOTE_ROW_ICON = <ThemedTextQuote size={16} uniProps={mutedIconMapping} />;
const MORE_ROW_ICON = <ThemedMoreHorizontal size={16} uniProps={mutedIconMapping} />;
const HISTORY_ROW_ICON = <ThemedHistory size={16} uniProps={mutedIconMapping} />;

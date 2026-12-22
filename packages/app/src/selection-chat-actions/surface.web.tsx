import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { Theme } from "@/styles/theme";
import { readSelectionInContainer } from "./model";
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

const DISPLAY_CONTENTS: CSSProperties = { display: "contents" };
/** Estimated, not measured: it only decides whether the menu fits above the selection. */
const MENU_HEIGHT = 44;
/** Half the menu's estimated width, to keep the centered menu inside the viewport. */
const MENU_HALF_WIDTH = 130;
const MENU_GAP = 6;
const VIEWPORT_MARGIN = 8;
const MENU_BORDER_WIDTH_PX = 1;
const MENU_Z_INDEX = 1000;

/**
 * Offers the chat actions on a text selection: a small menu of Explain, Quote and History buttons
 * floats beside a non-empty selection made with the mouse inside this surface. It never takes focus
 * and never edits the surface it floats over — the buttons swallow their own mousedown, so the
 * selection and an editor's state survive until the action has read them. Esc, a click elsewhere,
 * a scroll, or the selection collapsing (typing, clearing) dismisses it.
 */
export function SelectionChatActionsSurface({
  children,
  style,
  actions,
  sourceLabel,
}: SelectionChatActionsSurfaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    text: string;
  } | null>(null);
  const { t } = useTranslation();
  const closeMenu = useCallback(() => setMenu(null), []);

  const handleMouseUp = useCallback(() => {
    if (!actions) return;
    const capture = readSelectionInContainer(containerRef.current);
    if (!capture) {
      setMenu(null);
      return;
    }
    const x = Math.min(
      Math.max(capture.rect.left + capture.rect.width / 2, MENU_HALF_WIDTH),
      window.innerWidth - MENU_HALF_WIDTH,
    );
    const y =
      capture.rect.top >= MENU_HEIGHT + VIEWPORT_MARGIN
        ? capture.rect.top - MENU_HEIGHT - MENU_GAP
        : capture.rect.bottom + MENU_GAP;
    setMenu({ x, y, text: capture.text });
  }, [actions]);

  useEffect(() => {
    if (!menu) return;
    const onDocumentMouseDown = (event: MouseEvent) => {
      // The portal lives outside the container, so containment is checked against the menu itself.
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      closeMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) closeMenu();
    };
    // The menu is positioned in the viewport; any scroll moves the selection under it.
    const onScroll = () => closeMenu();
    document.addEventListener("mousedown", onDocumentMouseDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDocumentMouseDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [closeMenu, menu]);

  const runAction = useCallback(
    (action: "explain" | "quote") => {
      if (!actions || !menu) return;
      const { text } = menu;
      closeMenu();
      window.getSelection()?.removeAllRanges();
      if (action === "explain") void actions.explain(text, sourceLabel);
      else actions.quote(text);
    },
    [actions, closeMenu, menu, sourceLabel],
  );

  const handleExplain = useCallback(() => runAction("explain"), [runAction]);
  const handleQuote = useCallback(() => runAction("quote"), [runAction]);
  // History needs neither the selection nor a chat target, but it lives in the menu so the three
  // selection actions stay in one place; the panel opens on the history list.
  const handleOpenHistory = useCallback(() => {
    closeMenu();
    useExplainStore.getState().openStandaloneHistory();
  }, [closeMenu]);

  return (
    <div ref={containerRef} style={DISPLAY_CONTENTS} onMouseUp={handleMouseUp}>
      <View style={style}>{children}</View>
      {menu
        ? createPortal(
            <SelectionMenuWithTheme
              ref={menuRef}
              top={menu.y}
              left={menu.x}
              explainLabel={t("selectionActions.explain")}
              quoteLabel={t("selectionActions.quote")}
              historyLabel={t("selectionActions.dialog.history")}
              onExplain={handleExplain}
              onQuote={handleQuote}
              onOpenHistory={handleOpenHistory}
            />,
            document.body,
          )
        : null}
    </div>
  );
}

interface SelectionMenuProps {
  ref: RefObject<HTMLDivElement | null>;
  top: number;
  left: number;
  explainLabel: string;
  quoteLabel: string;
  historyLabel: string;
  onExplain(): void;
  onQuote(): void;
  onOpenHistory(): void;
  theme: Theme;
}

/** The shadow token as the CSS property the plain DOM node needs. */
function webBoxShadow(shadow: Theme["shadow"]["md"]): string {
  return `${shadow.shadowOffset.width}px ${shadow.shadowOffset.height}px ${shadow.shadowRadius}px ${shadow.shadowColor}`;
}

/** Swallow the mousedown so the click keeps the selection and an editor's focus. */
const keepSelection = (event: ReactMouseEvent) => event.preventDefault();

/**
 * A plain DOM node rather than a React Native View: `position: fixed` is not part of the React
 * Native style vocabulary, and the menu lives in a portal at the document root anyway.
 */
function SelectionMenu({
  ref,
  top,
  left,
  explainLabel,
  quoteLabel,
  historyLabel,
  onExplain,
  onQuote,
  onOpenHistory,
  theme,
}: SelectionMenuProps) {
  const frame = useMemo<CSSProperties>(
    () => ({
      position: "fixed",
      top,
      left,
      transform: `translateX(-${MENU_HALF_WIDTH}px)`,
      display: "flex",
      flexDirection: "row",
      gap: theme.spacing[1],
      padding: theme.spacing[1],
      backgroundColor: theme.colors.surface1,
      border: `${MENU_BORDER_WIDTH_PX}px solid ${theme.colors.borderAccent}`,
      borderRadius: theme.borderRadius.lg,
      boxShadow: webBoxShadow(theme.shadow.md),
      zIndex: MENU_Z_INDEX,
    }),
    [left, theme, top],
  );
  return (
    <div ref={ref} style={frame} role="menu">
      <div onMouseDown={keepSelection}>
        <Button variant="secondary" size="sm" onPress={onExplain}>
          {explainLabel}
        </Button>
      </div>
      <div onMouseDown={keepSelection}>
        <Button variant="secondary" size="sm" onPress={onQuote}>
          {quoteLabel}
        </Button>
      </div>
      <div onMouseDown={keepSelection}>
        <Button variant="secondary" size="sm" onPress={onOpenHistory}>
          {historyLabel}
        </Button>
      </div>
    </div>
  );
}

const SelectionMenuWithTheme = withUnistyles(SelectionMenu, (theme: Theme) => ({
  theme,
}));

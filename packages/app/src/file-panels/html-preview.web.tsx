import { useEffect, useMemo, useRef } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { isElectronRuntime } from "@/desktop/host";
import {
  parsePreviewSelectionMessage,
  previewSelectionBridgeHead,
  type RelayedPreviewSelection,
} from "./html-preview-selection-bridge";
import {
  FOREIGN_SELECTION_EVENT,
  type ForeignSelectionDetail,
  type ForeignSelectionRect,
} from "@/selection-chat-actions/foreign-selection";
import { withPreviewCsp } from "./html-preview-csp";

// `allow-scripts` alone: the file gets an opaque origin, so a plan page can run
// its own scripts (Excalidraw, charts) but cannot reach the Paseo app's DOM,
// cookies, or storage, and cannot navigate the top window. Agent-written HTML is
// not trusted markup. No popup tokens — a preview is a viewer, not a browser, and
// escaping the sandbox to open one buys nothing for reading a local plan. The same
// isolation means storage APIs throw inside the frame; pages that want to persist
// state have to export.
//
// A sandboxed frame may still navigate *itself*, and nothing in CSP stops that
// (see html-preview-csp.ts). That is the one hole left on web, it is bounded to
// the page's own contents, and it is documented in SECURITY.md rather than papered
// over with a directive browsers ignore.
const SANDBOX = "allow-scripts";

// Electron rejects iframe navigations above 2 MiB of encoded URL bytes.
const MAX_DESKTOP_PREVIEW_URL_LENGTH = 2 * 1024 * 1024;

const iframeStyle = {
  flex: 1,
  minHeight: 0,
  border: "none",
  backgroundColor: "white",
} as const;

const styles = StyleSheet.create((theme) => ({
  status: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  statusText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));

export function FileHtmlPreview({ html, testID }: { html: string; testID?: string }) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  /** The frame's last relayed selection, in the frame's own viewport; the anchor reads it live. */
  const relayedSelectionRef = useRef<RelayedPreviewSelection | null>(null);
  // A document URL lets the browser resolve fragment links within the preview.
  // srcDoc would inherit the app URL and navigate the frame back into Paseo.
  const source = useMemo(
    () =>
      `data:text/html;charset=utf-8,${encodeURIComponent(
        withPreviewCsp(html, { head: previewSelectionBridgeHead }),
      )}`,
    [html],
  );

  // The frame's selection, relayed to the enclosing SelectionChatActionsSurface. Only messages
  // from this exact frame are read (event.source; every data: document serializes its opaque
  // origin to "null", so the origin string distinguishes nothing further), and the payload is
  // parsed as our protocol before use — the frame's document is agent-written HTML. Coordinates
  // arrive in the frame's viewport and are offset by the frame's own box to land in the host's.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow || event.origin !== "null") return;
      const message = parsePreviewSelectionMessage(event.data);
      if (!message) return;
      relayedSelectionRef.current = message.capture;
      const hostRect = (): ForeignSelectionRect | null => {
        const relayed = relayedSelectionRef.current;
        if (!relayed || !frame.isConnected) return null;
        const box = frame.getBoundingClientRect();
        return {
          top: relayed.top + box.top,
          left: relayed.left + box.left,
          width: relayed.width,
          height: relayed.height,
        };
      };
      const detail: ForeignSelectionDetail = message.capture
        ? { capture: { text: message.capture.text, rect: hostRect()! }, anchor: hostRect }
        : { capture: null, anchor: null };
      frame.dispatchEvent(
        new CustomEvent<ForeignSelectionDetail>(FOREIGN_SELECTION_EVENT, { bubbles: true, detail }),
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (source.length > MAX_DESKTOP_PREVIEW_URL_LENGTH && isElectronRuntime()) {
    return (
      <View role="status" style={styles.status}>
        <Text style={styles.statusText}>{t("panels.file.tooLargeToDisplay")}</Text>
      </View>
    );
  }
  return (
    // Each document loads in a new frame. The Source view keeps this preview mounted and hidden,
    // and it gets a changed document in the same render that shows it again. Chromium can leave a
    // reused frame blank when it navigates at that moment.
    <iframe
      key={source}
      ref={iframeRef}
      data-testid={testID}
      title={t("panels.file.filePanels.builtin.html")}
      src={source}
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      style={iframeStyle}
    />
  );
}

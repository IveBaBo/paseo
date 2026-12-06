import { useEffect, useMemo, useRef } from "react";
import { commandsCtx, defaultValueCtx, Editor, rootCtx } from "@milkdown/core";
import { history } from "@milkdown/plugin-history";
import { listener, listenerCtx } from "@milkdown/plugin-listener";
import {
  commonmark,
  createCodeBlockCommand,
  toggleLinkCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
} from "@milkdown/preset-commonmark";
import { gfm, insertTableCommand } from "@milkdown/preset-gfm";
import { Milkdown, MilkdownProvider, useEditor } from "@milkdown/react";
import { $useKeymap, replaceAll } from "@milkdown/utils";
import { withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import type { TextFilePreviewProps } from "@/file-panels/source/panel";
import { MarkdownReadonlyPreview } from "./readonly";

const FRAME_STYLE = { flex: 1, minHeight: 0, display: "flex" } as const;

const TABLE_ROWS = 3;
const TABLE_COLS = 3;
const LINK_HREF_PLACEHOLDER = "";

/**
 * Typora-style shortcuts over the preset commands. Undo/redo and Bold/Italic/`InlineCode` come
 * from the history plugin and the presets' own defaults (Mod-z, Shift-Mod-z, Mod-y, Mod-b,
 * Mod-i, Mod-e); Underline (Typora Cmd+U) has no Markdown syntax and stays unbound.
 */
const typoraKeymap = $useKeymap("typoraKeymap", {
  Link: {
    shortcuts: "Mod-k",
    command: (ctx) => () =>
      ctx.get(commandsCtx).call(toggleLinkCommand.key, { href: LINK_HREF_PLACEHOLDER }),
  },
  H1: {
    shortcuts: "Mod-1",
    command: (ctx) => () => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 1),
  },
  H2: {
    shortcuts: "Mod-2",
    command: (ctx) => () => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 2),
  },
  H3: {
    shortcuts: "Mod-3",
    command: (ctx) => () => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 3),
  },
  H4: {
    shortcuts: "Mod-4",
    command: (ctx) => () => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 4),
  },
  H5: {
    shortcuts: "Mod-5",
    command: (ctx) => () => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 5),
  },
  H6: {
    shortcuts: "Mod-6",
    command: (ctx) => () => ctx.get(commandsCtx).call(wrapInHeadingCommand.key, 6),
  },
  Body: {
    shortcuts: "Mod-0",
    command: (ctx) => () => ctx.get(commandsCtx).call(turnIntoTextCommand.key),
  },
  CodeBlock: {
    shortcuts: "Shift-Mod-k",
    command: (ctx) => () => ctx.get(commandsCtx).call(createCodeBlockCommand.key),
  },
  Blockquote: {
    shortcuts: "Shift-Mod-q",
    command: (ctx) => () => ctx.get(commandsCtx).call(wrapInBlockquoteCommand.key),
  },
  BulletList: {
    shortcuts: "Shift-Mod-l",
    command: (ctx) => () => ctx.get(commandsCtx).call(wrapInBulletListCommand.key),
  },
  Table: {
    shortcuts: "Mod-t",
    command: (ctx) => () =>
      ctx.get(commandsCtx).call(insertTableCommand.key, { row: TABLE_ROWS, col: TABLE_COLS }),
  },
});

// The bare typographic floor the editor needs to read as a document; colors and spacing come from
// the theme, these are the prose conventions a rendered document implies.
const BODY_LINE_HEIGHT = 1.6;
const HEADING_LINE_HEIGHT = 1.3;
const PARAGRAPH_GAP_EM = 0.75;
const HEADING_TOP_EM = 1.2;
const HEADING_BOTTOM_EM = 0.4;
const H1_SCALE = 1.6;
const H2_SCALE = 1.35;
const H3_SCALE = 1.15;
const HAIRLINE_PX = 1;
const CODE_RADIUS_PX = 4;
const CODE_PAD_Y_EM = 0.15;
const CODE_PAD_X_EM = 0.35;
const BLOCKQUOTE_BAR_PX = 3;
const IMAGE_MAX_WIDTH_PCT = 100;

/**
 * The Markdown panel's Preview on web: the rendered document, editable in place when the panel
 * passes `onEdit` (the editable file path), and readonly otherwise. Edits serialize back to
 * Markdown into the model's buffer, so the same debounced autosave, conflict handling and Source
 * view serve both surfaces.
 */
export function MarkdownSurface({ onEdit, ...rest }: TextFilePreviewProps) {
  if (!onEdit) return <MarkdownReadonlyPreview {...rest} />;
  return (
    <MilkdownProvider>
      <WysiwygMarkdown value={rest.text} onChange={onEdit} />
    </MilkdownProvider>
  );
}

/**
 * A Milkdown editor whose document is the panel's buffer text. `markdownUpdated` emits every
 * document change as Markdown into the model; a `value` that differs from what the editor last
 * emitted (a reload, a resolved conflict, or an edit made in Source) replaces the document, while
 * the editor's own round trip is ignored.
 */
function WysiwygMarkdown({ value, onChange }: { value: string; onChange(text: string): void }) {
  const initial = useRef(value);
  const lastEmitted = useRef(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const { get, loading } = useEditor((root) =>
    Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, initial.current);
        ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
          if (markdown === lastEmitted.current) return;
          lastEmitted.current = markdown;
          onChangeRef.current(markdown);
        });
      })
      .use(commonmark)
      .use(gfm)
      .use(listener)
      .use(history)
      .use(typoraKeymap),
  );

  useEffect(() => {
    if (loading) return;
    if (value === lastEmitted.current) return;
    lastEmitted.current = value;
    // flush=true replaces the whole editor state, so an external change (a reload, a conflict
    // resolved, an edit made in Source) never lands on the undo stack.
    get()?.action(replaceAll(value, true));
  }, [value, loading, get]);

  return (
    <div data-testid="markdown-wysiwyg" style={FRAME_STYLE}>
      <ThemedStyleTag />
      <Milkdown />
    </div>
  );
}

/** The editor's stylesheet, themed through Unistyles' prop mapping rather than a render hook. */
function StyleTag({ theme }: { theme: Theme }) {
  const html = useMemo(() => ({ __html: wysiwygCss(theme) }), [theme]);
  return <style dangerouslySetInnerHTML={html} />;
}
const ThemedStyleTag = withUnistyles(StyleTag, (theme: Theme) => ({ theme }));

function wysiwygCss(theme: Theme) {
  const root = `[data-testid="markdown-wysiwyg"]`;
  return `
/* Milkdown mounts through two wrapper divs (an outer [data-milkdown-root], an inner .milkdown);
 * both must pass the flex height chain down, or the editor grows past the panel instead of
 * scrolling inside it. */
${root} [data-milkdown-root],
${root} .milkdown {
  flex: 1;
  min-height: 0;
  display: flex;
}
${root} .ProseMirror {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  outline: none;
  padding: ${theme.spacing[4]}px ${theme.spacing[6]}px;
  color: ${theme.colors.foreground};
  font-family: ${theme.fontFamily.ui};
  font-size: ${theme.fontSize.base}px;
  line-height: ${BODY_LINE_HEIGHT};
  caret-color: ${theme.colors.foreground};
}
${root} .ProseMirror > * + * { margin-top: ${PARAGRAPH_GAP_EM}em; }
${root} h1, ${root} h2, ${root} h3 {
  line-height: ${HEADING_LINE_HEIGHT};
  margin: ${HEADING_TOP_EM}em 0 ${HEADING_BOTTOM_EM}em;
}
${root} h1 { font-size: ${H1_SCALE}em; }
${root} h2 { font-size: ${H2_SCALE}em; }
${root} h3 { font-size: ${H3_SCALE}em; }
${root} a { color: ${theme.colors.accent}; }
${root} code {
  font-family: ${theme.fontFamily.mono};
  font-size: ${theme.fontSize.code}px;
  background: ${theme.colors.surface2};
  border-radius: ${CODE_RADIUS_PX}px;
  padding: ${CODE_PAD_Y_EM}em ${CODE_PAD_X_EM}em;
}
${root} pre {
  background: ${theme.colors.surface2};
  border: ${HAIRLINE_PX}px solid ${theme.colors.border};
  border-radius: ${theme.borderRadius.md}px;
  padding: ${theme.spacing[3]}px ${theme.spacing[4]}px;
  overflow-x: auto;
}
${root} pre code { background: none; padding: 0; }
${root} blockquote {
  border-left: ${BLOCKQUOTE_BAR_PX}px solid ${theme.colors.border};
  padding-left: ${theme.spacing[4]}px;
  color: ${theme.colors.foregroundMuted};
}
${root} img { max-width: ${IMAGE_MAX_WIDTH_PCT}%; }
${root} table { border-collapse: collapse; }
${root} th, ${root} td {
  border: ${HAIRLINE_PX}px solid ${theme.colors.border};
  padding: ${theme.spacing[2]}px ${theme.spacing[3]}px;
}
${root} hr { border: none; border-top: ${HAIRLINE_PX}px solid ${theme.colors.border}; }
`;
}

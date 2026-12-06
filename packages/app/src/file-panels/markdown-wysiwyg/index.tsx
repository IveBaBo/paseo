import type { TextFilePreviewProps } from "@/file-panels/source/panel";
import { MarkdownReadonlyPreview } from "./readonly";

/**
 * The Markdown panel's Preview on native: the readonly rendering. Source editing is web-only, so
 * the editable surface never mounts here.
 */
export function MarkdownSurface(props: TextFilePreviewProps) {
  return <MarkdownReadonlyPreview {...props} />;
}

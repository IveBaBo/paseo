import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useWorkspace } from "@getpaseo/plugin/client";
import { useSessionStore } from "@/stores/session-store";
import { FilePanelLoading } from "@/file-panels/loading";
import { FileMarkdownPreview } from "@/file-panels/markdown-preview";
import type { TextFilePreviewProps } from "@/file-panels/source/panel";

/** Shows Loading until the rendered Markdown has laid out once; later edits keep the content. */
export function MarkdownReadonlyPreview({ text, params, workspaceId, host }: TextFilePreviewProps) {
  const client = useSessionStore((state) => state.sessions[host.id]?.client ?? null);
  const workspaceRoot = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const [rendered, setRendered] = useState(false);
  const handleLayout = useCallback(() => setRendered(true), []);
  return (
    <View style={styles.container}>
      <ScrollView style={styles.container} showsVerticalScrollIndicator>
        <View onLayout={handleLayout}>
          <FileMarkdownPreview
            source={text}
            filePath={params.path}
            workspaceRoot={workspaceRoot ?? ""}
            client={client}
            serverId={host.id}
          />
        </View>
      </ScrollView>
      {rendered ? null : <FilePanelLoading />}
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  container: { flex: 1, minHeight: 0 },
}));

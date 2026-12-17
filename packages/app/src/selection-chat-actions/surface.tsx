import type { ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import type { SelectionChatActions } from "./use-selection-chat-actions";

export interface SelectionChatActionsSurfaceProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Unused on native; the platform's own text selection menu serves its surfaces. */
  actions: SelectionChatActions | null;
  /** Unused on native, paired with `actions`. */
  sourceLabel: string;
}

/**
 * The chat selection actions are a web affordance; native keeps the platform's own text selection
 * menu, so the surface is a plain container there.
 */
export function SelectionChatActionsSurface({ children, style }: SelectionChatActionsSurfaceProps) {
  return <View style={style}>{children}</View>;
}

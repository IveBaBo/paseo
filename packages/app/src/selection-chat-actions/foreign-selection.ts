/**
 * The contract for selections made outside the app's own DOM — today, inside a sandboxed preview
 * frame — to reach a SelectionChatActionsSurface. The component that owns the foreign document
 * (an iframe) listens for its postMessages, converts what it hears into host viewport
 * coordinates, and dispatches this event on the frame element; the event bubbles to the surface,
 * which offers the same toolbar as for a native selection.
 */

/** Bubbles from the foreign element (the iframe) up to the enclosing surface. */
export const FOREIGN_SELECTION_EVENT = "paseo:foreign-selection";

/** A rectangle positioned in the host page's viewport. */
export interface ForeignSelectionRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface ForeignSelectionDetail {
  /**
   * The relayed selection in host viewport coordinates, or null to stand the toolbar down: the
   * foreign selection was cleared, or grew past the size cap.
   */
  capture: { text: string; rect: ForeignSelectionRect } | null;
  /**
   * Re-reads the selection's rect in host viewport coordinates on demand, so the surface can
   * re-anchor while either page scrolls; null once the selection is gone.
   */
  anchor: (() => ForeignSelectionRect | null) | null;
}

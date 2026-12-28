import { createSignal } from "solid-js";
import type { Tab } from "../state/layout";

const TYPE = "application/x-pastai-tab";

/** Native drag and drop hides its data until the drop, so the tab is kept here. */
const [draggedTab, setDraggedTab] = createSignal<Tab>();
export { draggedTab };

export function startTabDrag(event: DragEvent, tab: Tab): void {
  event.dataTransfer!.effectAllowed = "move";
  event.dataTransfer!.setData(TYPE, tab.sessionId);
  setDraggedTab({ hostId: tab.hostId, sessionId: tab.sessionId });
}

/** To call on a drop as well: a tab that moved to another pane gets no dragend. */
export function endTabDrag(): void {
  setDraggedTab(undefined);
}

/** The tab this drag carries; undefined for a file or text. */
export const tabOfDrag = (event: DragEvent): Tab | undefined =>
  event.dataTransfer?.types.includes(TYPE) ? draggedTab() : undefined;

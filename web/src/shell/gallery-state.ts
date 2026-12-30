import { createSignal } from "solid-js";
import type { Shot } from "../session/transcript/images";
import type { Session } from "../state/host";

export interface GalleryState {
  session: Session;
  /** The image that shows first; the newest one without it. */
  from?: Shot;
}

/** The session whose images are open. */
export const [gallery, setGallery] = createSignal<GalleryState>();

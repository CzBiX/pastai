import { For, Show } from "solid-js";
import { MaxUpload } from "../../protocol.gen";
import type { Attachment, Sending, Session } from "../../state/host";
import { showToast } from "../../state/toast";
import { Spinner } from "../../ui/spinner";

/** Formats models read. Naming them also makes iOS convert HEIC photos. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export function addImages(session: Session, files: Iterable<File>): void {
  const added: Attachment[] = [];
  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type))
      showToast("warning", `Only PNG, JPEG, WebP and GIF images are supported: ${file.name}`);
    else if (file.size > MaxUpload)
      showToast("warning", `Images can be at most ${MaxUpload / 1024 / 1024} MB: ${file.name}`);
    else added.push({ file, name: file.name, url: URL.createObjectURL(file) });
  }
  if (added.length > 0) session.setAttachments([...session.attachments(), ...added]);
}

export const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes("Files") === true;

// A file dropped beside the composer would replace the page.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, event => {
    if (event.defaultPrevented || !hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "none";
  });
}

export function Attachments(props: { session: Session }) {
  const uploading = (): Sending | undefined => {
    const sending = props.session.sending();
    return sending && sending.uploaded < sending.images ? sending : undefined;
  };
  const remove = (attachment: Attachment) => {
    props.session.setAttachments(props.session.attachments().filter(other => other !== attachment));
    URL.revokeObjectURL(attachment.url);
  };
  return (
    <>
      <Show when={uploading()}>
        {upload => (
          <p class="flex items-center gap-2 px-3 pt-2.5 text-xs text-muted" role="status">
            <Spinner />
            Uploading image {upload().uploaded + 1}/{upload().images}
          </p>
        )}
      </Show>
      <Show when={props.session.attachments().length > 0}>
        <ul class="flex shrink-0 gap-2 overflow-x-auto px-3 pt-3" aria-label="Images">
          <For each={props.session.attachments()}>
            {attachment => (
              <li class="relative shrink-0">
                <img
                  src={attachment.url}
                  alt={attachment.name}
                  class="size-16 rounded-md border border-line object-cover [@media(max-height:480px)]:size-12"
                />
                <button
                  type="button"
                  title="Remove"
                  aria-label={`Remove ${attachment.name}`}
                  class="group/remove absolute top-0 right-0 flex items-start justify-end p-1 touch:size-11"
                  onClick={() => remove(attachment)}
                >
                  <span class="flex size-5 items-center justify-center rounded-full border border-line bg-raised text-fg group-hover/remove:bg-control-strong">
                    <span class="icon-[carbon--close] size-4" aria-hidden="true" />
                  </span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </>
  );
}

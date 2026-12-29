import { createEffect, createSignal, Show } from "solid-js";
import type { Host } from "../state/host";
import { Spinner } from "../ui/spinner";

export function ImageView(props: {
  host: Host;
  cwd: string;
  path: string;
  name: string;
  /** Loads the image again when it changes. */
  revision: string | undefined;
}) {
  const [url, setUrl] = createSignal<string>();
  const [error, setError] = createSignal("");
  createEffect(
    () => ({ host: props.host, cwd: props.cwd, path: props.path, revision: props.revision }),
    ({ host, cwd, path }) => {
      let current = true;
      let shown: string | undefined;
      host.connection.download("files.image", { cwd, path }).then(
        blob => {
          if (!current) return;
          shown = URL.createObjectURL(blob);
          setUrl(shown);
          setError("");
        },
        (failure: Error) => current && setError(failure.message),
      );
      return () => {
        current = false;
        if (shown) URL.revokeObjectURL(shown);
      };
    },
  );
  return (
    <div class="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
      <Show when={url()} fallback={error() ? <p class="text-danger">{error()}</p> : <Spinner />}>
        {src => <img src={src()} alt={props.name} class="max-h-full max-w-full object-contain" />}
      </Show>
    </div>
  );
}

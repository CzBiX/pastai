import { createSignal, Show } from "solid-js";
import type { Host } from "../state/host";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { closeDialog, setDialog } from "./dialog-state";
import { DirectoryField } from "./directory-field";
import { HostSelect } from "./host-select";
import { startSession } from "./sidebar-state";

interface DirectoryFormProps {
  host: Host;
  label: string;
  submit: string;
  workspaces?: string[];
  action: (path: string) => Promise<unknown>;
  onHost: (host: Host) => void;
}

/** Asks for a directory and closes the dialog once `action` succeeded with it. */
function DirectoryForm(props: DirectoryFormProps) {
  const [path, setPath] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const run = async (target: string) => {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await props.action(target);
      closeDialog();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      class="flex flex-col gap-3"
      onSubmit={event => {
        event.preventDefault();
        if (path().trim()) void run(path().trim());
      }}
    >
      <HostSelect host={props.host} onChange={host => props.onHost(host)} />
      <DirectoryField
        host={props.host}
        label={props.label}
        value={path()}
        onInput={setPath}
        workspaces={props.workspaces}
        onChoose={target => void run(target)}
      />
      <div class="flex items-center gap-3">
        <p class="min-w-0 flex-1 break-words text-danger" role="alert">
          {error()}
        </p>
        <Button type="submit" variant="primary" disabled={busy() || !path().trim()}>
          <Show when={busy()}>
            <Spinner />
          </Show>
          {props.submit}
        </Button>
      </div>
    </form>
  );
}

export function NewSessionForm(props: { host: Host }) {
  return (
    <DirectoryForm
      host={props.host}
      label="Choose a workspace or enter a directory"
      submit="Create"
      workspaces={props.host.list.workspaces.map(workspace => workspace.path)}
      action={path => startSession(props.host, path)}
      onHost={host => setDialog({ kind: "session", host })}
    />
  );
}

export function AddWorkspaceForm(props: { host: Host }) {
  return (
    <DirectoryForm
      host={props.host}
      label="Directory"
      submit="Add"
      action={path => props.host.request("workspaces.add", { path })}
      onHost={host => setDialog({ kind: "workspace", host })}
    />
  );
}

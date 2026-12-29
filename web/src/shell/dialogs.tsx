import { createMemo, Match, Show, Switch } from "solid-js";
import { Sheet } from "../ui/sheet";
import { UsageDetails } from "./account-usage";
import { DeleteForm } from "./delete-form";
import { closeDialog, dialog, type DialogState } from "./dialog-state";
import { AddWorkspaceForm, NewSessionForm } from "./directory-dialogs";
import { RenameForm } from "./rename-form";
import { Settings } from "./settings";

const TITLES: Record<DialogState["kind"], string> = {
  rename: "Rename session",
  delete: "Delete session",
  session: "New session",
  workspace: "Add workspace",
  settings: "Settings",
  usage: "Usage",
};

export function Dialogs() {
  // Stays while the sheet slides away.
  const last = createMemo<DialogState | undefined>(previous => dialog() ?? previous);
  return (
    <Sheet
      open={dialog() !== undefined}
      onOpenChange={open => !open && closeDialog()}
      title={last() ? TITLES[last()!.kind] : ""}
    >
      <Show when={last()} keyed>
        {state => (
          <Switch>
            <Match when={state.kind === "rename" && state}>
              {rename => <RenameForm host={rename().host} sessionId={rename().sessionId} />}
            </Match>
            <Match when={state.kind === "delete" && state}>
              {target => <DeleteForm host={target().host} sessionId={target().sessionId} />}
            </Match>
            <Match when={state.kind === "session"}>
              <NewSessionForm host={state.host} />
            </Match>
            <Match when={state.kind === "workspace"}>
              <AddWorkspaceForm host={state.host} />
            </Match>
            <Match when={state.kind === "settings"}>
              <Settings host={state.host} />
            </Match>
            <Match when={state.kind === "usage"}>
              <UsageDetails host={state.host} />
            </Match>
          </Switch>
        )}
      </Show>
    </Sheet>
  );
}

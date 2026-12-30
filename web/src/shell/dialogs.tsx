import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, Match, Show, Switch } from "solid-js";
import { DiscardForm } from "../files/discard-form";
import { severalHosts } from "../state/app";
import { Sheet } from "../ui/sheet";
import { UsageDetails } from "./account-usage";
import { DeleteForm } from "./delete-form";
import { HostSettings } from "./host-settings";
import { PairHostForm } from "./pairing";
import { closeDialog, dialog, type DialogState } from "./dialog-state";
import { AddWorkspaceForm, NewSessionForm } from "./directory-dialogs";
import { RenameForm } from "./rename-form";
import { Settings } from "./settings";
import { ShortcutList } from "./shortcut-list";

const TITLES: Record<Exclude<DialogState["kind"], "pair">, string> = {
  rename: "Rename session",
  delete: "Delete session",
  session: "New session",
  workspace: "Add workspace",
  settings: "Settings",
  shortcuts: "Keyboard shortcuts",
  host: "Host",
  usage: "Usage",
  discard: "Discard changes",
};

function titleOf(state: DialogState): JSX.Element {
  if (state.kind === "pair") return state.host ? `Pair ${state.host.name()} again` : "Add host";
  if (state.kind === "usage" && severalHosts())
    return (
      <>
        Usage on <span class="font-normal text-muted">{state.host.name()}</span>
      </>
    );
  return TITLES[state.kind];
}

export function Dialogs() {
  // Stays while the sheet slides away.
  const last = createMemo<DialogState | undefined>(previous => dialog() ?? previous);
  let content: HTMLDivElement | undefined;
  // One dialog can take the place of another in the same sheet, which keeps how far it was scrolled.
  createEffect(last, () => {
    content?.parentElement?.scrollTo(0, 0);
  });
  return (
    <Sheet
      open={dialog() !== undefined}
      onOpenChange={open => !open && closeDialog()}
      title={last() ? titleOf(last()!) : ""}
    >
      <div ref={element => (content = element)}>
        <Show when={last()} keyed>
          {state => (
            <Switch>
              <Match when={state.kind === "rename" && state}>
                {rename => <RenameForm host={rename().host} sessionId={rename().sessionId} />}
              </Match>
              <Match when={state.kind === "delete" && state}>
                {target => <DeleteForm host={target().host} sessionId={target().sessionId} />}
              </Match>
              <Match when={state.kind === "session" && state}>
                {target => <NewSessionForm host={target().host} />}
              </Match>
              <Match when={state.kind === "workspace" && state}>
                {target => <AddWorkspaceForm host={target().host} />}
              </Match>
              <Match when={state.kind === "settings"}>
                <Settings />
              </Match>
              <Match when={state.kind === "shortcuts"}>
                <ShortcutList />
              </Match>
              <Match when={state.kind === "host" && state}>{target => <HostSettings host={target().host} />}</Match>
              <Match when={state.kind === "pair" && state}>{target => <PairHostForm host={target().host} />}</Match>
              <Match when={state.kind === "usage" && state}>{target => <UsageDetails host={target().host} />}</Match>
              <Match when={state.kind === "discard" && state}>
                {target => <DiscardForm host={target().host} root={target().root} changes={target().changes} />}
              </Match>
            </Switch>
          )}
        </Show>
      </div>
    </Sheet>
  );
}

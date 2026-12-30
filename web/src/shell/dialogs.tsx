import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, Match, Show, Switch } from "solid-js";
import { DiscardForm } from "../files/discard-form";
import { severalHosts } from "../state/app";
import { isMobile } from "../state/ui";
import { Sheet } from "../ui/sheet";
import { UsageDetails } from "./account-usage";
import { DeleteForm } from "./delete-form";
import { HostSettings } from "./host-settings";
import { PairHostForm } from "./pairing";
import { closeDialog, dialog, type DialogState } from "./dialog-state";
import { AddWorkspaceForm, NewSessionForm } from "./directory-dialogs";
import { RenameForm } from "./rename-form";
import { Settings } from "./settings";
import { SettingsNav } from "./settings-nav";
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

const SETTINGS: DialogState["kind"][] = ["settings", "shortcuts", "host", "pair"];

export function Dialogs() {
  // Stays while the sheet slides away.
  const last = createMemo<DialogState | undefined>(previous => dialog() ?? previous);
  /** The settings when there is room for their pages beside each other. */
  const settings = () => {
    const state = last();
    return !isMobile() && state && SETTINGS.includes(state.kind) ? state : undefined;
  };
  let content: HTMLDivElement | undefined;
  // One dialog can take the place of another in the same sheet, which keeps how far it was scrolled.
  createEffect(last, () => {
    content?.parentElement?.scrollTo(0, 0);
  });
  return (
    <Sheet
      open={dialog() !== undefined}
      onOpenChange={open => !open && closeDialog()}
      title={settings() ? "Settings" : last() ? titleOf(last()!) : ""}
      class={settings() ? "h-[600px] w-[760px]!" : ""}
    >
      <Show
        when={settings()}
        fallback={
          <div ref={element => (content = element)}>
            <Show when={last()} keyed>
              {state => <Content state={state} />}
            </Show>
          </div>
        }
      >
        {current => (
          <div class="flex h-full">
            <SettingsNav current={current()} />
            <Show when={current()} keyed>
              {state => (
                <div class="-mr-4 min-w-0 flex-1 overflow-y-auto px-4">
                  <Show when={state.kind === "pair"}>
                    <h3 class="mb-3 font-medium">{titleOf(state)}</h3>
                  </Show>
                  <Content state={state} />
                </div>
              )}
            </Show>
          </div>
        )}
      </Show>
    </Sheet>
  );
}

function Content(props: { state: DialogState }) {
  return (
    <Switch>
      <Match when={props.state.kind === "rename" && props.state}>
        {rename => <RenameForm host={rename().host} sessionId={rename().sessionId} />}
      </Match>
      <Match when={props.state.kind === "delete" && props.state}>
        {target => <DeleteForm host={target().host} sessionId={target().sessionId} />}
      </Match>
      <Match when={props.state.kind === "session" && props.state}>
        {target => <NewSessionForm host={target().host} />}
      </Match>
      <Match when={props.state.kind === "workspace" && props.state}>
        {target => <AddWorkspaceForm host={target().host} />}
      </Match>
      <Match when={props.state.kind === "settings"}>
        <Settings />
      </Match>
      <Match when={props.state.kind === "shortcuts"}>
        <ShortcutList />
      </Match>
      <Match when={props.state.kind === "host" && props.state}>{target => <HostSettings host={target().host} />}</Match>
      <Match when={props.state.kind === "pair" && props.state}>{target => <PairHostForm host={target().host} />}</Match>
      <Match when={props.state.kind === "usage" && props.state}>
        {target => <UsageDetails host={target().host} />}
      </Match>
      <Match when={props.state.kind === "discard" && props.state}>
        {target => <DiscardForm host={target().host} root={target().root} changes={target().changes} />}
      </Match>
    </Switch>
  );
}

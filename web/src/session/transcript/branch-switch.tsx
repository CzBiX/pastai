import { For, useContext } from "solid-js";
import type { Item } from "../../protocol.gen";
import { IconButton } from "../../ui/button";
import { TranscriptContext } from "./context";

/** Moves between the branches that part at these items. */
export function BranchSwitches(props: { items: Item[] }) {
  return (
    <For each={props.items} keyed={item => item.id}>
      {item => <BranchSwitch id={item().id} branches={item().branches!} />}
    </For>
  );
}

function BranchSwitch(props: { id: string; branches: string[] }) {
  const { session, busy, switching, switchBranch } = useContext(TranscriptContext);
  const at = () => props.branches.indexOf(props.id);
  const blocked = () =>
    switching() || busy() || session.data.state.status === "starting" || session.data.state.terminal !== undefined;
  return (
    <div data-branch={props.id} role="group" aria-label="Branches" class="flex items-center text-xs text-muted">
      <span class="px-1 tabular-nums" aria-label={`Branch ${at() + 1} of ${props.branches.length}`}>
        {at() + 1}/{props.branches.length}
      </span>
      <IconButton
        icon="icon-[carbon--chevron-left]"
        label="Previous branch"
        disabled={blocked() || at() === 0}
        onClick={event => void switchBranch(props.branches[at() - 1]!, event.currentTarget)}
      />
      <IconButton
        icon="icon-[carbon--chevron-right]"
        label="Next branch"
        disabled={blocked() || at() === props.branches.length - 1}
        onClick={event => void switchBranch(props.branches[at() + 1]!, event.currentTarget)}
      />
    </div>
  );
}

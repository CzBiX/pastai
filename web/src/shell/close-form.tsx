import { createSignal, Match, Show, Switch } from "solid-js";
import { cancelClosing, type ClosingTab, closingTabs, discardTab, showTab, tabDocument } from "../state/app";
import { type FileTab, filePath } from "../state/layout";
import { Button } from "../ui/button";
import { Sheet } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { baseName } from "./text";

/** Asks what to do with the tabs being closed that would lose something, one after the other. */
export function CloseForm() {
  const closing = () => closingTabs()[0];
  return (
    <Sheet
      open={closing() !== undefined}
      onOpenChange={open => {
        if (!open) for (const { tab } of closingTabs()) cancelClosing(tab);
      }}
      title={closing()?.tab.kind === "terminal" ? closeLabel(closing()!) : "Unsaved edits"}
    >
      <Switch>
        <Match when={onlyFile(closing())}>{tab => <FileQuestion tab={tab()} />}</Match>
        <Match when={onlyRunning(closing())}>
          {running => (
            <div class="flex flex-col gap-4">
              <p class="break-words">
                {runsAgent(running())
                  ? "The agent is still working. Closing the terminal UI stops it."
                  : `“${running().program}” is still running in this terminal. Closing the terminal ends it.`}
              </p>
              <div class="flex justify-end gap-2">
                <Button onClick={() => cancelClosing(running().tab)}>Cancel</Button>
                <Button variant="danger" onClick={() => discardTab(running().tab)}>
                  {closeLabel(running())}
                </Button>
              </div>
            </div>
          )}
        </Match>
      </Switch>
    </Sheet>
  );
}

const runsAgent = ({ tab }: ClosingTab) => tab.kind === "terminal" && tab.sessionId !== undefined;
const closeLabel = (closing: ClosingTab) => (runsAgent(closing) ? "Close terminal UI" : "Close terminal");

const onlyFile = (closing: ClosingTab | undefined): FileTab | undefined =>
  closing?.tab.kind === "file" ? closing.tab : undefined;

const onlyRunning = (closing: ClosingTab | undefined) => (closing?.tab.kind === "terminal" ? closing : undefined);

function FileQuestion(props: { tab: FileTab }) {
  const [saving, setSaving] = createSignal(false);
  const save = async () => {
    const { tab } = props;
    setSaving(true);
    const saved = await tabDocument(tab)?.save();
    setSaving(false);
    if (saved) discardTab(tab);
    else {
      cancelClosing(tab);
      // After a conflict it has the choice.
      showTab(tab);
    }
  };
  return (
    <div class="flex flex-col gap-4">
      <p class="break-words">Save your edits to “{baseName(filePath(props.tab))}” before closing it?</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button variant="danger" disabled={saving()} onClick={() => discardTab(props.tab)}>
          Discard edits
        </Button>
        <Button disabled={saving()} onClick={() => cancelClosing(props.tab)}>
          Cancel
        </Button>
        <Button variant="primary" disabled={saving()} onClick={() => void save()}>
          <Show when={saving()}>
            <Spinner />
          </Show>
          Save
        </Button>
      </div>
    </div>
  );
}

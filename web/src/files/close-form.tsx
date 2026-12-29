import { createSignal, Show } from "solid-js";
import { cancelClosing, closingTabs, dropTab, showTab, tabDocument } from "../state/app";
import { filePath } from "../state/layout";
import { baseName } from "../shell/text";
import { Button } from "../ui/button";
import { Sheet } from "../ui/sheet";
import { Spinner } from "../ui/spinner";

/** Asks what to do with unsaved edits of a tab being closed. */
export function CloseForm() {
  const tab = () => closingTabs()[0];
  const [saving, setSaving] = createSignal(false);
  const save = async () => {
    const closing = tab()!;
    setSaving(true);
    const saved = await tabDocument(closing)?.save();
    setSaving(false);
    if (saved) dropTab(closing);
    else {
      cancelClosing(closing);
      // After a conflict it has the choice.
      showTab(closing);
    }
  };
  return (
    <Sheet
      open={tab() !== undefined}
      onOpenChange={open => {
        if (!open) for (const other of closingTabs()) cancelClosing(other);
      }}
      title="Unsaved edits"
    >
      <Show when={tab()}>
        {closing => (
          <div class="flex flex-col gap-4">
            <p class="break-words">Save your edits to “{baseName(filePath(closing()))}” before closing it?</p>
            <div class="flex flex-wrap justify-end gap-2">
              <Button variant="danger" disabled={saving()} onClick={() => dropTab(closing())}>
                Discard edits
              </Button>
              <Button disabled={saving()} onClick={() => cancelClosing(closing())}>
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
        )}
      </Show>
    </Sheet>
  );
}

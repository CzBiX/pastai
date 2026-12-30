import { createSignal, Show } from "solid-js";
import { Button } from "../../ui/button";
import { Sheet } from "../../ui/sheet";
import { Markdown } from "../transcript/markdown";
import { createAnswering, type RequestProps } from "./answer";
import { ApprovalActions } from "./approval";
import { Frame } from "./frame";

/** Asks whether a plan may be carried out. */
export function PlanRequest(props: RequestProps) {
  const answering = createAnswering(props);
  const [open, setOpen] = createSignal(false);
  return (
    <Frame
      session={props.session}
      request={props.request}
      icon="icon-[carbon--task-approved]"
      title="Execute this plan?"
      actions={<ApprovalActions options={props.request.options ?? []} answering={answering} />}
    >
      <div
        tabindex="0"
        role="group"
        aria-label="Plan"
        class="max-h-[40dvh] overflow-y-auto rounded-md border border-line bg-bg px-3 py-2"
      >
        <Markdown text={props.request.plan ?? ""} />
      </div>
      <Button variant="ghost" class="self-start px-2!" onClick={() => setOpen(true)}>
        <span class="icon-[carbon--maximize] size-4" aria-hidden="true" />
        Expand plan
      </Button>
      <Sheet open={open()} onOpenChange={setOpen} title="Plan" class="w-[860px]!" selectable>
        <Show when={open()}>
          <Markdown text={props.request.plan ?? ""} />
        </Show>
      </Sheet>
    </Frame>
  );
}

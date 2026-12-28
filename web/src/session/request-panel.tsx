import { Match, Switch } from "solid-js";
import type { RequestProps } from "./request/answer";
import { ApprovalRequest } from "./request/approval";
import { FormRequest } from "./request/form";
import { PlanRequest } from "./request/plan";
import { SelectRequest } from "./request/select";
import { ConfirmRequest, TextRequest } from "./request/simple";

/** A question omp waits on. It goes away when the request is answered here, elsewhere or withdrawn. */
export function RequestPanel(props: RequestProps) {
  return (
    <Switch fallback={<TextRequest session={props.session} request={props.request} />}>
      <Match when={props.request.kind === "form"}>
        <FormRequest session={props.session} request={props.request} />
      </Match>
      <Match when={props.request.kind === "confirm"}>
        <ConfirmRequest session={props.session} request={props.request} />
      </Match>
      <Match when={props.request.kind === "select" && props.request.plan !== undefined}>
        <PlanRequest session={props.session} request={props.request} />
      </Match>
      <Match when={props.request.kind === "select" && props.request.approval}>
        <ApprovalRequest session={props.session} request={props.request} />
      </Match>
      <Match when={props.request.kind === "select"}>
        <SelectRequest session={props.session} request={props.request} />
      </Match>
    </Switch>
  );
}

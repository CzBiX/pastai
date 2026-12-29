import type {
  BtwTopic,
  Cursor,
  Item,
  Job,
  Live,
  Page,
  Request,
  Service,
  SessionEvent,
  SessionState,
  SessionSummary,
  Shell,
  Snapshot,
  Subagent,
  ToolRun,
} from "../protocol.gen";

/** What the UI shows of one session: a snapshot kept current by events. */
export interface SessionData {
  /** Set once a snapshot arrived. */
  cursor: Cursor | null;
  items: Item[];
  hasMore: boolean;
  state: SessionState;
  live: Live | null;
  tools: Record<string, ToolRun>;
  /** Tool results by tool call id. */
  results: Record<string, Item>;
  requests: Request[];
  /** Commands of the user that the transcript does not have yet. */
  shells: Shell[];
  /** Tokens per second the model generates, or last did; 0 when unknown. */
  rate: number;
  /** The side question on screen. */
  btw: BtwTopic | null;
  /** In the order they were started. */
  agents: Subagent[];
  /** Background tasks. */
  jobs: Job[];
  /** Named processes of the project, shared by its sessions. */
  services: Service[];
  /** Why they cannot be read. */
  servicesError: string | undefined;
}

/** Whether a turn is going on, perhaps waiting for the user. */
export const isBusy = (state: Pick<SessionState, "status">): boolean =>
  state.status === "working" || state.status === "needs_input";

/** Whether another omp has the session: its terminal UI, or one that pastai did not start. */
export const isReadOnly = (state: Pick<SessionState, "terminal" | "heldElsewhere">): boolean =>
  state.terminal !== undefined || state.heldElsewhere === true;

type TurnSummary = Pick<SessionSummary, "status" | "unread" | "modifiedAt">;

/**
 * Whether a list change means that a turn finished or failed by itself. Work without
 * new messages, like compaction, is no turn and leaves the session read. The list skips
 * the working state of a very short turn, which then shows only by its newer message.
 */
export const turnEnded = (before: TurnSummary, now: TurnSummary): boolean =>
  (now.status === "idle" || now.status === "error") &&
  now.unread === true &&
  (isBusy(before) || now.modifiedAt > before.modifiedAt);

/** Whether a session began to wait for the user: a form, an approval or a plan. */
export const asksUser = (before: TurnSummary, now: TurnSummary): boolean =>
  before.status !== "needs_input" && now.status === "needs_input";

export function emptySession(): SessionData {
  return {
    cursor: null,
    items: [],
    hasMore: false,
    state: { title: "", cwd: "", status: "idle", queue: { steering: [], followUp: [] } },
    live: null,
    tools: {},
    results: {},
    requests: [],
    shells: [],
    rate: 0,
    btw: null,
    agents: [],
    jobs: [],
    services: [],
    servicesError: undefined,
  };
}

function setPage(data: SessionData, page: Page): void {
  data.items = page.items;
  data.hasMore = page.hasMore;
  data.results = {};
  addResults(data, page.items);
}

function addResults(data: SessionData, items: Item[]): void {
  for (const item of items) if (item.toolCallId) data.results[item.toolCallId] = item;
}

export function applySnapshot(data: SessionData, snapshot: Snapshot): void {
  data.cursor = snapshot.cursor;
  setPage(data, snapshot.page);
  data.state = snapshot.state;
  data.live = snapshot.live ?? null;
  data.tools = Object.fromEntries((snapshot.tools ?? []).map(tool => [tool.toolCallId, tool]));
  data.requests = snapshot.requests ?? [];
  data.shells = snapshot.shells ?? [];
  data.rate = snapshot.rate ?? 0;
  data.btw = snapshot.btw ?? null;
  data.agents = snapshot.agents ?? [];
  data.jobs = snapshot.jobs ?? [];
  data.services = snapshot.services ?? [];
  data.servicesError = snapshot.servicesError;
}

export function prependPage(data: SessionData, page: Page): void {
  data.items = [...page.items, ...data.items];
  data.hasMore = page.hasMore;
  addResults(data, page.items);
}

/** Puts new versions in the place of old ones, and what is new at the end. */
function update<T extends { id: string }>(list: T[], changed: T[] = []): void {
  for (const item of changed) {
    const at = list.findIndex(({ id }) => id === item.id);
    if (at < 0) list.push(item);
    else list[at] = item;
  }
}

/** Applies an event; false when events are missing before it, so the session must be subscribed again. */
export function applyEvent(data: SessionData, event: SessionEvent): boolean {
  if (!data.cursor || event.seq <= data.cursor.seq) return true;
  if (event.seq !== data.cursor.seq + 1) return false;
  data.cursor.seq = event.seq;
  switch (event.type) {
    case "items":
      data.items.push(...event.items!);
      addResults(data, event.items!);
      break;
    case "reset":
      setPage(data, event.page!);
      break;
    case "live":
      data.live = event.live ?? null;
      break;
    case "block": {
      const blocks = data.live?.blocks;
      const index = event.index ?? 0;
      if (!blocks) break;
      while (blocks.length < index) blocks.push({ type: "text" });
      blocks[index] = event.block!;
      break;
    }
    case "delta": {
      const block = data.live?.blocks[event.index ?? 0];
      if (block) block.text = (block.text ?? "") + (event.text ?? "");
      break;
    }
    case "tool":
      data.tools[event.tool!.toolCallId] = event.tool!;
      break;
    case "tool_end":
      delete data.tools[event.requestId!];
      break;
    case "shell":
      update(data.shells, [event.shell!]);
      break;
    case "shell_end":
      data.shells = data.shells.filter(({ id }) => id !== event.requestId);
      break;
    case "state":
      data.state = event.state!;
      if (event.state!.status !== "working" && event.state!.status !== "needs_input") data.tools = {};
      break;
    case "rate":
      data.rate = event.rate ?? 0;
      break;
    case "agents":
      update(data.agents, event.agents);
      break;
    case "jobs":
      data.jobs = data.jobs.filter(({ id }) => !event.removed?.includes(id));
      update(data.jobs, event.jobs);
      break;
    case "services":
      data.services = event.services ?? [];
      data.servicesError = event.servicesError;
      break;
    case "btw":
      data.btw = event.btw ?? null;
      break;
    case "btw_delta": {
      const turn = data.btw?.turns.at(-1);
      if (turn) turn.answer += event.text ?? "";
      break;
    }
    case "request":
      data.requests.push(event.request!);
      break;
    case "request_done":
      data.requests = data.requests.filter(request => request.id !== event.requestId);
      break;
  }
  return true;
}

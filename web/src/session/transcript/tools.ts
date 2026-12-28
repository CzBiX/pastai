interface ToolLook {
  icon: string;
  label: string;
  /** What the call is about, from its arguments. */
  main: (args: Record<string, unknown>) => string;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const argument = (name: string) => (args: Record<string, unknown>) => text(args[name]);

/** Files named by the section headers of an edit. */
const editedFiles = (args: Record<string, unknown>) =>
  text(args.path) || [...text(args.input).matchAll(/^\[(.+?)(?:#[^\]]*)?\]$/gm)].map(match => match[1]).join("、");

const taskNames = (args: Record<string, unknown>) =>
  Array.isArray(args.tasks)
    ? args.tasks
        .map(task => text(task?.name) || text(task?.description))
        .filter(Boolean)
        .join("、")
    : text(args.description);

const TOOLS: Record<string, ToolLook> = {
  bash: { icon: "icon-[carbon--terminal]", label: "Bash", main: argument("command") },
  read: { icon: "icon-[carbon--document]", label: "Read", main: argument("path") },
  edit: { icon: "icon-[carbon--edit]", label: "Edit", main: editedFiles },
  write: { icon: "icon-[carbon--document-add]", label: "Write", main: argument("path") },
  grep: {
    icon: "icon-[carbon--search]",
    label: "Grep",
    main: args => [text(args.pattern), text(args.path)].filter(Boolean).join("  "),
  },
  glob: { icon: "icon-[carbon--folder]", label: "Glob", main: argument("path") },
  eval: { icon: "icon-[carbon--code]", label: "Eval", main: args => text(args.title) || text(args.code).trim() },
  web_search: { icon: "icon-[carbon--earth]", label: "Web search", main: argument("query") },
  task: { icon: "icon-[carbon--bot]", label: "Task", main: taskNames },
  todo: { icon: "icon-[carbon--list-checked]", label: "Todo", main: args => text(args.task) || text(args.op) },
  ask: { icon: "icon-[carbon--help]", label: "Ask", main: () => "" },
  wait: { icon: "icon-[carbon--hourglass]", label: "Wait", main: () => "" },
  learn: { icon: "icon-[carbon--idea]", label: "Learn", main: argument("memory") },
};

export function toolLook(name: string): ToolLook {
  return (
    TOOLS[name] ?? {
      icon: "icon-[carbon--tool-kit]",
      label: name || "Tool",
      main: args => text(Object.entries(args).find(([key, value]) => key !== "i" && typeof value === "string")?.[1]),
    }
  );
}

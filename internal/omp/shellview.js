// Runs under the Bun of the installed omp, see ShellEngine. Presents shell
// commands with omp's own engine: one JSON request per line on stdin, one JSON
// answer per line on stdout.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");

const MAX_ROWS = 1000;

/** Loads omp's native addon; finds it as its loader does (pi-natives loader-state.js). */
function loadNatives(omp) {
  if (!process.env.BUN_BE_BUN) return createRequire(fs.realpathSync(omp))("@oh-my-pi/pi-natives");
  const { BUN_BE_BUN: _, ...env } = process.env;
  const version = execFileSync(omp, ["--version"], { env, encoding: "utf8" }).trim().replace(/^omp\//, "");
  const xdg = process.env.XDG_DATA_HOME && path.join(process.env.XDG_DATA_HOME, "omp");
  const root =
    process.env.PI_NATIVES_DIR?.trim().replace(/^~(?=\/|$)/, os.homedir()) ||
    path.join(xdg && fs.existsSync(xdg) ? xdg : path.join(os.homedir(), ".omp"), "natives");
  // A rebuilt omp of the same version unpacks beside the older one.
  const [newest] = fs
    .readdirSync(path.join(root, version), { recursive: true })
    .filter(name => /(^|\/)pi_natives\.[^/]*\.node$/.test(name))
    .map(name => path.join(root, version, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!newest) throw new Error(`no native addon for omp ${version} in ${root}`);
  return createRequire(newest)(newest);
}

/** omp's default view of a command. */
const OPTIONS = {
  view: "pseudo",
  layers: { color: true, inline: true, idioms: true, effects: true, unwrap: true },
  split: false,
  playing: false,
  speed: 1,
  expandedNodes: [],
  omitOutput: true,
  streaming: false,
};

/** Reduces a row to what is drawn, by the rules of omp's terminal look (styles/tools/shell-viz.ts). */
function drawn(row, running) {
  const failures = new Set();
  const segments = [];
  for (const segment of row.segments) {
    const execution = segment.executionNode ?? segment.node ?? row.node;
    const failed = segment.state === "fail" && execution !== undefined && !failures.has(execution);
    if (failed) failures.add(execution);
    const next = {
      text: segment.text,
      style: segment.style,
      title: segment.expanded ?? segment.tip,
      failed: failed || undefined,
      dim: (running && !(segment.active ?? row.active)) || (segment.state ?? row.state) === "skipped" || undefined,
    };
    const last = segments.at(-1);
    if (last && !failed && last.style === next.style && last.title === next.title && last.dim === next.dim)
      last.text += next.text;
    else segments.push(next);
  }
  const inner = row.role === "head" || row.role === "mid" || row.role === "tail";
  return {
    depth: row.depth,
    segments,
    failed: (row.state === "fail" && failures.size === 0 && !inner) || undefined,
    active: (running && row.segments.some(segment => segment.active)) || undefined,
    effects: row.effects.length > 0 ? row.effects.map(({ kind, label, why }) => ({ kind, label, why })) : undefined,
    meta: row.meta,
    values: row.annotations?.map(({ name, value, fullLength }) => ({
      name,
      value: JSON.stringify(value) + (fullLength > Buffer.byteLength(value) ? "…" : ""),
    })),
  };
}

const natives = loadNatives(process.argv[1]);

async function present({ script, trace, live }) {
  const source = trace
    ? await natives.ShellVisualization.restore(JSON.stringify(trace))
    : new natives.RunTrace(script);
  const { rows, running } = JSON.parse(source.present(OPTIONS));
  return {
    // What a call left running in the background is not followed any more.
    rows: rows.slice(0, MAX_ROWS).map(row => drawn(row, live && running)),
    omitted: Math.max(0, rows.length - MAX_ROWS),
  };
}

require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", async line => {
    let answer;
    try {
      answer = await present(JSON.parse(line));
    } catch (error) {
      answer = { error: String(error) };
    }
    process.stdout.write(`${JSON.stringify(answer)}\n`);
  });

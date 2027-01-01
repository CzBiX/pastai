import { createEffect, createMemo, createSignal, onSettled, Show, untrack } from "solid-js";
import {
  BinaryTerminalAck,
  BinaryTerminalAnswer,
  BinaryTerminalInput,
  BinaryTerminalOutput,
  BinaryTerminalReset,
  ChunkSize,
  type Terminal,
  type TerminalExit,
  TerminalWindow,
} from "../protocol.gen";
import type { Stream } from "../lib/connection";
import type { Host } from "../state/host";
import { rememberSize } from "../state/terminals";
import { attempt } from "../state/toast";
import { isDark, isTouch, keyboardInset } from "../state/ui";
import { Button } from "../ui/button";
import { Sheet } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { KeyBar, SelectBar } from "./key-bar";
import { SnapshotView } from "./snapshot-view";
import type { Screen, Snapshot } from "./xterm";

interface TerminalViewProps {
  host: Host;
  terminalId: string;
  /** Whether the user is in its pane, so it takes the focus. */
  focused: boolean;
  /** Opens another terminal in its place. */
  onRestart: () => Promise<unknown>;
  onClose: () => void;
}

/** A terminal of a tab, or what became of it. */
export function TerminalView(props: TerminalViewProps) {
  const [restarting, setRestarting] = createSignal(false);
  const restart = async () => {
    setRestarting(true);
    await attempt(props.onRestart());
    setRestarting(false);
  };
  const actions = () => (
    <>
      <Button disabled={restarting()} onClick={() => void restart()}>
        Restart
      </Button>
      <Button onClick={() => props.onClose()}>Close</Button>
    </>
  );
  const exit = () => props.host.terminals.find(props.terminalId)?.exit;
  return (
    <Show
      when={!props.host.terminals.isGone(props.terminalId)}
      fallback={
        <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted">
          <p>This terminal no longer exists. It was closed, or Pastai was stopped.</p>
          <div class="flex gap-2">{actions()}</div>
        </div>
      }
    >
      <div class="flex min-h-0 flex-1 flex-col" style={{ "padding-bottom": `${keyboardInset()}px` }}>
        <TerminalScreen {...props} />
        <Show when={exit()}>
          {ended => (
            <div class="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-raised px-3 py-2 pb-[max(8px,env(safe-area-inset-bottom))]">
              <p class={["min-w-0 flex-1 basis-40 break-words", { "select-text": !!ended().error }]} role="status">
                {describeExit(ended())}
              </p>
              {actions()}
            </div>
          )}
        </Show>
      </div>
    </Show>
  );
}

function describeExit(exit: TerminalExit): string {
  if (exit.error) return `The program did not start: ${exit.error}`;
  if (exit.signal) return `The program was ended by a signal: ${exit.signal}`;
  return `The program ended with exit code ${exit.code}`;
}

function TerminalScreen(props: TerminalViewProps) {
  const [screen, setScreen] = createSignal<Screen>();
  const [failed, setFailed] = createSignal(false);
  const [ctrl, setCtrl] = createSignal(false);
  const [alt, setAlt] = createSignal(false);
  const [keyboard, setKeyboard] = createSignal(true);
  /** Its text while the user selects in it. */
  const [snapshot, setSnapshot] = createSignal<Snapshot>();
  const [link, setLink] = createSignal<string>();
  let frame!: HTMLDivElement;
  let element!: HTMLDivElement;
  let stream: Stream<Terminal> | undefined;
  /** Bytes shown that the daemon does not know about yet. */
  let shown = 0;
  /** This page chose the size last. Another client that does takes that over. */
  let chooses = false;
  let resizing = 0;

  const info = () => props.host.terminals.find(props.terminalId);

  /** Shows the size that another client chose. */
  const follow = () => {
    const current = untrack(info);
    const open = untrack(screen);
    // The answer to a request of ours is still to come.
    if (!current || !open || resizing > 0) return;
    const { cols, rows } = open.size;
    if (current.cols === cols && current.rows === rows) return;
    chooses = false;
    open.resize(current);
  };

  /** Fills the pane, and has the program do so too. */
  const fit = () => {
    const open = untrack(screen);
    const size = open?.fittingSize();
    if (!open || !size || !stream || untrack(info)?.exit) return;
    rememberSize(size);
    const { cols, rows } = open.size;
    if (chooses && size.cols === cols && size.rows === rows) return;
    chooses = true;
    open.resize(size);
    resizing++;
    void props.host
      .request("terminal.resize", { terminalId: props.terminalId, ...size })
      // Whatever the outcome, the list says what the size is.
      .catch(() => {})
      .then(() => {
        resizing--;
        follow();
        return undefined;
      });
  };
  /** The user turned to this page. */
  const use = () => {
    if (!chooses) fit();
  };

  const attach = (open: Screen): (() => void) => {
    shown = 0;
    const { terminalId } = props;
    const { connection } = props.host;
    const opened = connection.stream<Terminal>("terminal.attach", { terminalId }, (kind, data) => {
      if (kind === BinaryTerminalOutput) open.write(data);
      else if (kind === BinaryTerminalReset) open.restart(new DataView(data.buffer, data.byteOffset).getUint32(0));
    });
    stream = opened;
    chooses = false;
    opened.opened.then(
      terminal => {
        if (stream !== opened) return;
        open.resize(terminal);
        // A page in the background leaves the size to the one that is used.
        if (document.visibilityState === "visible" && document.hasFocus()) fit();
      },
      // The list tells that it is gone, and a lost connection attaches again.
      () => {},
    );
    return () => {
      opened.close();
      if (stream === opened) stream = undefined;
      props.host.request("terminal.detach", { terminalId }).catch(() => {});
    };
  };

  const send = (kind: number, data: Uint8Array) => {
    for (let at = 0; at < data.length; at += ChunkSize) stream?.send(kind, data.subarray(at, at + ChunkSize));
  };

  onSettled(() => {
    let disposed = false;
    let opened: Screen | undefined;
    import("./xterm").then(
      ({ Screen }) => {
        if (disposed) return;
        opened = new Screen(element, {
          onInput: data => {
            // What it does would stay hidden.
            setSnapshot(undefined);
            use();
            send(BinaryTerminalInput, data);
          },
          onAnswer: data => send(BinaryTerminalAnswer, data),
          onHiddenLink: url => setLink(url),
          onShown: bytes => {
            shown += bytes;
            if (shown < TerminalWindow / 4) return;
            const count = new Uint8Array(4);
            new DataView(count.buffer).setUint32(0, shown);
            stream?.send(BinaryTerminalAck, count);
            shown = 0;
          },
          modifiers: () => ({ ctrl: untrack(ctrl), alt: untrack(alt) }),
          releaseModifiers: () => {
            setCtrl(false);
            setAlt(false);
          },
          onHold: y => setSnapshot(opened?.snapshot(y)),
        });
        opened.setKeyboard(untrack(keyboard));
        setScreen(() => opened);
        // A menu that led here first gives the focus back to its button.
        setTimeout(() => {
          const typing = document.activeElement?.matches("input, textarea, [contenteditable]");
          // On a phone the keyboard would cover half of it.
          if (!disposed && untrack(() => props.focused) && !typing && !isTouch()) opened?.focus();
        }, 50);
      },
      () => setFailed(true),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => chooses && fit(), 60);
    });
    observer.observe(frame);
    const onFocus = () => {
      if (frame.contains(document.activeElement)) use();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener("focus", onFocus);
      opened?.dispose();
    };
  });

  /** The screen while it can show the terminal. A memo, so that only this attaches again. */
  const live = createMemo(() => (props.host.connection.status() === "online" && info() ? screen() : undefined));
  createEffect(live, open => (open ? attach(open) : undefined));
  createEffect(
    () => [info()?.cols, info()?.rows],
    () => follow(),
  );
  createEffect(isDark, () => untrack(screen)?.refreshTheme());
  createEffect(keyboardInset, () => {
    // iOS moves the page up to show the input, which the padding already did.
    if (window.visualViewport && window.visualViewport.offsetTop > 0) window.scrollTo(0, 0);
  });

  return (
    <>
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={frame}
          // A layer below the text is black, and shows at the edges.
          class="relative min-h-0 flex-1 touch-none overflow-auto p-2 pr-0 [&_.xterm-viewport]:bg-transparent!"
          onPointerDown={use}
          onFocusIn={use}
        >
          <div ref={element} class="h-full w-full" />
          <Show when={!screen()}>
            <div class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-muted">
              <Show when={failed()} fallback={<Spinner />}>
                <p>The terminal could not be loaded. Pastai may have been updated.</p>
                <Button onClick={() => location.reload()}>Reload</Button>
              </Show>
            </div>
          </Show>
        </div>
        <Show when={snapshot()}>
          {shot => <SnapshotView snapshot={shot()} onClose={() => setSnapshot(undefined)} />}
        </Show>
      </div>
      <Show when={snapshot()}>
        <SelectBar onClose={() => setSnapshot(undefined)} />
      </Show>
      <Show when={isTouch() && !info()?.exit && !snapshot()}>
        <KeyBar
          ctrl={ctrl()}
          onCtrl={() => setCtrl(held => !held)}
          alt={alt()}
          onAlt={() => setAlt(held => !held)}
          keyboard={keyboard()}
          onKeyboard={() => {
            const enabled = !keyboard();
            setKeyboard(enabled);
            screen()?.setKeyboard(enabled);
          }}
          onPress={key => screen()?.press(key)}
          onPaste={() => void attempt(screen()?.paste() ?? Promise.resolve())}
        />
      </Show>
      <Sheet open={link() !== undefined} onOpenChange={open => !open && setLink(undefined)} title="Open link">
        <div class="flex flex-col gap-4">
          <p class="wrap-anywhere select-text">{link()}</p>
          <div class="flex justify-end gap-2">
            <Button onClick={() => setLink(undefined)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                window.open(link(), "_blank", "noopener,noreferrer");
                setLink(undefined);
              }}
            >
              Open
            </Button>
          </div>
        </div>
      </Sheet>
    </>
  );
}

/**
 * The terminal `mgm do` asks its questions on, and the one rule for when
 * there is one: standard input and standard error both an interactive
 * terminal (a TTY). Piped or redirected input is never a terminal, so a
 * script cannot answer a typed name, an acknowledgement or a secret prompt
 * by writing to standard input. mgm.ts hands over the raw streams
 * (Deps.stdio) and act/do.ts asks terminalFor here, so nothing outside
 * this code-owned folder chooses the rule or hands do.ts a Terminal; the
 * tests replace terminalFor with a module mock.
 *
 * A terminal prompt does not prove a person is typing (README, "Running an
 * action"): what keeps a human-only action from an assistant is the
 * client's kind, which MGM checks.
 */
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

/** Asks one question on standard error; null when the person cancelled (Ctrl-C) or input ended. */
export type Terminal = {
  ask: (question: string) => Promise<string | null>;
  /** As ask, but what is typed is not echoed. */
  askSecret: (question: string) => Promise<string | null>;
};

export type Input = NodeJS.ReadableStream & { isTTY?: boolean };
export type Output = NodeJS.WritableStream & { isTTY?: boolean };

/** Whether `stdin` and `stderr` are both an interactive terminal. */
export function isInteractive(stdin: Input, stderr: Output): boolean {
  return stdin.isTTY === true && stderr.isTTY === true;
}

/** A Writable that drops what it is given: readline's echo of a secret goes here. */
function muted(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
}

/**
 * One question, the answer read from `input` with readline's echo going to
 * `echo`. Without `shown`, readline writes `prompt` to `echo` (and redraws
 * it as the line is edited); with `shown`, `prompt` is written there once
 * and readline's own prompt is empty, for a secret whose echo is muted.
 * Ctrl-C (readline's SIGINT) and the end of input answer null. The
 * interface is closed either way, which restores the terminal's mode.
 */
async function question(input: Input, echo: NodeJS.WritableStream, prompt: string, shown?: Output): Promise<string | null> {
  const reader = createInterface({ input, output: echo, terminal: true });
  const stop = new AbortController();
  const cancelled = new Promise<null>((resolve) => {
    reader.on("SIGINT", () => {
      stop.abort();
      resolve(null);
    });
    reader.on("close", () => resolve(null));
  });
  try {
    shown?.write(prompt);
    const answered = reader.question(shown ? "" : prompt, { signal: stop.signal }).catch(() => null);
    return await Promise.race([answered, cancelled]);
  } finally {
    reader.close();
  }
}

/** A terminal on `input` and `output`, whatever they are; tests give it streams of their own. */
export function terminalOn(input: Input, output: Output): Terminal {
  return {
    ask: (prompt) => question(input, output, prompt),
    askSecret: async (prompt) => {
      const answer = await question(input, muted(), prompt, output);
      // The Enter the person pressed was not echoed either.
      output.write("\n");
      return answer;
    },
  };
}

/** The terminal on `stdin` and `stderr`, or null when they are not both one (isInteractive). */
export function terminalFor(stdin: Input, stderr: Output): Terminal | null {
  return isInteractive(stdin, stderr) ? terminalOn(stdin, stderr) : null;
}

import { describe, expect, it } from "vitest";
import { INVALID_READING, saveView, settledChange, type SaveState } from "../line-save";
import { LatestOnlySender, type SendOutcome } from "../line-sender";

describe("saveView", () => {
  it("shows saved, saving and the server's reason", () => {
    expect(saveView({ save: "saved", problem: null, invalid: null })).toEqual({ kind: "saved", text: "Saved" });
    expect(saveView({ save: "saving", problem: null, invalid: null }).kind).toBe("saving");
    expect(saveView({ save: "error", problem: "Run submitted.", invalid: null })).toEqual({ kind: "error", text: "Run submitted." });
  });

  it("an invalid reading wins over saved and saving", () => {
    for (const save of ["saved", "saving", "error"] as const)
      expect(saveView({ save, problem: null, invalid: INVALID_READING })).toEqual({ kind: "error", text: INVALID_READING });
  });
});

describe("an invalid reading typed while a send is in flight", () => {
  it("never shows Saved when the send in flight answers ok", async () => {
    // The line's state as the page keeps it, patched the way run-lines.tsx does.
    let state: SaveState = { save: "saved", problem: null, invalid: null };
    const patch = (change: Partial<SaveState>) => (state = { ...state, ...change });

    let answer!: (outcome: SendOutcome) => void;
    const sender = new LatestOnlySender<string>(
      () => new Promise<SendOutcome>((resolve) => (answer = resolve)),
      (outcome) => patch(settledChange(outcome)),
    );

    // A status tap: sent at once, in flight.
    patch({ save: "saving", problem: null, invalid: null });
    sender.send("meets");
    expect(sender.busy).toBe(true);

    // The engineer types "8,3x": nothing is sent, the line is marked invalid.
    patch({ invalid: INVALID_READING });

    // The status send answers ok.
    answer({ ok: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(state.save).toBe("saved");
    expect(saveView(state)).toEqual({ kind: "error", text: INVALID_READING });

    // Fixing the reading clears the flag and sends it.
    patch({ save: "saving", problem: null, invalid: null });
    sender.send("meets 8.3");
    answer({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(saveView(state)).toEqual({ kind: "saved", text: "Saved" });
  });
});

/** One send in flight per line, and the newest state always sent last (review of #527, must-fix 2). */
import { describe, expect, it } from "vitest";
import { LatestOnlySender, type SendOutcome } from "../line-sender";

/** A post whose answers the test releases by hand, in any order. */
function manualPost() {
  const calls: { value: string; answer: (o: SendOutcome) => void; fail: (e: unknown) => void }[] = [];
  const post = (value: string) =>
    new Promise<SendOutcome>((answer, fail) => {
      calls.push({ value, answer, fail });
    });
  return { calls, post };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("LatestOnlySender", () => {
  it("keeps one send in flight, and sends only the newest waiting value after it", async () => {
    const { calls, post } = manualPost();
    const settled: SendOutcome[] = [];
    const sender = new LatestOnlySender(post, (o) => settled.push(o));
    sender.send("fails");
    sender.send("fails + comment");
    sender.send("fails + longer comment");
    expect(calls.map((c) => c.value)).toEqual(["fails"]);
    expect(sender.busy).toBe(true);
    calls[0].answer({ ok: true });
    await tick();
    // The middle value was replaced while waiting; the newest goes next.
    expect(calls.map((c) => c.value)).toEqual(["fails", "fails + longer comment"]);
    expect(settled).toEqual([]);
    calls[1].answer({ ok: true });
    await tick();
    expect(settled).toEqual([{ ok: true }]);
    expect(sender.busy).toBe(false);
  });

  it("sends the waiting value even when the send before it failed, and reports only the newest answer", async () => {
    const { calls, post } = manualPost();
    const settled: SendOutcome[] = [];
    const sender = new LatestOnlySender(post, (o) => settled.push(o), () => ({ ok: false, problem: "offline" }));
    sender.send("a");
    sender.send("b");
    calls[0].fail(new TypeError("network"));
    await tick();
    expect(calls.map((c) => c.value)).toEqual(["a", "b"]);
    calls[1].answer({ ok: false, problem: "refused" });
    await tick();
    expect(settled).toEqual([{ ok: false, problem: "refused" }]);
  });

  it("reports a failure of the newest send through its own handler", async () => {
    const { calls, post } = manualPost();
    const settled: SendOutcome[] = [];
    const sender = new LatestOnlySender(post, (o) => settled.push(o), () => ({ ok: false, problem: "offline" }));
    sender.send("a");
    calls[0].fail(new TypeError("network"));
    await tick();
    expect(settled).toEqual([{ ok: false, problem: "offline" }]);
    // A retry after that is sent at once.
    sender.send("a");
    expect(calls).toHaveLength(2);
  });
});

describe("LatestOnlySender and the line's revision", () => {
  it("sends the revision it last saw, taking each saved answer's", async () => {
    const sent: number[] = [];
    let next = 4;
    const sender = new LatestOnlySender<string>(
      async (_value, revision) => {
        sent.push(revision);
        return { ok: true, revision: ++next };
      },
      () => {},
      undefined,
      4,
    );
    sender.send("a");
    await tick();
    sender.send("b");
    await tick();
    expect(sent).toEqual([4, 5]);
    expect(sender.revision).toBe(6);
  });

  it("shows a conflict instead of retrying, drops the waiting change, and sends nothing more", async () => {
    const { calls, post } = manualPost();
    const settled: SendOutcome[] = [];
    const sender = new LatestOnlySender(post, (o) => settled.push(o));
    sender.send("meets");
    sender.send("meets + comment");
    const conflict = { ok: false as const, problem: "Changed on another device.", conflict: true };
    calls[0].answer(conflict);
    await tick();
    expect(calls).toHaveLength(1);
    expect(settled).toEqual([conflict]);
    sender.send("fails");
    expect(calls).toHaveLength(1);
    expect(settled).toEqual([conflict, conflict]);
  });
});

/**
 * invoke's own checks on a file (ADR-006 decision 12), whatever form handed
 * it over: it sends a declared file alone as multipart/form-data, refuses a
 * missing file, a type the action does not accept and one larger than it
 * accepts without sending anything, and never sends a file for an action
 * that declares none. action-host.test.tsx runs the same through the kit's
 * form.
 */
import { describe, expect, it, vi } from "vitest";
import type { PreparedAction } from "../../server/prepare";
import { fileRefusal, invoke } from "../invoke";

const COMMUNITY = "00000000-0000-4000-8000-0000000000c7";
const LOGO = { field: "file", label: "Logo image", accept: ["image/png", "image/jpeg", "image/svg+xml"], maxBytes: 2 * 1024 * 1024 };

function prepared(file?: typeof LOGO): PreparedAction {
  return {
    type: "prepared",
    spec: { type: "spec", id: "billing.upload-invoice-logo", title: "Upload invoice logo", confirm: "none", inputVersion: 1, input: { type: "object", properties: {} }, ...(file ? { file } : {}) },
    confirm: "none",
    method: "POST",
    path: `/api/communities/${COMMUNITY}/invoice-logo`,
    bound: {},
    ceremony: null,
    tone: "neutral",
    prepareAgainOn: [],
  };
}
const image = (bytes: number, type = "image/png") => new File([new Uint8Array(bytes)], "logo", { type });
const answering = () =>
  vi.fn(async (url: string, init: RequestInit) => {
    void url;
    void init;
    return Response.json({ logo_storage_path: "x" });
  });

describe("invoke with a file", () => {
  it("sends the file alone as multipart/form-data, with no content type of its own", async () => {
    const fetch = answering();
    const file = image(1024);
    const result = await invoke(prepared(LOGO), { stray: "value" }, { level: "none", file }, fetch);
    expect(result).toEqual({ type: "result", ok: true });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`/api/communities/${COMMUNITY}/invoice-logo`);
    expect(init.headers).toEqual({});
    const body = init.body as FormData;
    expect([...body.keys()]).toEqual(["file"]);
    expect(body.get("file")).toBeInstanceOf(File);
  });

  it.each([
    ["no file", undefined, "gui_file_missing", "Choose a file."],
    ["a type the action does not accept", image(10, "image/gif"), "gui_file_type", "This type of file is not accepted. Choose one of: image/png, image/jpeg, image/svg+xml."],
    ["a file with no type", image(10, ""), "gui_file_type", "This type of file is not accepted. Choose one of: image/png, image/jpeg, image/svg+xml."],
    ["a file one byte over the largest", image(2 * 1024 * 1024 + 1), "gui_file_too_large", "This file is too large. The largest accepted is 2 MB."],
  ])("refuses %s at the file's field, sending nothing", async (_name, file, code, message) => {
    const fetch = answering();
    const result = await invoke(prepared(LOGO), null, { level: "none", file }, fetch);
    expect(result).toEqual({ type: "result", ok: false, status: 0, code, message, field: "file" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts a file of exactly the largest size", () => {
    expect(fileRefusal(LOGO, image(2 * 1024 * 1024))).toBeNull();
  });

  it("sends JSON, and no file, for an action that declares none", async () => {
    const fetch = answering();
    await invoke(prepared(), { name: "x" }, { level: "none", file: image(10) }, fetch);
    const [, init] = fetch.mock.calls[0];
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(String(init.body))).toEqual({ name: "x" });
  });
});

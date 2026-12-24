import { describe, expect, it } from "vitest";
import { mergeDraft, keepMine } from "./draftMerge";

const base = { a: { x: 1, y: 2 }, list: [{ n: 1 }, { n: 2 }], z: "k" };

describe("mergeDraft", () => {
  it("reapplies my edit on a different path on top of theirs", () => {
    const mine = { ...base, a: { x: 5, y: 2 } };
    const theirs = { ...base, z: "chat" };
    const { merged, conflicts } = mergeDraft(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(merged).toEqual({ a: { x: 5, y: 2 }, list: base.list, z: "chat" });
  });

  it("reports the same path changed to different values and keeps theirs", () => {
    const mine = { ...base, z: "me" };
    const theirs = { ...base, z: "chat" };
    const { merged, conflicts } = mergeDraft(base, mine, theirs);
    expect(conflicts).toEqual([{ path: "z", mine: "me", theirs: "chat" }]);
    expect((merged as typeof base).z).toBe("chat");
    expect((keepMine(merged, conflicts[0]) as typeof base).z).toBe("me");
  });

  it("is not a conflict when both made the same change", () => {
    const { conflicts } = mergeDraft(base, { ...base, z: "same" }, { ...base, z: "same" });
    expect(conflicts).toEqual([]);
  });

  it("keeps an account the chat appended while I edited another list item", () => {
    const mine = { ...base, list: [{ n: 9 }, { n: 2 }] };
    const theirs = { ...base, list: [{ n: 1 }, { n: 2 }, { n: 3 }] };
    const { merged, conflicts } = mergeDraft(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect((merged as typeof base).list).toEqual([{ n: 9 }, { n: 2 }, { n: 3 }]);
  });

  it("handles a field I added and one I removed", () => {
    const mine = { ...base, w: 1, a: { x: 1 } };
    const { merged } = mergeDraft(base, mine, base);
    expect(merged).toEqual({ a: { x: 1 }, list: base.list, z: "k", w: 1 });
  });

  it("does not change its inputs", () => {
    const theirs = { ...base, z: "chat" };
    const before = JSON.stringify(theirs);
    mergeDraft(base, { ...base, a: { x: 7, y: 2 } }, theirs);
    expect(JSON.stringify(theirs)).toBe(before);
  });
});

import { afterEach, expect, test, vi } from "vitest";
import { runProjection, runVersion, wasCached, type Scenario } from "./api";
import { RESULT, SAMPLE } from "./testFixtures";

afterEach(() => vi.unstubAllGlobals());

function reply(cache: string | null) {
  const headers: Record<string, string> = cache ? { "X-Cache": cache } : {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(RESULT), { status: 200, headers })),
  );
}

test("a run answered with X-Cache: hit is marked cached", async () => {
  reply("hit");
  const r = await runProjection(SAMPLE as Scenario);
  expect(wasCached(r)).toBe(true);
  expect(r.start_year).toBe(RESULT.start_year);
});

test("a miss, or no header, is not cached", async () => {
  reply("miss");
  expect(wasCached(await runProjection(SAMPLE as Scenario))).toBe(false);
  reply(null);
  expect(wasCached(await runVersion(1, 1))).toBe(false);
  expect(wasCached(null)).toBe(false);
});

test("a saved-version run honours the header too", async () => {
  reply("hit");
  expect(wasCached(await runVersion(1, 1))).toBe(true);
});

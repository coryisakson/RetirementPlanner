// Test-only: an in-memory stand-in for the /api routes, installed as the fetch mock.
import { vi, type MockInstance } from "vitest";
import type { PlanDetail, Scenario, VersionDetail, VersionDiff } from "./api";
import { LEVERS, LOCATIONS, RESULT, SAMPLE, TIMELINES } from "./testFixtures";

interface FakePlan {
  detail: PlanDetail;
  scenarios: Map<number, Scenario>;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

export interface FakeServer {
  plans: Map<number, FakePlan>;
  addPlan: (name: string, scenario?: Scenario) => PlanDetail;
  saveVersion: (id: number, scenario: Scenario, note?: string) => void;
  run: () => Response;
  diff: VersionDiff | null;
  fetchMock: MockInstance<typeof fetch>;
}

export function fakeServer(): FakeServer {
  const plans = new Map<number, FakePlan>();
  let nextId = 1;
  let clock = 0;
  const now = () => new Date(Date.UTC(2026, 10, 30, 12, clock++)).toISOString();

  const saveVersion = (id: number, scenario: Scenario, note = "") => {
    const p = plans.get(id)!;
    const number = p.detail.versions.length + 1;
    p.scenarios.set(number, structuredClone(scenario));
    p.detail.versions.push({ number, label: "", note, schema_version: 1, created_at: now() });
    p.detail.latest_version = number;
    p.detail.version_count = number;
    p.detail.draft = null;
    p.detail.has_draft = false;
  };

  const addPlan = (name: string, scenario: Scenario = SAMPLE) => {
    const id = nextId++;
    const t = now();
    const detail: PlanDetail = {
      id,
      name,
      notes: "",
      archived: false,
      created_at: t,
      updated_at: t,
      version_count: 0,
      latest_version: null,
      has_draft: false,
      versions: [],
      draft: null,
    };
    plans.set(id, { detail, scenarios: new Map() });
    saveVersion(id, scenario);
    return detail;
  };

  const version = (id: number, n: number): VersionDetail => ({
    ...plans.get(id)!.detail.versions[n - 1],
    plan_id: id,
    scenario: plans.get(id)!.scenarios.get(n)!,
  });

  const server: FakeServer = {
    plans,
    addPlan,
    saveVersion,
    run: () => json(RESULT),
    diff: null,
    fetchMock: undefined as unknown as MockInstance<typeof fetch>,
  };

  server.fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://test");
    const path = url.pathname;
    const method = init?.method ?? "GET";
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
    let m: RegExpExecArray | null;

    if (path === "/api/health") return json({ status: "ok", engine_version: "0.0.1" });
    if (path === "/api/projection/sample") return json(SAMPLE);
    if (path === "/api/projection/run") return server.run();
    if (path === "/api/plans" && method === "GET") {
      const all = url.searchParams.get("include_archived") === "true";
      return json([...plans.values()].map((p) => p.detail).filter((d) => all || !d.archived));
    }
    if (path === "/api/plans" && method === "POST") {
      const b = body as { name: string; scenario: Scenario };
      return json(addPlan(b.name, b.scenario), 201);
    }
    if (path === "/api/plans/import" && method === "POST") {
      const b = body as {
        format?: string;
        plan: { name: string };
        versions: { scenario: Scenario }[];
      };
      if (b.format !== "retirement-planner.plan")
        return json({ detail: [{ loc: ["body", "format"], msg: "not a plan export" }] }, 422);
      const d = addPlan(b.plan.name, b.versions[0].scenario);
      return json(d, 201);
    }
    if ((m = /^\/api\/plans\/(\d+)$/.exec(path))) {
      const p = plans.get(Number(m[1]));
      if (!p) return json({ detail: "plan not found" }, 404);
      if (method === "PATCH") Object.assign(p.detail, body);
      if (method === "DELETE") {
        plans.delete(p.detail.id);
        return new Response(null, { status: 204 });
      }
      return json(p.detail);
    }
    if ((m = /^\/api\/plans\/(\d+)\/draft$/.exec(path))) {
      const p = plans.get(Number(m[1]))!;
      if (method === "PUT") {
        const b = body as { scenario: Scenario; base_version: number };
        p.detail.draft = { scenario: b.scenario, base_version: b.base_version, updated_at: now() };
        p.detail.has_draft = true;
      } else {
        p.detail.draft = null;
        p.detail.has_draft = false;
      }
      return json(p.detail);
    }
    if ((m = /^\/api\/plans\/(\d+)\/versions$/.exec(path)) && method === "POST") {
      const id = Number(m[1]);
      const b = body as { scenario: Scenario; note: string };
      saveVersion(id, b.scenario, b.note);
      return json(version(id, plans.get(id)!.detail.latest_version!), 201);
    }
    if ((m = /^\/api\/plans\/(\d+)\/versions\/(\d+)$/.exec(path))) {
      return json(version(Number(m[1]), Number(m[2])));
    }
    if ((m = /^\/api\/plans\/(\d+)\/versions\/(\d+)\/restore$/.exec(path))) {
      const id = Number(m[1]);
      const n = Number(m[2]);
      saveVersion(id, plans.get(id)!.scenarios.get(n)!, `Restored from version ${n}`);
      return json(version(id, plans.get(id)!.detail.latest_version!), 201);
    }
    if (/^\/api\/plans\/\d+\/versions\/\d+\/run$/.test(path)) return server.run();
    if (/^\/api\/plans\/\d+\/diff$/.test(path)) return json(server.diff);
    if (
      path === "/api/strategies/levers" ||
      /^\/api\/plans\/\d+\/versions\/\d+\/levers$/.test(path)
    )
      return json(LEVERS, path.startsWith("/api/plans") ? 201 : 200);
    if (path === "/api/strategies/compare") {
      const b = body as { a: unknown; b: unknown };
      return json({
        a: { strategy: b.a, summary: RESULT.summary, chosen: null },
        b: {
          strategy: b.b,
          summary: { ...RESULT.summary, strategy: "Proportional", score: "10000" },
          chosen: null,
        },
        score_difference: "-1747",
        better: "b",
      });
    }
    if (path === "/api/locations" && method === "GET") return json(LOCATIONS);
    if (path === "/api/locations" && method === "POST")
      return json({ profile: body, builtin: false, unverified: [], assumptions: [] }, 201);
    if (path === "/api/strategies/timelines") return json(TIMELINES);
    return json({ detail: "Not found" }, 404);
  });

  return server;
}

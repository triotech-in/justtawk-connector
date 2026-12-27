import { describe, expect, test } from "vitest";
import { ME, callTool, connect, mcp, setup } from "./helpers.js";

describe("0.3 project tools", () => {
  const pmSetup = () => {
    const s = setup();
    const o = s.jt.overrides;
    o.set("GET /pm/projects/ABC/versions", () => ({ status: 200, body: { data: [{ _id: "v1", name: "1.0", status: "unreleased" }, { _id: "v2", name: "1.1", status: "unreleased" }] } }));
    o.set("POST /pm/versions/v1/release", (c) => ({ status: 200, body: { data: c.body.force || c.body.moveUnresolvedTo ? { released: true } : { released: false, warning: "1 unresolved", unresolved: [{ key: "ABC-12", summary: "Fix login" }] } } }));
    o.set("POST /pm/issues/bulk", (c) => ({ status: 200, body: { data: c.body.ids.map((id: string) => ({ id, ok: true })) } }));
    o.set("GET /pm/projects/ABC/sprints", () => ({ status: 200, body: { data: [{ _id: "sp7", name: "Sprint 7", status: "active" }, { _id: "sp8", name: "Sprint 8", status: "future" }] } }));
    o.set("POST /pm/sprints/sp7/complete", () => ({ status: 200, body: { data: { sprint: { _id: "sp7", name: "Sprint 7", status: "completed" } } } }));
    o.set("POST /pm/issues/ABC-12/clone", () => ({ status: 400, body: { message: "Unknown assignee" } }));
    return s;
  };

  test("release does not force by default and says what is unfinished", async () => {
    const { app, jt } = pmSetup();
    const { accessToken } = await connect(app);
    const out = JSON.parse((await callTool(app, accessToken, "pm_manage_release", { project: "ABC", action: "release", version: "1.0" })).text);
    expect(out.result).toContain("NOT released");
    expect(out.unfinished).toEqual(["ABC-12 Fix login"]);
    await callTool(app, accessToken, "pm_manage_release", { project: "ABC", action: "release", version: "1.0", move_unresolved_to: "1.1" });
    expect(jt.calls.filter((c) => c.path === "/pm/versions/v1/release")[1].body).toEqual({ moveUnresolvedTo: "v2" });
  });

  test("bulk update maps friendly values to JustTawk operations", async () => {
    const { app, jt } = pmSetup();
    const { accessToken } = await connect(app);
    await callTool(app, accessToken, "pm_bulk_update", { keys: ["ABC-12"], change: "priority", value: "high" });
    await callTool(app, accessToken, "pm_bulk_update", { keys: ["ABC-12"], change: "sprint", value: "backlog" });
    await callTool(app, accessToken, "pm_bulk_update", { keys: ["ABC-12"], change: "flag", value: "false" });
    const bodies = jt.calls.filter((c) => c.path === "/pm/issues/bulk").map((c) => c.body);
    expect(bodies[0]).toMatchObject({ op: "priority", params: { priorityId: "p1" } });
    expect(bodies[1]).toMatchObject({ op: "sprint", params: { sprintId: null } });
    expect(bodies[2]).toMatchObject({ op: "flag", params: { flagged: false } });
  });

  test("completing a sprint can move open work to a named future sprint", async () => {
    const { app, jt } = pmSetup();
    const { accessToken } = await connect(app);
    const r = await callTool(app, accessToken, "pm_manage_sprint", { project: "ABC", action: "complete", sprint: "Sprint 7", move_open_to: "Sprint 8" });
    expect(r.isError).toBeFalsy();
    expect(jt.calls.find((c) => c.path === "/pm/sprints/sp7/complete")!.body).toEqual({ moveTo: "sp8" });
  });

  test("the JustTawk clone bug gets a clear explanation", async () => {
    const { app } = pmSetup();
    const { accessToken } = await connect(app);
    const r = await callTool(app, accessToken, "pm_clone_issue", { key: "ABC-12" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("known JustTawk bug");
  });
});

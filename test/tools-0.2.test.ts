import { describe, expect, test } from "vitest";
import { callTool, connect, mcp, setup } from "./helpers.js";

process.env.MCP_LOG_SILENT = "true";

describe("0.2 tools", () => {
  test("new tools are listed; change tools hidden when read-only", async () => {
    const { app } = setup();
    const rw = (await connect(app)).accessToken;
    const names = ((await mcp(app, rw, "tools/list")).body.result.tools as any[]).map((t) => t.name);
    for (const n of ["pm_daily_summary", "pm_board", "pm_sprints", "pm_sprint_issues", "pm_create_subtask", "pm_link_issues", "pm_watch_issue"]) expect(names).toContain(n);
    expect(names.length).toBeGreaterThanOrEqual(31);
    const ro = (await connect(app, { allowWrite: false })).accessToken;
    const roNames = ((await mcp(app, ro, "tools/list")).body.result.tools as any[]).map((t) => t.name);
    for (const n of ["pm_sprint_issues", "pm_create_subtask", "pm_link_issues", "pm_watch_issue"]) expect(roNames).not.toContain(n);
  });

  test("daily summary groups by issue, names statuses and marks connector changes", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    const out = JSON.parse((await callTool(app, accessToken, "pm_daily_summary", { project: "ABC", since: "2d" })).text);
    expect(out.totalChanges).toBe(2);
    expect(out.byPerson).toEqual({ "Sam Patel": 1, "Dev Person": 1 });
    expect(out.issues[0].changes[0]).toMatchObject({ from: "To Do", to: "In Review", by: "Sam Patel" });
    expect(out.issues[0].changes[1].viaConnector).toBe(true);
    const q = jt.calls.find((x) => x.path === "/pm/projects/ABC/activity")!.query;
    expect(Date.now() - new Date(q.from).getTime()).toBeGreaterThan(47 * 3600 * 1000);
  });

  test("daily summary rejects a bad date clearly", async () => {
    const { app } = setup();
    const { accessToken } = await connect(app);
    const r = await callTool(app, accessToken, "pm_daily_summary", { since: "yesterdayish" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("is not a date");
  });

  test("board shows columns, WIP and flagged cards", async () => {
    const { app } = setup();
    const { accessToken } = await connect(app);
    const out = JSON.parse((await callTool(app, accessToken, "pm_board", { project: "ABC" })).text);
    expect(out.columns[0]).toMatchObject({ column: "In Review", total: 5, wipLimit: 3, overWip: true });
    expect(out.columns[0].cards[0]).toMatchObject({ key: "ABC-12", status: "In Review", flagged: true });
  });

  test("sprints: active with progress; add/remove issues by key", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    const act = JSON.parse((await callTool(app, accessToken, "pm_sprints", { project: "abc" })).text);
    expect(act[0]).toMatchObject({ sprint: "Sprint 7", project: "ABC", progress: { issues: 10, done: 4 } });
    const r = JSON.parse((await callTool(app, accessToken, "pm_sprint_issues", { project: "ABC", sprint: "sprint 7", add: ["ABC-12"] })).text);
    expect(r.results).toEqual([{ issue: "ABC-12", ok: true }]);
    expect(jt.calls.find((x) => x.path === "/pm/sprints/sp7/issues")!.body).toEqual({ add: ["i1"], remove: [] });
  });

  test("sub-task uses the sub-task type and the parent's project", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    const out = JSON.parse((await callTool(app, accessToken, "pm_create_subtask", { parent: "ABC-12", summary: "Write tests" })).text);
    expect(out.created).toBe("ABC-13");
    expect(jt.calls.find((x) => x.method === "POST" && x.path === "/pm/projects/ABC/issues")!.body).toMatchObject({ summary: "Write tests", parentId: "i1", typeId: "t3" });
  });

  test("links accept outward and inward wording", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    expect((await callTool(app, accessToken, "pm_link_issues", { key: "ABC-12", link: "is blocked by", other: "ABC-10" })).text).toBe("ABC-12 is blocked by ABC-10.");
    expect(jt.calls.find((x) => x.path === "/pm/issues/ABC-12/links")!.body).toEqual({ linkTypeId: "l1", targetKey: "ABC-10", direction: "inward" });
    const bad = await callTool(app, accessToken, "pm_link_issues", { key: "ABC-12", link: "loves", other: "ABC-10" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("blocks, is blocked by");
  });

  test("watch and unwatch", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    expect((await callTool(app, accessToken, "pm_watch_issue", { key: "ABC-12", watch: true })).text).toBe("Watching ABC-12.");
    expect((await callTool(app, accessToken, "pm_watch_issue", { key: "ABC-12", watch: false })).text).toBe("Stopped watching ABC-12.");
    expect(jt.calls.filter((x) => x.path === "/pm/issues/ABC-12/watch").map((x) => x.method)).toEqual(["POST", "DELETE"]);
  });
});

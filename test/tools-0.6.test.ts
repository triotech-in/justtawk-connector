import { describe, expect, test } from "vitest";
import { callTool, connect, mcp, setup } from "./helpers.js";
import { projectKey } from "../src/tools/pm-boards.js";

process.env.MCP_LOG_SILENT = "true";

const ok = (data: unknown, status = 200) => () => ({ status, body: { data } });

const fake = () => {
  const s = setup();
  s.jt.overrides.set("GET /pm/config/templates", ok([{ _id: "tpl", key: "kanban" }]));
  s.jt.overrides.set("GET /pm/config/statuses", ok([{ _id: "s1", name: "To Do", category: "todo" }, { _id: "s2", name: "In Review", category: "in_progress" }]));
  let n = 0;
  s.jt.overrides.set("POST /pm/config/statuses", (c) => ({ status: 201, body: { data: { _id: `new${++n}`, ...c.body } } }));
  s.jt.overrides.set("POST /pm/projects", (c) => ({ status: 201, body: { data: { key: c.body.key, visibility: c.body.visibility } } }));
  s.jt.overrides.set("GET /pm/projects/LP", ok({ workflowId: "wf1", boards: [{ _id: "bd1", isDefault: true }] }));
  s.jt.overrides.set("PUT /pm/workflows/wf1", ok({}));
  s.jt.overrides.set("PATCH /pm/boards/bd1", ok({}));
  return s;
};
const args = { name: "Launch Plan", columns: ["To Do", "Setup", "Live"] };
const writes = (s: ReturnType<typeof setup>) => s.jt.calls.filter((c) => c.method !== "GET" && c.path.startsWith("/pm/"));

describe("0.6 create board", () => {
  test("creates the project, its workflow and its columns", async () => {
    const s = fake();
    const { accessToken } = await connect(s.app);
    const r = await callTool(s.app, accessToken, "pm_create_board", args);
    expect(r.isError, r.text).toBeFalsy();
    expect(JSON.parse(r.text)).toMatchObject({ key: "LP", finished_column: "Live", visibility: "private" });
    expect(writes(s).map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /pm/config/statuses", "POST /pm/config/statuses", "POST /pm/projects", "PUT /pm/workflows/wf1", "PATCH /pm/boards/bd1",
    ]);
    const [setupStatus, liveStatus, , wf, board] = writes(s);
    expect([setupStatus.body.category, liveStatus.body.category]).toEqual(["in_progress", "done"]);
    expect(wf.body.statusIds).toEqual(["s1", "new1", "new2"]);
    expect(wf.body.initialStatusId).toBe("s1");
    expect(board.body.columns.map((x: any) => x.name)).toEqual(args.columns);
    expect(board.body.backlogEnabled).toBe(false);
  });

  test("writes nothing when a check fails", async () => {
    const s = fake();
    s.jt.overrides.set("GET /pm/projects", ok([{ name: "launch plan", key: "X" }]));
    const { accessToken } = await connect(s.app);
    expect((await callTool(s.app, accessToken, "pm_create_board", args)).isError).toBe(true);
    expect((await callTool(s.app, accessToken, "pm_create_board", { name: "Other", columns: ["A", "a"] })).isError).toBe(true);
    expect((await callTool(s.app, accessToken, "pm_create_board", { name: "Other", columns: ["To Do", "In Review"] })).isError).toBe(true);
    s.jt.overrides.set("GET /pm/config/statuses", ok([{ _id: "s9", name: "Live", category: "done" }]));
    const r = await callTool(s.app, accessToken, "pm_create_board", { name: "Other", columns: ["Live", "Closed"] });
    expect(r.text).toContain("Live");
    expect(r.isError).toBe(true);
    expect(writes(s)).toEqual([]);
  });

  test("says so when the columns fail after the project exists", async () => {
    const s = fake();
    s.jt.overrides.set("PUT /pm/workflows/wf1", () => ({ status: 403, body: { message: "no settings permission" } }));
    const { accessToken } = await connect(s.app);
    const r = await callTool(s.app, accessToken, "pm_create_board", args);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Do not create it again");
  });

  test("keys avoid ones in use; read-only connections do not get the tool", async () => {
    expect(projectKey("Launch Plan", ["LP"])).toBe("LP2");
    expect(projectKey("Live Clients", [])).toBe("LC");
    const s = fake();
    const { accessToken } = await connect(s.app, { allowWrite: false });
    const list = await mcp(s.app, accessToken, "tools/list");
    expect(list.body.result.tools.map((t: any) => t.name)).not.toContain("pm_create_board");
  });
});

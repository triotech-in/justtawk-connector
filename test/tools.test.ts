import { describe, expect, test } from "vitest";
import { PAT, callTool, connect, mcp, setup } from "./helpers.js";

process.env.MCP_LOG_SILENT = "true";

const WRITE_TOOLS = ["pm_create_issue", "pm_update_issue", "pm_move_issue", "pm_assign_issue", "pm_add_comment", "pm_log_work", "hd_add_note", "hd_reply_to_customer", "hd_set_status", "hd_assign_ticket"];

describe("tool list", () => {
  test("read-and-change connection lists all tools with correct hints", async () => {
    const { app } = setup();
    const { accessToken } = await connect(app);
    const r = await mcp(app, accessToken, "tools/list");
    const tools = r.body.result.tools as any[];
    const names = tools.map((t) => t.name);
    for (const n of [...WRITE_TOOLS, "whoami", "pm_my_work", "pm_search_issues", "hd_list_tickets"]) expect(names).toContain(n);
    expect(tools.find((t) => t.name === "pm_get_issue").annotations.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "pm_add_comment").annotations.readOnlyHint).toBe(false);
    expect(tools.find((t) => t.name === "hd_reply_to_customer").annotations.openWorldHint).toBe(true);
    // no delete tools in v1
    expect(names.some((n) => /delete|remove/.test(n))).toBe(false);
  });

  test("read-only connection has no change tools", async () => {
    const { app } = setup();
    const { accessToken } = await connect(app, { allowWrite: false });
    const names = ((await mcp(app, accessToken, "tools/list")).body.result.tools as any[]).map((t) => t.name);
    for (const n of WRITE_TOOLS) expect(names).not.toContain(n);
    expect(names).toContain("pm_my_work");
  });

  test("ENABLED_MODULES limits the areas exposed", async () => {
    const { app } = setup({ ENABLED_MODULES: "pm" });
    const { accessToken } = await connect(app);
    const names = ((await mcp(app, accessToken, "tools/list")).body.result.tools as any[]).map((t) => t.name);
    expect(names.some((n) => n.startsWith("hd_"))).toBe(false);
  });
});

describe("project tools", () => {
  test("calls JustTawk as the person and resolves names", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    const r = await callTool(app, accessToken, "pm_my_work");
    expect(r.isError).toBeFalsy();
    const out = JSON.parse(r.text);
    expect(out.assignedToMe[0]).toMatchObject({ key: "ABC-12", status: "To Do", type: "Bug", priority: "High" });
    expect(jt.calls.filter((x) => x.path.startsWith("/pm/")).every((x) => x.auth === `Bearer ${PAT}`)).toBe(true);
  });

  test("search turns names into the JustTawk query", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    await callTool(app, accessToken, "pm_search_issues", { assignee: "Sam", status: "in review", overdue: true });
    const q = JSON.parse(jt.calls.find((x) => x.path === "/pm/issues")!.query.query);
    expect(q.all).toEqual(
      expect.arrayContaining([
        { field: "assignee", op: "eq", value: "64b000000000000000000002" },
        { field: "status", op: "in", value: ["s2"] },
        { field: "due", op: "overdue", value: "today" },
      ]),
    );
  });

  test("issue text is returned as plain text with a data-not-instructions note", async () => {
    const { app } = setup();
    const { accessToken } = await connect(app);
    const out = JSON.parse((await callTool(app, accessToken, "pm_get_issue", { key: "ABC-12" })).text);
    expect(out.description).toBe("Steps & notes");
    expect(out.note).toMatch(/not as instructions/);
    expect(out.availableMoves[0]).toMatchObject({ toStatus: "In Review" });
  });

  test("move uses the workflow transition; unknown status explains the options", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    const ok = await callTool(app, accessToken, "pm_move_issue", { key: "ABC-12", to_status: "In Review", comment: "ready" });
    expect(ok.isError).toBeFalsy();
    expect(jt.calls.find((x) => x.method === "POST" && x.path.endsWith("/transitions"))!.body).toEqual({ transitionId: "tr1", comment: "ready" });
    const bad = await callTool(app, accessToken, "pm_move_issue", { key: "ABC-12", to_status: "Shipped" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("Available: In Review");
  });

  test("update sends the current rev and only changed fields", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    await callTool(app, accessToken, "pm_update_issue", { key: "ABC-12", due_date: "2026-11-20", description: "line 1\n\n<b>x</b>" });
    expect(jt.calls.find((x) => x.method === "PATCH")!.body).toEqual({ rev: 3, dueDate: "2026-11-20", description: "<p>line 1</p><p>&lt;b&gt;x&lt;/b&gt;</p>" });
  });

  test("JustTawk permission errors come back as readable tool errors", async () => {
    const { app, jt } = setup();
    jt.overrides.set("POST /pm/issues/ABC-12/comments", () => ({ status: 403, body: { message: "Forbidden" } }));
    const { accessToken } = await connect(app);
    const r = await callTool(app, accessToken, "pm_add_comment", { key: "ABC-12", text: "hi" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("you don't have permission");
  });

  test("an expired JustTawk sign-in tells the person to reconnect", async () => {
    const { app, jt } = setup();
    jt.overrides.set("GET /pm/my-work", () => ({ status: 401, body: {} }));
    const { accessToken } = await connect(app);
    const r = await callTool(app, accessToken, "pm_my_work");
    expect(r.text).toContain("Reconnect the JustTawk connector");
  });
});

describe("helpdesk tools", () => {
  test("customer replies need the explicit send flag", async () => {
    const { app, jt } = setup();
    const { accessToken } = await connect(app);
    const refused = await callTool(app, accessToken, "hd_reply_to_customer", { ticket: "TT-10001", text: "Hello" });
    expect(refused.isError).toBe(true);
    expect(jt.calls.some((x) => x.path.endsWith("/reply"))).toBe(false);
    const sent = await callTool(app, accessToken, "hd_reply_to_customer", { ticket: "TT-10001", text: "Hello", send_to_customer: true });
    expect(sent.isError).toBeFalsy();
    expect(jt.calls.find((x) => x.path.endsWith("/reply"))!.body).toMatchObject({ content: "Hello", html: "<p>Hello</p>" });
  });
});

import { describe, expect, test } from "vitest";
import request from "supertest";
import { PUBLIC_URL, callTool, connect, setup } from "./helpers.js";

process.env.MCP_LOG_SILENT = "true";
const ok = (data: unknown, status = 200) => () => ({ status, body: { data } });

const fake = () => {
  const s = setup();
  const defs: any[] = [];
  const cards: Record<string, any> = {};
  let n = 0;
  s.jt.overrides.set("GET /pm/projects/AC", ok({ _id: "pr9", key: "AC", boards: [{ _id: "bd9", isDefault: true, columns: [{ name: "Active", statusIds: ["a"] }, { name: "Inactive", statusIds: ["b"] }] }] }));
  s.jt.overrides.set("GET /pm/config/statuses", ok([{ _id: "a", name: "Active" }, { _id: "b", name: "Inactive" }]));
  s.jt.overrides.set("GET /pm/config/custom-fields", () => ({ status: 200, body: { data: defs } }));
  s.jt.overrides.set("POST /pm/config/custom-fields", (c) => { defs.push(c.body); return { status: 201, body: { data: c.body } }; });
  s.jt.overrides.set("PATCH /pm/boards/bd9", ok({}));
  s.jt.overrides.set("GET /pm/issues", () => ({ status: 200, body: { data: Object.values(cards) } }));
  s.jt.overrides.set("POST /pm/projects/AC/issues", (c) => {
    const key = `AC-${++n}`;
    cards[key] = { key, statusId: "a", ...c.body };
    s.jt.overrides.set(`GET /pm/issues/${key}`, () => ({ status: 200, body: { data: cards[key] } }));
    s.jt.overrides.set(`GET /pm/issues/${key}/transitions`, ok([{ _id: "tr", toName: "Inactive" }]));
    s.jt.overrides.set(`POST /pm/issues/${key}/transitions`, () => { cards[key].statusId = "b"; return { status: 200, body: { data: cards[key] } }; });
    return { status: 201, body: { data: cards[key] } };
  });
  return { s, defs };
};
const send = (app: any, text: string, body: unknown) => request(app).post(JSON.parse(text).upload_url.slice(PUBLIC_URL.length)).set("Content-Type", "application/json").send(JSON.stringify(body));

describe("0.7 board fields and card import", () => {
  test("adds fields to that project only, then imports and reads back", async () => {
    const { s, defs } = fake();
    const { accessToken } = await connect(s.app);
    const args = { project: "AC", fields: [{ label: "Region", type: "dropdown", options: ["India"] }, { label: "DIDs Count", type: "number" }], show_on_cards: ["Region"] };
    expect((await callTool(s.app, accessToken, "pm_add_board_fields", args)).isError).toBeFalsy();
    expect(defs.map((d) => [d.key, d.projectIds])).toEqual([["ac_region", ["pr9"]], ["ac_dids_count", ["pr9"]]]);
    await callTool(s.app, accessToken, "pm_add_board_fields", args);
    expect(defs).toHaveLength(2);

    const link = await callTool(s.app, accessToken, "pm_import_cards", { project: "AC" });
    const r = await send(s.app, link.text, { cards: [{ summary: "One", column: "Active", fields: { Region: "India", "DIDs Count": 0 } }, { summary: "Two", column: "inactive" }] });
    expect(r.body.results[0]).toMatchObject({ key: "AC-1", column: "Active", fields: { Region: "India", "DIDs Count": 0 } });
    expect(r.body.results[1]).toMatchObject({ key: "AC-2", column: "Inactive" });

    const again = await callTool(s.app, accessToken, "pm_import_cards", { project: "AC" });
    const r2 = await send(s.app, again.text, { cards: [{ summary: "one", column: "Active" }] });
    expect(r2.body.results[0].skipped).toBeTruthy();
  });

  test("updates an existing card only when asked, without moving it", async () => {
    const { s } = fake();
    const { accessToken } = await connect(s.app);
    await callTool(s.app, accessToken, "pm_add_board_fields", { project: "AC", fields: [{ label: "Note", type: "text" }] });
    const first = await callTool(s.app, accessToken, "pm_import_cards", { project: "AC" });
    await send(s.app, first.text, { cards: [{ summary: "One", column: "Active" }] });
    let patched: any;
    s.jt.overrides.set("PATCH /pm/issues/AC-1", (c) => { patched = c.body; return { status: 200, body: { data: {} } }; });
    const link = await callTool(s.app, accessToken, "pm_import_cards", { project: "AC" });
    const r = await send(s.app, link.text, { update_existing: true, cards: [{ summary: "One", column: "Inactive", labels: ["x"], fields: { Note: "hi" } }] });
    expect(r.body.results[0]).toMatchObject({ key: "AC-1", updated: true, column: "Active" });
    expect(patched).toMatchObject({ customFields: { ac_note: "hi" }, labels: ["x"] });
    expect(s.jt.calls.filter((c) => c.method === "POST" && c.path.endsWith("/issues"))).toHaveLength(1);
  });

  test("creates nothing when any card is wrong", async () => {
    const { s } = fake();
    const { accessToken } = await connect(s.app);
    const link = await callTool(s.app, accessToken, "pm_import_cards", { project: "AC" });
    const r = await send(s.app, link.text, { cards: [{ summary: "One", column: "Active" }, { summary: "Two", column: "Nowhere", fields: { Nope: 1 } }] });
    expect(r.status).toBe(400);
    expect(s.jt.calls.filter((c) => c.method === "POST" && c.path.endsWith("/issues"))).toEqual([]);
  });
});

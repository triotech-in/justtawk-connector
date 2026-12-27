import request from "supertest";
import { describe, expect, test } from "vitest";
import { callTool, connect, mcp, setup } from "./helpers.js";

process.env.MCP_LOG_SILENT = "true";

const PNG = Buffer.from("89504e470d0a1a0a0000000d", "hex");
const path = (text: string) => new URL(JSON.parse(text).upload_url).pathname;
const send = (app: any, url: string, body: Buffer = PNG) => request(app).post(url).set("Content-Type", "application/octet-stream").send(body);

describe("0.5 attachments", () => {
  test("uploads once, as the person, in the files field", async () => {
    const forms: { url: string; auth: string; name: string; bytes: number; type: unknown }[] = [];
    const s = setup();
    s.jt.overrides.set("POST /pm/issues/ABC-12/attachments", () => ({ status: 201, body: { success: true, data: [] } }));
    const { accessToken } = await connect(s.app);
    const r = await callTool(s.app, accessToken, "pm_attach_file", { key: "ABC-12", file_name: "a/shot.png" });
    expect(r.isError).toBeFalsy();
    const url = path(r.text);

    const ok = await send(s.app, url);
    expect(ok.body).toEqual({ attached: true, issue: "ABC-12", file: "a_shot.png", bytes: PNG.length });
    const call = s.jt.calls.find((c) => c.path === "/pm/issues/ABC-12/attachments")!;
    expect(call.auth).toMatch(/^Bearer /);
    const file = (call.body as FormData).get("files") as File;
    expect(file.name).toBe("a_shot.png");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(PNG);

    expect((await send(s.app, url)).status).toBe(404);
  });

  test("passes JustTawk's refusal through and rejects bad names, issues and links", async () => {
    const s = setup();
    s.jt.overrides.set("POST /pm/issues/ABC-12/attachments", () => ({ status: 403, body: { message: "no issue.attach" } }));
    const { accessToken } = await connect(s.app);
    expect((await callTool(s.app, accessToken, "pm_attach_file", { key: "ABC-12", file_name: "noextension" })).isError).toBe(true);
    expect((await callTool(s.app, accessToken, "pm_attach_file", { key: "ABC-99", file_name: "a.png" })).isError).toBe(true);
    const r = await callTool(s.app, accessToken, "pm_attach_file", { key: "ABC-12", file_name: "a.png" });
    const refused = await send(s.app, path(r.text));
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain("permission");
    expect((await send(s.app, "/upload/nope")).status).toBe(404);
  });

  test("read-only connections do not get the tool", async () => {
    const { app } = setup();
    const { accessToken } = await connect(app, { allowWrite: false });
    const list = await mcp(app, accessToken, "tools/list");
    expect(list.body.result.tools.map((t: any) => t.name)).not.toContain("pm_attach_file");
  });
});

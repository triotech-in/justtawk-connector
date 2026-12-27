import { randomBytes } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import { Sealer } from "../src/crypto.js";

const k = () => randomBytes(32).toString("base64url");

describe("Sealer", () => {
  test("round-trips a payload", () => {
    const s = new Sealer([k()]);
    const t = s.seal("access", { a: 1 }, 60);
    expect(t.startsWith("jto_")).toBe(true);
    expect(s.open("access", t)).toMatchObject({ a: 1 });
  });

  test("a blob of one kind cannot be opened as another", () => {
    const s = new Sealer([k()]);
    const refresh = s.seal("refresh", { a: 1 }, 60);
    expect(s.open("access", refresh)).toBeNull();
    expect(s.open("access", "jto_" + refresh.slice(4))).toBeNull();
  });

  test("tampered, foreign and expired blobs are rejected", () => {
    const s = new Sealer([k()]);
    const t = s.seal("code", { a: 1 }, 60);
    const flipped = t.slice(0, -2) + (t.at(-2) === "A" ? "B" : "A") + t.at(-1);
    expect(s.open("code", flipped)).toBeNull();
    expect(new Sealer([k()]).open("code", t)).toBeNull();
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    expect(s.open("code", t)).toBeNull();
    vi.useRealTimers();
  });

  test("key rotation: old tokens still open while the old key is listed", () => {
    const oldKey = k();
    const t = new Sealer([oldKey]).seal("refresh", { a: 1 }, 60);
    expect(new Sealer([k(), oldKey]).open("refresh", t)).toMatchObject({ a: 1 });
    expect(new Sealer([k()]).open("refresh", t)).toBeNull();
  });

  test("rejects keys of the wrong size", () => {
    expect(() => new Sealer(["short"])).toThrow();
  });
});

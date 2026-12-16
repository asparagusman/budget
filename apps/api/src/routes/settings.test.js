import { settings } from "@budget/schema";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { seedSettings } from "../test/household.js";
import { createSettingsRoutes } from "./settings.js";

/** @import { Db } from "@budget/schema" */

/** @type {Db} */
let db;
/** @type {() => Promise<void>} */
let close;
/** @type {import("hono").Hono} */
let app;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  await seedSettings(db);
  app = new Hono().route("/settings", createSettingsRoutes({ db }));
});

afterEach(async () => {
  await close();
});

/** @param {unknown} [json] */
async function patch(json) {
  const res = await app.request("/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(json),
  });
  /** @type {any} */
  const body = await res.json();
  return { status: res.status, body };
}

async function read() {
  const res = await app.request("/settings");
  /** @type {any} */
  const body = await res.json();
  return body.settings;
}

describe("household goals and leftover splits", () => {
  it("default to 50, 10 and no splits before anything is saved", async () => {
    expect(await read()).toMatchObject({ costsGoalPct: 50, leftoverGoalPct: 10, leftoverSplits: [] });
  });

  it("round-trips values", async () => {
    const splits = [
      { label: "Buffer", share: 60 },
      { label: "Fun", share: 40 },
    ];
    const res = await patch({ costsGoalPct: 45.5, leftoverGoalPct: 12, leftoverSplits: splits });
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ costsGoalPct: 45.5, leftoverGoalPct: 12, leftoverSplits: splits });
    expect(await read()).toMatchObject({ costsGoalPct: 45.5, leftoverGoalPct: 12, leftoverSplits: splits });
  });

  it("stores null as the JSON value null, for the goals and the existing nullable override", async () => {
    await patch({ costsGoalPct: 40, billsOpeningBalanceCents: 5000 });

    const res = await patch({ costsGoalPct: null, leftoverGoalPct: null, billsOpeningBalanceCents: null });
    expect(res.status).toBe(200);
    // Null reads back as null, not as the 50 / 10 default a missing row gets.
    expect(res.body.settings).toMatchObject({ costsGoalPct: null, leftoverGoalPct: null, billsOpeningBalanceCents: null });
    expect(await read()).toMatchObject({ costsGoalPct: null, leftoverGoalPct: null, billsOpeningBalanceCents: null });

    const row = await db.query.settings.findFirst({ where: eq(settings.key, "costsGoalPct") });
    expect(row).toBeDefined();
    expect(row?.value).toBeNull();
  });

  it("clears an earlier null again", async () => {
    await patch({ leftoverGoalPct: null });
    await patch({ leftoverGoalPct: 15 });
    expect((await read()).leftoverGoalPct).toBe(15);
  });

  it("refuses goals out of range and malformed splits", async () => {
    expect((await patch({ costsGoalPct: 101 })).status).toBe(400);
    expect((await patch({ leftoverGoalPct: -1 })).status).toBe(400);
    expect((await patch({ leftoverSplits: [{ label: "", share: 10 }] })).status).toBe(400);
    expect((await patch({ leftoverSplits: [{ label: "x", share: 0 }] })).status).toBe(400);
    expect((await patch({ leftoverSplits: Array.from({ length: 13 }, () => ({ label: "x", share: 1 })) })).status).toBe(400);
  });
});

describe("the bank record", () => {
  const record = { version: 1, from: "2026-03-13" };

  it("is not in GET /settings, even when a row exists", async () => {
    await db.insert(settings).values({ key: "bankTransfers", value: record });
    const all = await read();
    expect("bankTransfers" in all).toBe(false);
    expect("schema_seed_version" in all).toBe(false);
  });

  it("can't be written through PATCH", async () => {
    // On its own the body is empty once the unknown key is stripped.
    expect((await patch({ bankTransfers: record })).status).toBe(400);
    // Beside a real setting the real one is saved and the record is ignored.
    expect((await patch({ currency: "NZD", bankTransfers: record })).status).toBe(200);
    expect(await db.query.settings.findFirst({ where: eq(settings.key, "bankTransfers") })).toBeUndefined();

    await db.insert(settings).values({ key: "bankTransfers", value: record });
    await patch({ currency: "USD", bankTransfers: { version: 1, from: "2030-01-01" } });
    const stored = await db.query.settings.findFirst({ where: eq(settings.key, "bankTransfers") });
    expect(stored?.value).toEqual(record);
  });
});

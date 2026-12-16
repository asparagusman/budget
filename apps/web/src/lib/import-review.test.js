import { describe, expect, it } from "vitest";
import { destinationNeeds, groupPlanRows, importedRowCount, splitHref, transferRows, visibleOverwrites } from "./import-review.js";

describe("splitHref", () => {
  it("separates a hash from its path, and leaves a plain path alone", () => {
    expect(splitHref("/income#pay-schedules")).toEqual({ to: "/income", hash: "pay-schedules" });
    expect(splitHref("/costs/fixed")).toEqual({ to: "/costs/fixed", hash: undefined });
  });
});

describe("visibleOverwrites", () => {
  const overwrites = [
    { rowKeys: ["bill:power"], name: "Power" },
    { rowKeys: ["plan:a:1", "plan:a:2"], name: "Plan A" },
  ];

  it("keeps an overwrite while any of its rows is selected", () => {
    expect(visibleOverwrites(overwrites, new Set(["bill:power", "plan:a:2"]))).toEqual(overwrites);
  });

  it("drops an overwrite once none of its rows is selected", () => {
    expect(visibleOverwrites(overwrites, new Set(["plan:a:1"])).map((o) => o.name)).toEqual(["Plan A"]);
    expect(visibleOverwrites(overwrites, new Set())).toEqual([]);
  });
});

describe("transferRows", () => {
  it("lines the workbook's transfers up with the app's, account by account", () => {
    const rows = transferRows({
      spreadsheetTransfers: [
        { label: "to ubank (Bills)", amountCents: 120_000, accountId: "bills", accountName: "Bills" },
        { label: "to ubank (House)", amountCents: 50_000, accountId: "house", accountName: "House" },
        { label: "to House extra", amountCents: 5_000, accountId: "house", accountName: "House" },
        { label: "Cash", amountCents: 2_000, accountId: null, accountName: null },
        { label: "to Old savings", amountCents: 1_000, accountId: "old", accountName: "Old savings" },
      ],
      importedTransfers: [
        { accountId: "house", accountName: "House", destinations: ["to ubank (House)"], perPayCents: 55_000, isNoOp: false },
        { accountId: "bills", accountName: "Bills", destinations: ["to ubank (Bills)"], perPayCents: 120_000, isNoOp: true },
        { accountId: "new", accountName: null, destinations: ["to Holiday", "to Trips"], perPayCents: 3_000, isNoOp: false },
      ],
    });

    expect(rows).toEqual([
      // Two workbook rows mapped to one account are summed against it.
      { key: "house", name: "House", sheetLabels: ["to ubank (House)", "to House extra"], spreadsheetCents: 55_000, importedCents: 55_000, isNoOp: false },
      { key: "bills", name: "Bills", sheetLabels: ["to ubank (Bills)"], spreadsheetCents: 120_000, importedCents: 120_000, isNoOp: true },
      // No name to show: the workbook's own words, never "New account".
      { key: "new", name: "to Holiday, to Trips", sheetLabels: [], spreadsheetCents: null, importedCents: 3_000, isNoOp: false },
      // The workbook sent money to an account the app now sends nothing.
      { key: "old", name: "Old savings", sheetLabels: ["to Old savings"], spreadsheetCents: 1_000, importedCents: null, isNoOp: false },
      // Mapped nowhere at all.
      { key: "sheet:3", name: "Cash", sheetLabels: ["Cash"], spreadsheetCents: 2_000, importedCents: null, isNoOp: false },
    ]);
  });
});

describe("plan rows", () => {
  const lines = [
    { key: "a", stage: 1, basis: "from_fixed_costs", destinationKey: "d:landing" },
    { key: "b", stage: 1, basis: "from_variable_essentials", destinationKey: "d:spend" },
    { key: "c", stage: 2, basis: "pct_of_gross", destinationKey: "d:save" },
    { key: "d", stage: 3, basis: "pct_of_remaining", value: 50, destinationKey: "d:spend" },
    { key: "e", stage: 3, basis: "sweep", value: 1, destinationKey: "d:other" },
  ];

  it("sorts rows by what the import does with them", () => {
    const g = groupPlanRows(lines);
    expect(g.planLines.map((l) => l.key)).toEqual(["c"]);
    expect(g.essentials.map((l) => l.key)).toEqual(["b"]);
    expect(g.leftoverSplits.map((l) => l.key)).toEqual(["d"]);
    expect(g.ignored.map((l) => l.key)).toEqual(["a", "e"]);
  });

  it("only requires a destination a ticked plan line or balance uses", () => {
    const preview = { plans: [{ lines }], balances: [{ key: "bal", destinationKey: "d:bank" }] };
    const needs = destinationNeeds(preview, new Set(["a", "b", "c", "d", "e", "bal"]));
    expect([...needs.required].sort()).toEqual(["d:bank", "d:save"]);
    expect([...needs.optional]).toEqual(["d:spend"]);
  });

  it("asks for nothing when only cost and leftover rows are ticked", () => {
    const needs = destinationNeeds({ plans: [{ lines }], balances: [] }, new Set(["a", "d", "e"]));
    expect(needs.required.size).toBe(0);
    expect(needs.optional.size).toBe(0);
  });

  it("makes an essentials destination required once a plan line also uses it", () => {
    const shared = [...lines, { key: "f", stage: 2, basis: "fixed_amount", destinationKey: "d:spend" }];
    const needs = destinationNeeds({ plans: [{ lines: shared }], balances: [] }, new Set(["b", "f"]));
    expect([...needs.required]).toEqual(["d:spend"]);
    expect(needs.optional.size).toBe(0);
  });

  it("does not count cost or leftover rows as imported rows", () => {
    const preview = { plans: [{ lines }] };
    expect(importedRowCount(preview, new Set(["a", "b", "c", "d", "bill:x"]))).toBe(2);
  });
});

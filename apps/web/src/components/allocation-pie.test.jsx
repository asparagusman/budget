import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccountsPie, LinesPie } from "./allocation-pie.jsx";

vi.mock("@/lib/settings.jsx", () => ({ useSettings: () => ({ locale: "en-AU", currency: "AUD" }) }));

const accounts = Array.from({ length: 9 }, (_, i) => ({ id: `account-${i}`, name: `Account ${i}` }));

/** @param {number[]} cents @returns {any} */
const resultOf = (cents) => ({ transfers: cents.map((perMonthCents, i) => ({ accountId: `account-${i}`, perMonthCents })) });

describe("AccountsPie", () => {
  it("gives nine accounts nine different colours", () => {
    const { container } = render(<AccountsPie noun="month" shown={(t) => t.perMonthCents} accounts={accounts} result={resultOf([1, 2, 3, 4, 5, 6, 7, 8, 9])} />);
    const fills = [...container.querySelectorAll("path")].map((p) => p.getAttribute("fill"));
    expect(fills).toHaveLength(9);
    expect(new Set(fills).size).toBe(9);
  });

  it("lists the biggest share first and leaves out accounts that get nothing", () => {
    render(<AccountsPie noun="month" shown={(t) => t.perMonthCents} accounts={accounts} result={resultOf([100, 0, 300])} />);
    const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Account 2");
    expect(rows[1]).toContain("Account 0");
  });

  it("still draws when everything goes to one account", () => {
    const { container } = render(<AccountsPie noun="month" shown={(t) => t.perMonthCents} accounts={accounts} result={resultOf([500])} />);
    expect(container.querySelector("circle")).not.toBeNull();
  });
});

describe("LinesPie", () => {
  /** @param {number} i @param {number} perMonthCents @param {string | null} accountId */
  const line = (i, perMonthCents, accountId) => ({ id: `line-${i}`, label: `Line ${i}`, accountId, perMonthCents, shownCents: perMonthCents / 2 });

  it("wears the same colour as the account each line pays into", () => {
    const accountsView = render(<AccountsPie noun="month" shown={(t) => t.perMonthCents} accounts={accounts} result={resultOf([300, 100])} />);
    const ofAccounts = [...accountsView.container.querySelectorAll("path")].map((p) => p.getAttribute("fill"));
    const { container } = render(
      <LinesPie accounts={accounts} noun="fortnight" lines={[line(0, 300, "account-0"), line(1, 100, "account-1")]} />,
    );
    expect([...container.querySelectorAll("path")].map((p) => p.getAttribute("fill"))).toEqual(ofAccounts);
    expect(container).toHaveTextContent("75%");
  });

  it("isn't drawn for a single line", () => {
    const { container } = render(<LinesPie accounts={accounts} noun="month" lines={[line(0, 300, null), line(1, 0, null)]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

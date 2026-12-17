import { act, render, screen } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";
import { TakeOut } from "./take-out.jsx";

vi.stubGlobal("scrollTo", () => {});
vi.mock("@/lib/settings.jsx", () => ({ useSettings: () => ({ locale: "en-AU", currency: "AUD" }) }));

const today = "2026-12-17";

/** @type {import("./take-out.jsx").DashTakeOut} */
const takeOut = {
  withdrawableCents: 43_553,
  shortfallCents: 0,
  bufferCents: 10_000,
  openingBalanceCents: 250_000,
  source: "account",
  accountName: "Income + Bills",
  asAt: today,
};

/** @param {Partial<Parameters<typeof TakeOut>[0]>} props */
async function renderStrip(props) {
  const all = { takeOut, staleAfterDays: 30, today, on: today, ...props };
  // It links to /costs/fixed, so it needs a router around it.
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <TakeOut {...all} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(() => router.load());
  render(<RouterProvider router={router} />);
}

const strip = () => screen.queryByRole("region", { name: "Bills account" });

describe("What could come out of the bills account", () => {
  it("names the amount, the account and the balance it is based on, and links to the preview", async () => {
    await renderStrip({});

    expect(strip()).toHaveTextContent(/You could take out \$435\.53.* from Income \+ Bills now/);
    expect(strip()).toHaveTextContent(/above its \$100\.00.* buffer for the next twelve months/);
    expect(strip()).toHaveTextContent(/Based on its \$2,500\.00.* balance, recorded 17 Dec 2026\./);
    expect(screen.getByRole("link", { name: "Preview taking it out" })).toHaveAttribute(
      "href",
      "/costs/fixed?curve=take-out",
    );
  });

  it("says how far short the account is, and links to the curve without a preview", async () => {
    await renderStrip({ takeOut: { ...takeOut, withdrawableCents: 0, shortfallCents: 12_000 } });

    expect(strip()).toHaveTextContent(/Nothing to take out — Income \+ Bills is \$120\.00.* short/);
    expect(screen.getByRole("link", { name: "See the balance curve" })).toHaveAttribute(
      "href",
      "/costs/fixed?curve=open",
    );
  });

  it("warns when the balance behind the amount is old", async () => {
    await renderStrip({ takeOut: { ...takeOut, asAt: "2026-11-01" } });
    expect(strip()).toHaveTextContent(/recorded 1 Nov 2026 — worth a refresh first\./);
  });

  it("says when the figure comes from a saved starting balance instead", async () => {
    await renderStrip({ takeOut: { ...takeOut, source: "override", asAt: "2026-11-01" } });
    expect(strip()).toHaveTextContent(/Based on the \$2,500\.00.* starting balance saved on Fixed Costs\./);
    expect(strip()).not.toHaveTextContent(/refresh/);
  });

  it("stays away on any day but today, and when there is no figure", async () => {
    await renderStrip({ on: "2026-12-31" });
    expect(strip()).not.toBeInTheDocument();
    await renderStrip({ takeOut: null });
    expect(strip()).not.toBeInTheDocument();
  });
});

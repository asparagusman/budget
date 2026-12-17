import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BillsBalanceCurve } from "./bills-balance-curve.jsx";

const { curveGet } = vi.hoisted(() => ({ curveGet: vi.fn() }));

vi.mock("@/lib/settings.jsx", () => ({ useSettings: () => ({ locale: "en-AU", currency: "AUD" }) }));
vi.mock("@/lib/api.js", () => ({
  api: { "fixed-costs": { "balance-curve": { $get: curveGet } }, settings: { $patch: vi.fn() } },
}));

const SAVED = 250_000;
const SPARE = 43_553;
const range = { from: "2026-12-17", to: "2027-12-17" };
const scrollIntoView = vi.fn();

beforeEach(() => {
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  // The server's rule in miniature: what is spare falls with the balance.
  curveGet.mockReset();
  curveGet.mockImplementation(async ({ query }) => {
    const opening = query.opening === undefined ? SAVED : Number(query.opening);
    return {
      ok: true,
      json: async () => ({
        points: [],
        requiredOpeningBalanceCents: SAVED - SPARE,
        bufferCents: 0,
        withdrawableCents: Math.max(0, opening - (SAVED - SPARE)),
        shortfallCents: Math.max(0, SAVED - SPARE - opening),
        openingBalanceCents: opening,
        savedOpeningBalance: {
          openingBalanceCents: SAVED,
          source: "account",
          accountId: "a1",
          accountName: "Income + Bills",
          asAt: "2026-12-17",
        },
      }),
    };
  });
});

/** @param {"open" | "take-out"} [arriveAt] */
function renderCurve(arriveAt) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BillsBalanceCurve window={range} arriveAt={arriveAt} />
    </QueryClientProvider>,
  );
}

describe("Arriving at the balance curve", () => {
  it("stays collapsed, and asks for nothing, on an ordinary visit", () => {
    renderCurve();
    expect(screen.queryByLabelText("Starting balance")).not.toBeInTheDocument();
    expect(curveGet).not.toHaveBeenCalled();
  });

  it("opens and scrolls to the curve, changing nothing", async () => {
    renderCurve("open");
    expect(await screen.findByText(/You could take out/)).toBeInTheDocument();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("Starting balance")).toHaveValue("2500");
    expect(curveGet).toHaveBeenCalledTimes(1);
  });

  it("previews taking out the spare amount, as an unsaved what-if", async () => {
    renderCurve("take-out");
    expect(await screen.findByText(/No more to take out/)).toBeInTheDocument();
    expect(screen.getByLabelText("Starting balance")).toHaveValue("2064.47");
    expect(screen.getByText(/Unsaved what-if/)).toBeInTheDocument();
    expect(curveGet).toHaveBeenLastCalledWith({ query: { ...range, opening: String(SAVED - SPARE) } });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
  });
});

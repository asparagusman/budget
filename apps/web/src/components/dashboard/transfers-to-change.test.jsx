import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TransfersToChange } from "./transfers-to-change.jsx";

vi.stubGlobal("scrollTo", () => {});

const { post } = vi.hoisted(() => ({ post: vi.fn() }));

// The real modules import the API client, which refuses to load without a
// server address. The block only needs a locale and the one POST.
vi.mock("@/lib/settings.jsx", () => ({ useSettings: () => ({ locale: "en-AU", currency: "AUD" }) }));
vi.mock("@/lib/api.js", () => ({ api: { allocation: { bank: { $post: post } } } }));

const today = "2026-12-16";
const startsOn = "2026-12-30";

/** @param {Partial<import("@/lib/plans.js").BankComparison>} over */
function bankOf(over = {}) {
  return {
    status: /** @type {const} */ ("recorded"),
    recordedOn: "2026-12-02",
    from: "2026-12-02",
    aheadFrom: null,
    payCadence: /** @type {const} */ ("fortnightly"),
    recordedPayCadence: /** @type {const} */ ("fortnightly"),
    changes: [],
    ...over,
  };
}

const savings = { accountId: "a1", accountName: "Savings", fromPerPayCents: 30_000, toPerPayCents: 35_000, deltaPerPayCents: 5_000 };
const spending = { accountId: "a2", accountName: "Spending", fromPerPayCents: 50_000, toPerPayCents: 42_500, deltaPerPayCents: -7_500 };

/** @param {Partial<import("./transfers-to-change.jsx").DashUpcoming>} over */
function upcomingOf(over = {}) {
  return {
    startsOn,
    variant: { id: "gov", name: "PL Gov" },
    plan: { id: "p1", name: "PL (Gov)" },
    payCadence: /** @type {const} */ ("fortnightly"),
    fromPayCadence: /** @type {const} */ ("fortnightly"),
    alreadySet: false,
    changes: [],
    ...over,
  };
}

/** @param {Partial<Parameters<typeof TransfersToChange>[0]>} props */
async function renderBlock(props) {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const all = { bank: null, upcoming: null, today, on: today, ...props };
  // The block links to /allocation, so it needs a router around it.
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <TransfersToChange {...all} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(() => router.load());
  const view = render(<RouterProvider router={router} />);
  // Let the router finish its first render before looking.
  await waitFor(() => expect(view.container).toBeInTheDocument());
  return { invalidate };
}

const block = () => screen.queryByRole("region", { name: "Transfers to change" });

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue({ ok: true, json: async () => ({ bank: {} }) });
});

describe("Transfers to change", () => {
  it("lists each changed transfer with the difference and what to do", async () => {
    await renderBlock({ bank: bankOf({ changes: [savings, spending] }) });

    const section = await screen.findByRole("region", { name: "Transfers to change" });
    expect(section).toHaveAttribute("id", "transfers-to-change");
    const items = within(section).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent(/Savings: \$300\.00.*→.*\$350\.00/);
    expect(items[0]).toHaveTextContent(/Raise it by \$50\.00.* per fortnight\./);
    expect(items[1]).toHaveTextContent(/Spending: \$500\.00.*→.*\$425\.00/);
    expect(items[1]).toHaveTextContent(/Lower it by \$75\.00.* per fortnight\./);
    expect(within(section).getByText(/doesn't move any money/)).toBeInTheDocument();
  });

  it("posts today's date when the bank is set", async () => {
    const { invalidate } = await renderBlock({ bank: bankOf({ changes: [savings] }) });

    await userEvent.click(await screen.findByRole("button", { name: "Set at the bank" }));

    await waitFor(() => expect(post).toHaveBeenCalledWith({ json: { on: today } }));
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);
    expect(keys).toEqual(
      expect.arrayContaining(["dashboard", "allocation-preview", "allocation-plans", "goals", "settings"]),
    );
  });

  it("shows both amounts with their own frequency, and no difference, when pay changed", async () => {
    await renderBlock({
      bank: bankOf({
        status: "cadence_changed",
        payCadence: "weekly",
        changes: [{ ...savings, toPerPayCents: 17_500, deltaPerPayCents: null }],
      }),
    });

    const section = await screen.findByRole("region", { name: "Transfers to change" });
    const row = within(section).getByRole("listitem");
    expect(row).toHaveTextContent(/Savings: \$300\.00\/fortnight.*→.*\$175\.00\/week/);
    expect(row).toHaveTextContent("Change it to the new amount.");
    expect(row).not.toHaveTextContent("Raise");
    expect(row).not.toHaveTextContent("Lower");
  });

  it("says the amounts haven't been recorded, with a quieter button", async () => {
    await renderBlock({ bank: bankOf({ status: "not_recorded", recordedOn: null, from: null, recordedPayCadence: null }) });

    const section = await screen.findByRole("region", { name: "Transfers to change" });
    expect(within(section).getByText(/amounts at the bank haven't been recorded yet/)).toBeInTheDocument();
    expect(within(section).queryByRole("listitem")).toBeNull();

    await userEvent.click(within(section).getByRole("button", { name: "Set at the bank" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith({ json: { on: today } }));
  });

  it("says one quiet line, and no button, when the bank is set ahead", async () => {
    await renderBlock({ bank: bankOf({ status: "set_ahead", from: startsOn, aheadFrom: startsOn, recordedOn: today }) });

    const section = await screen.findByRole("region", { name: "Transfers to change" });
    expect(section).toHaveTextContent("Already set at the bank for Wed 30 Dec");
    expect(within(section).queryByRole("button")).toBeNull();
  });

  it("still lists what is due today when later amounts are already set", async () => {
    await renderBlock({ bank: bankOf({ aheadFrom: startsOn, changes: [savings] }) });

    const section = await screen.findByRole("region", { name: "Transfers to change" });
    expect(within(section).getByText("Savings")).toBeInTheDocument();
    expect(section).toHaveTextContent("Already set at the bank for Wed 30 Dec");
    await userEvent.click(within(section).getByRole("button", { name: "Set at the bank" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith({ json: { on: today } }));
  });

  it("shows nothing when the bank is up to date and nothing is coming", async () => {
    await renderBlock({ bank: bankOf() });
    expect(block()).toBeNull();
  });

  it("shows nothing without a plan in use", async () => {
    await renderBlock({ bank: null, upcoming: null });
    expect(block()).toBeNull();
  });

  describe("coming up", () => {
    it("lists the changes for the plan and posts the date they start", async () => {
      await renderBlock({
        bank: bankOf(),
        upcoming: upcomingOf({ changes: [savings] }),
      });

      const section = await screen.findByRole("region", { name: "Transfers to change" });
      expect(section).toHaveTextContent('From Wed 30 Dec: PL Gov, with the plan "PL (Gov)"');
      expect(within(section).getByRole("listitem")).toHaveTextContent(/Savings: \$300\.00.*→.*\$350\.00/);
      expect(section).toHaveTextContent("set to start on Wed 30 Dec");

      await userEvent.click(within(section).getByRole("button", { name: "Set at the bank" }));
      await waitFor(() => expect(post).toHaveBeenCalledWith({ json: { on: startsOn } }));
    });

    it("posts each date from its own button", async () => {
      await renderBlock({
        bank: bankOf({ changes: [spending] }),
        upcoming: upcomingOf({ changes: [savings] }),
      });

      const buttons = await screen.findAllByRole("button", { name: "Set at the bank" });
      expect(buttons).toHaveLength(2);
      await userEvent.click(/** @type {HTMLElement} */ (buttons[1]));
      await waitFor(() => expect(post).toHaveBeenLastCalledWith({ json: { on: startsOn } }));
      await userEvent.click(/** @type {HTMLElement} */ (buttons[0]));
      await waitFor(() => expect(post).toHaveBeenLastCalledWith({ json: { on: today } }));
    });

    it("points to a plan to copy when the variant has none", async () => {
      await renderBlock({ bank: bankOf(), upcoming: upcomingOf({ plan: null }) });

      const section = await screen.findByRole("region", { name: "Transfers to change" });
      expect(section).toHaveTextContent("From Wed 30 Dec: PL Gov");
      expect(section).toHaveTextContent("PL Gov has no plan in use");
      expect(within(section).getByRole("link", { name: "Copy a plan for PL Gov" })).toHaveAttribute(
        "href",
        expect.stringContaining("/allocation?income=gov"),
      );
      expect(within(section).queryByRole("button")).toBeNull();
    });

    it("says it's already set, with no button", async () => {
      await renderBlock({
        bank: bankOf({ status: "set_ahead", from: startsOn }),
        upcoming: upcomingOf({ alreadySet: true }),
      });

      const section = await screen.findByRole("region", { name: "Transfers to change" });
      expect(section).toHaveTextContent("Already set at the bank for this.");
      expect(within(section).queryByRole("button")).toBeNull();
      // Said once, not again as a line of its own.
      expect(section).not.toHaveTextContent("Already set at the bank for Wed 30 Dec");
    });

    it("says the transfers stay the same when nothing changes", async () => {
      await renderBlock({ bank: bankOf(), upcoming: upcomingOf() });

      const section = await screen.findByRole("region", { name: "Transfers to change" });
      expect(section).toHaveTextContent("The transfers stay the same.");
      expect(within(section).queryByRole("button")).toBeNull();
    });
  });

  it("is hidden when looking at another day", async () => {
    await renderBlock({
      bank: bankOf({ changes: [savings] }),
      upcoming: upcomingOf({ changes: [savings] }),
      on: "2026-11-18",
    });
    expect(block()).toBeNull();
    expect(screen.queryByRole("button", { name: "Set at the bank" })).toBeNull();
  });

  it("shows the failure in place and records nothing", async () => {
    post.mockResolvedValue({ ok: false, json: async () => ({ error: { message: "No plan is in force." } }) });
    await renderBlock({ bank: bankOf({ changes: [savings] }) });

    await userEvent.click(await screen.findByRole("button", { name: "Set at the bank" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("No plan is in force. Nothing was recorded.");
    // Back to pressable, so it can be tried again.
    expect(screen.getByRole("button", { name: "Set at the bank" })).toBeEnabled();
  });

  it("disables the button while it saves", async () => {
    /** @type {(v: unknown) => void} */
    let finish = () => {};
    post.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await renderBlock({ bank: bankOf({ changes: [savings] }) });

    await userEvent.click(await screen.findByRole("button", { name: "Set at the bank" }));

    expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
    await act(async () => finish({ ok: true, json: async () => ({}) }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Set at the bank" })).toBeEnabled());
  });
});

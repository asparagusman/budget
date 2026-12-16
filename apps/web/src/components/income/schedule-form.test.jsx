import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";
import { ScheduleEntryForm } from "./schedule-form.jsx";

vi.stubGlobal("scrollTo", () => {});

// The real provider imports the API client, which refuses to load without a
// server address; the form only needs the locale.
vi.mock("@/lib/settings.jsx", () => ({ useSettings: () => ({ locale: "en-AU" }) }));

// The Radix Select takes about 50 seconds to open under jsdom (measured on a
// bare one, so it is not this form). A native <select> stands in with the same
// props, so the test still drives the real choice: label, options, value.
vi.mock("@/components/ui/select.jsx", async () => {
  const React = await import("react");
  const Ctx = React.createContext(/** @type {any} */ (null));
  return {
    Select: (/** @type {any} */ { value, onValueChange, children }) => {
      const registry = React.useRef({ id: undefined });
      return React.createElement(Ctx.Provider, { value: { value, onValueChange, registry } }, children);
    },
    // Hands its id to the <select> that SelectContent draws.
    SelectTrigger: (/** @type {any} */ { id }) => {
      React.useContext(Ctx).registry.current.id = id;
      return null;
    },
    SelectValue: () => null,
    SelectContent: (/** @type {any} */ { children }) => {
      const ctx = React.useContext(Ctx);
      return React.createElement(
        "select",
        {
          id: ctx.registry.current.id,
          value: ctx.value,
          onChange: (/** @type {any} */ e) => ctx.onValueChange(e.target.value),
        },
        children,
      );
    },
    SelectItem: (/** @type {any} */ { value, children }) => React.createElement("option", { value }, children),
  };
});

const today = "2026-12-16";
const variants = [
  { id: "gov", name: "PL Gov", payScheduleId: null },
  { id: "bal", name: "PL Balanced", payScheduleId: null },
];
const paySchedules = [
  { id: "s1", personId: "p1", anchorDate: "2026-12-02", cadence: /** @type {const} */ ("fortnightly"), isPrimary: true },
];
const plans = [{ id: "pl1", name: "PL (Gov)", incomeVariantId: "gov", isInUse: true }];

/** @param {Partial<Parameters<typeof ScheduleEntryForm>[0]>} [over] */
async function renderForm(over = {}) {
  const onSubmit = vi.fn(async () => {});
  const props = {
    entry: null,
    entries: [{ id: "e1", variantId: "bal", startsOn: "2026-01-01", endsOn: null, notes: null }],
    variants,
    paySchedules,
    plans,
    today,
    submitting: false,
    onSubmit,
    onDelete: null,
    ...over,
  };
  // The form links to /allocation, so it needs a router around it.
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <ScheduleEntryForm {...props} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(() => router.load());
  render(<RouterProvider router={router} />);
  await screen.findByText("Starts");
  return { onSubmit };
}

/** @param {string} name */
async function chooseStart(name) {
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Starts" }), name);
}

describe("the schedule form", () => {
  it("starts on the variant's next payday and says what saving does", async () => {
    await renderForm();
    expect(screen.getByRole("combobox", { name: "Starts" })).toHaveDisplayValue("Wed 16 Dec");
    const effect = screen.getByTestId("schedule-effect");
    expect(within(effect).getByText("PL Balanced ends Wed 16 Dec.")).toBeInTheDocument();
    expect(within(effect).getByText('Uses the plan "PL (Gov)".')).toBeInTheDocument();
  });

  it("follows a chosen payday into the sentence and what is saved", async () => {
    const { onSubmit } = await renderForm();

    await chooseStart("Wed 30 Dec");

    expect(screen.getByTestId("schedule-effect")).toHaveTextContent("PL Balanced ends Wed 30 Dec.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith({ variantId: "gov", startsOn: "2026-12-30", endsOn: null, notes: null });
  });

  it("offers a plan to copy when the variant has none", async () => {
    await renderForm({ plans: [] });
    const effect = screen.getByTestId("schedule-effect");
    expect(effect).toHaveTextContent("PL Gov has no plan in use yet.");
    expect(within(effect).getByRole("link", { name: "Copy a plan for PL Gov" })).toHaveAttribute(
      "href",
      expect.stringContaining("/allocation?income=gov"),
    );
  });

  it("shows the date picker for Another date…", async () => {
    await renderForm();
    expect(screen.queryByRole("button", { name: "Start date" })).not.toBeInTheDocument();

    await chooseStart("Another date…");

    expect(screen.getByRole("button", { name: "Start date" })).toBeInTheDocument();
  });

  it("goes straight to a date picker when there is no pay schedule", async () => {
    await renderForm({ paySchedules: [] });
    expect(screen.getByRole("button", { name: "Start date" })).toBeInTheDocument();
    expect(screen.getByText(/no pay schedule for this income/i)).toBeInTheDocument();
  });

  it("disables Save when another entry starts that day", async () => {
    await renderForm({
      entries: [
        { id: "e1", variantId: "bal", startsOn: "2026-01-01", endsOn: "2026-12-30", notes: null },
        { id: "e2", variantId: "gov", startsOn: "2026-12-30", endsOn: null, notes: null },
      ],
    });
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();

    await chooseStart("Wed 30 Dec");

    expect(screen.getByTestId("schedule-effect")).toHaveTextContent(
      "PL Gov already starts on Wed 30 Dec. Change or remove that entry first.",
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("shows an end that isn't after the start as a field error", async () => {
    await renderForm();
    await userEvent.click(screen.getByRole("switch", { name: "Set an end date" }));
    // The end defaults to the payday after the start; pushing the start past
    // it leaves the end behind.
    await chooseStart("Wed 13 Jan 2027");

    expect(screen.getByText("The end date must be after the start date.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("shows the server's message when it disagrees", async () => {
    const onSubmit = vi.fn(async () => {
      throw new Error("PL Balanced is already running on 30 Dec 2026.");
    });
    await renderForm({ onSubmit });

    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("PL Balanced is already running on 30 Dec 2026.")).toBeInTheDocument();
  });
});

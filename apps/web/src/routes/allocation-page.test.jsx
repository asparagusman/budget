import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip.jsx";
import { AllocationPage } from "./allocation-page.jsx";
import { useAllocationDraft } from "@/lib/allocation-draft.js";

vi.stubGlobal("scrollTo", () => {});

// One mutable stand-in for the server and the router, hoisted so the mock
// factories can reach it.
const h = vi.hoisted(() => {
  /** @type {{ search: Record<string, string>, navigate: import("vitest").Mock, calls: { method: string, path: string, args: any }[], routes: Record<string, (args: any) => { status?: number, body: unknown }> }} */
  const state = {
    search: {},
    navigate: /** @type {any} */ (null),
    calls: [],
    routes: {},
  };
  return state;
});

vi.mock("@tanstack/react-router", () => ({
  useSearch: () => h.search,
  useNavigate: () => h.navigate,
  useBlocker: () => undefined,
  Link: (/** @type {any} */ { to, children, ...rest }) => (
    <a href={String(to)} {...rest}>
      {children}
    </a>
  ),
}));

// The client is a proxy over any path: `api["allocation-plans"][":id"].draft.$post(args)`
// is recorded as "POST allocation-plans/:id/draft" and answered from `h.routes`.
vi.mock("@/lib/api.js", () => {
  /** @param {string[]} path @returns {any} */
  const node = (path) =>
    new Proxy(() => undefined, {
      get(_, key) {
        if (typeof key !== "string") return undefined;
        if (key.startsWith("$")) {
          return async (/** @type {any} */ args) => {
            const method = key.slice(1).toUpperCase();
            const joined = path.join("/");
            h.calls.push({ method, path: joined, args });
            const handler = h.routes[`${method} ${joined}`];
            if (!handler) return new Response(JSON.stringify({ error: { message: `unmocked ${method} ${joined}` } }), { status: 500 });
            const out = handler(args);
            return new Response(JSON.stringify(out.body), { status: out.status ?? 200 });
          };
        }
        return node([...path, key]);
      },
    });
  return { api: node([]) };
});

const accounts = [
  { id: "a-main", name: "Everyday", sortOrder: 0, isIncomeLanding: true, isSpending: true },
  { id: "a-save", name: "Savings", sortOrder: 1, isIncomeLanding: false, isSpending: false },
];

/** @param {string} id @param {string} status @param {number} revision @param {number} pct */
function version(id, status, revision, pct) {
  return {
    id,
    planId: "p-usual",
    version: revision,
    status,
    basedOnVersionId: null,
    note: null,
    createdBy: null,
    createdByName: "Test",
    createdAt: "2026-12-01T00:00:00.000Z",
    activatedAt: status === "active" ? "2026-12-01T00:00:00.000Z" : null,
    discardedAt: null,
    revision,
    applied: null,
    lines: [
      {
        id: `${id}-l1`,
        versionId: id,
        stage: 2,
        label: "Savings",
        basis: "pct_of_gross",
        value: pct,
        goalPct: null,
        accountId: "a-save",
        sortOrder: 0,
      },
    ],
  };
}

const usualActive = version("v-active", "active", 1, 10);

const plansPayload = {
  plans: [
    // Newest first, as the API sends them: an empty plan for the same running
    // variant that is NOT the one in use.
    {
      id: "p-new",
      name: "Empty newer",
      incomeVariantId: "v-usual",
      incomeVariantName: "Usual",
      isInUse: false,
      variantRunning: true,
      variantStartsOn: null,
      inUsePlan: { id: "p-usual", name: "Usual" },
      activeVersion: null,
      draftVersion: null,
      versionCount: 0,
    },
    {
      id: "p-usual",
      name: "Usual",
      incomeVariantId: "v-usual",
      incomeVariantName: "Usual",
      isInUse: true,
      variantRunning: true,
      variantStartsOn: null,
      inUsePlan: { id: "p-usual", name: "Usual" },
      activeVersion: { id: "v-active", version: 1, status: "active", note: null, createdAt: "2026-12-01T00:00:00.000Z", activatedAt: "2026-12-01T00:00:00.000Z" },
      draftVersion: null,
      versionCount: 1,
    },
    {
      id: "p-leave",
      name: "Leave plan",
      incomeVariantId: "v-leave",
      incomeVariantName: "Leave",
      isInUse: false,
      variantRunning: false,
      variantStartsOn: "2026-12-30",
      inUsePlan: null,
      activeVersion: { id: "v-leave-active", version: 1, status: "active", note: null, createdAt: "2026-12-01T00:00:00.000Z", activatedAt: null },
      draftVersion: null,
      versionCount: 1,
    },
  ],
  running: { variantId: "v-usual", variantName: "Usual", planId: "p-usual" },
};

/** @param {string} planId */
function previewFor(planId) {
  const plan = /** @type {typeof plansPayload.plans[number]} */ (plansPayload.plans.find((p) => p.id === planId) ?? plansPayload.plans[0]);
  const empty = planId === "p-new";
  const active = empty ? null : { version: { ...usualActive, planId }, result: null };
  return {
    plan: { id: plan.id, name: plan.name, incomeVariantId: plan.incomeVariantId, incomeVariantName: plan.incomeVariantName, isInUse: plan.isInUse },
    variant: { id: plan.incomeVariantId, name: plan.incomeVariantName },
    inputs: {
      on: "2026-12-16",
      payCadence: "fortnightly",
      hasPrimaryPaySchedule: true,
      grossPerMonthCents: 1_000_000,
      grossPerPayCents: 461_538,
      fixedTotalPerMonthCents: 200_000,
      variableEssentialsPerMonthCents: 300_000,
      variableNonEssentialPerMonthCents: 100_000,
      incomeLandingAccountId: "a-main",
      spendingAccountId: "a-main",
      costsGoalPct: 50,
      leftoverGoalPct: 10,
      leftoverSplits: [],
      variantId: plan.incomeVariantId,
      resolvedVariantId: plan.incomeVariantId,
    },
    active,
    draft: null,
    current: null,
    diff: null,
    now: null,
    warnings: [],
  };
}

/** @type {Record<string, (args: any) => { status?: number, body: unknown }>} */
const baseRoutes = {
  "GET settings": () => ({ body: { settings: {} } }),
  "GET accounts": () => ({ body: { accounts } }),
  "GET income-variants": () => ({
    body: { variants: [{ id: "v-usual", name: "Usual" }, { id: "v-leave", name: "Leave" }], hasPrimaryPaySchedule: true },
  }),
  "GET variant-schedule": () => ({ body: { variantSchedule: [] } }),
  "GET pay-schedules/segments": () => ({ body: { segments: [] } }),
  "GET allocation-plans": () => ({ body: plansPayload }),
  "GET allocation/preview": (args) => ({ body: previewFor(args.query.planId) }),
  "GET allocation-plans/:id/versions": () => ({ body: { versions: [usualActive] } }),
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AllocationPage />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  h.search = {};
  h.calls = [];
  h.navigate = vi.fn(async () => undefined);
  h.routes = { ...baseRoutes };
  useAllocationDraft.getState().reset();
});

describe("AllocationPage", () => {
  it("opens on the plan in use for the running variant, not a newer empty plan", async () => {
    renderPage();

    expect(await screen.findByDisplayValue("Savings")).toBeInTheDocument();
    const previews = h.calls.filter((c) => c.path === "allocation/preview");
    expect(previews.length).toBeGreaterThan(0);
    expect(previews.every((c) => c.args.query.planId === "p-usual")).toBe(true);
    expect(screen.queryByRole("button", { name: /^Use for/ })).not.toBeInTheDocument();
  });

  it("offers Use for {variant} on a plan that is not in use, without pressing Edit", async () => {
    h.search = { plan: "p-leave" };
    renderPage();

    expect(await screen.findByRole("button", { name: "Use for Leave" })).toBeInTheDocument();
  });

  it("keeps the local edit on a 409 and offers Keep mine and Use theirs", async () => {
    const user = userEvent.setup();
    h.routes["POST allocation-plans/:id/draft"] = () => ({ body: { draft: version("v-draft", "draft", 1, 10), created: true } });
    h.routes["PUT allocation-versions/:id/lines"] = () => ({
      status: 409,
      body: {
        error: { code: "draft_changed", message: "This plan was changed on another device." },
        version: version("v-draft", "draft", 5, 25),
      },
    });
    renderPage();

    const value = await screen.findByRole("textbox", { name: "Savings value" });
    await user.clear(value);
    await user.type(value, "12");

    expect(await screen.findByText("This plan was changed on another device.", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep mine" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use theirs" })).toBeInTheDocument();
    // Nothing was discarded: the field still holds what was typed.
    expect(screen.getByRole("textbox", { name: "Savings value" })).toHaveValue("12");
  }, 15000);

  it("New plan sends the lines on screen", async () => {
    const user = userEvent.setup();
    h.routes["POST allocation-plans"] = () => ({
      status: 201,
      body: { plan: { ...plansPayload.plans[1], id: "p-created", name: "Fresh" }, draft: version("v-c", "draft", 1, 10) },
    });
    renderPage();

    await screen.findByDisplayValue("Savings");
    const [open] = screen.getAllByRole("button", { name: "New plan" });
    await user.click(/** @type {HTMLElement} */ (open));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: /name/i }), "Fresh");
    await user.click(within(dialog).getByRole("button", { name: "Create plan" }));

    await waitFor(() => expect(h.calls.some((c) => c.method === "POST" && c.path === "allocation-plans")).toBe(true));
    const post = h.calls.find((c) => c.method === "POST" && c.path === "allocation-plans");
    expect(post?.args.json.name).toBe("Fresh");
    expect(post?.args.json.lines).toHaveLength(1);
    expect(post?.args.json.lines[0]).toMatchObject({ label: "Savings", basis: "pct_of_gross", value: 10, accountId: "a-save" });
    expect(post?.args.json.copyFromPlanId).toBeUndefined();
    await waitFor(() => expect(h.navigate).toHaveBeenCalled());
    expect(h.navigate.mock.calls.at(-1)?.[0].search.plan).toBe("p-created");
  });

  it("copies the saved plan when its figures couldn't be loaded, rather than nothing", async () => {
    const user = userEvent.setup();
    h.routes["GET allocation/preview"] = () => ({ status: 500, body: { error: { message: "Down." } } });
    h.routes["POST allocation-plans"] = () => ({
      status: 201,
      body: { plan: { ...plansPayload.plans[1], id: "p-created", name: "Fresh" }, draft: version("v-c", "draft", 1, 10) },
    });
    renderPage();

    await screen.findByText("Down.", { exact: false });
    const [open] = screen.getAllByRole("button", { name: "New plan" });
    await user.click(/** @type {HTMLElement} */ (open));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: /name/i }), "Fresh");
    await user.click(within(dialog).getByRole("button", { name: "Create plan" }));

    await waitFor(() => expect(h.calls.some((c) => c.method === "POST" && c.path === "allocation-plans")).toBe(true));
    const post = h.calls.find((c) => c.method === "POST" && c.path === "allocation-plans");
    expect(post?.args.json.lines).toBeUndefined();
    expect(post?.args.json.copyFromPlanId).toBe("p-usual");
  });

  it("stays on the plan it opened on when another becomes the one in use", async () => {
    const client = renderPage();
    await screen.findByDisplayValue("Savings");
    const plans = plansPayload.plans.map((p) => ({ ...p, isInUse: p.id === "p-new", inUsePlan: { id: "p-new", name: "Empty newer" } }));
    h.routes["GET allocation-plans"] = () => ({
      body: { plans, running: { variantId: "v-usual", variantName: "Usual", planId: "p-new" } },
    });
    await client.refetchQueries({ queryKey: ["allocation-plans"] });

    expect(await screen.findByRole("button", { name: "Use for Usual" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("Savings")).toBeInTheDocument();
  });

  it("gives the full amounts, not \"no change\", when the bank has nothing to compare with", async () => {
    const user = userEvent.setup();
    h.search = { plan: "p-leave", on: "2026-12-30" };
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Use for Leave" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("there is nothing at the bank in the same pay frequency to compare them with");
    expect(dialog).toHaveTextContent("Savings");
    expect(dialog).toHaveTextContent("$461.54");
    expect(dialog).not.toHaveTextContent(/No transfer amounts change/);
  });

  // Last: an opened Radix menu leaves the page it was opened on heavy for a while.
  it("offers exactly three bases on an ordinary line", async () => {
    renderPage();

    await screen.findByDisplayValue("Savings");
    const trigger = /** @type {HTMLElement} */ (document.querySelector('[aria-label="Savings basis"]'));
    // fireEvent, not userEvent: user.click walks every ancestor's computed
    // style first, which takes close to a minute on a tree this size.
    fireEvent.keyDown(trigger, { key: "Enter" });
    // Plain, synchronous DOM reads: fireEvent already flushed the render, and
    // waitFor or role queries over a page this size take close to a minute.
    const labels = Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.textContent ?? "");
    expect(labels).toHaveLength(3);
    expect(labels.join("|")).toMatch(/% of pay/i);
    expect(labels.join("|")).toMatch(/left after costs/i);
    expect(labels.join("|")).toMatch(/fixed amount/i);
    expect(labels.join("|")).not.toMatch(/everything left/i);
    // Close it, so the page is not left aria-hidden for the next test.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  }, 30000);
});

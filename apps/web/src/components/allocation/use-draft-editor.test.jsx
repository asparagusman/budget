import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAllocationDraft } from "@/lib/allocation-draft.js";
import { useDraftEditor, useDraftNavigationGuard } from "./use-draft-editor.js";

// Every way an edit could be lost between this device and the server, at the
// level where it is decided: the editor hook, with the API answered by hand.

const h = vi.hoisted(() => ({
  /** @type {{ method: string, path: string, args: any }[]} */
  calls: [],
  /** @type {Record<string, (args: any) => { status?: number, body: unknown }>} */
  routes: {},
  /** @type {any} */
  blocker: null,
  /** @type {(options: any) => Promise<boolean>} */
  confirm: async () => true,
}));

vi.mock("@tanstack/react-router", () => ({
  useBlocker: (/** @type {any} */ options) => {
    h.blocker = options;
  },
}));
vi.mock("@/components/confirm-dialog.jsx", () => ({ useConfirm: () => h.confirm }));
vi.mock("@/lib/api.js", () => {
  /** @param {string[]} path @returns {any} */
  const node = (path) =>
    new Proxy(() => undefined, {
      get(_, key) {
        if (typeof key !== "string") return undefined;
        if (!key.startsWith("$")) return node([...path, key]);
        return async (/** @type {any} */ args) => {
          const call = { method: key.slice(1).toUpperCase(), path: path.join("/"), args };
          h.calls.push(call);
          const out = h.routes[`${call.method} ${call.path}`]?.(args) ?? { status: 500, body: { error: { message: "down" } } };
          return new Response(JSON.stringify(out.body), { status: out.status ?? 200 });
        };
      },
    });
  return { api: node([]) };
});

const OPEN = "POST allocation-plans/:id/draft";
const SAVE = "PUT allocation-versions/:id/lines";
const STASH = "POST allocation-plans/:id/stash";

/** @param {string} id @param {string} status @param {number} pct @param {number} [revision] @returns {any} */
const version = (id, status, pct, revision = 0) => ({
  id,
  planId: "p1",
  version: 1,
  status,
  revision,
  lines: [
    { id: `${id}-l`, versionId: id, stage: 2, label: "Savings", basis: "pct_of_gross", value: pct, goalPct: null, accountId: "a1", sortOrder: 0 },
  ],
});

/** Saves whatever is sent, as the server does. @param {any} args */
const saved = (args) => ({
  body: {
    version: {
      ...version(args.param.id, "draft", 0, args.json.baseRevision + 1),
      lines: args.json.lines.map((/** @type {any} */ l, /** @type {number} */ i) => ({ ...l, id: `s${i}`, versionId: args.param.id, stage: 2 })),
    },
  },
});

const preview = /** @type {any} */ ({ plan: { id: "p1" }, active: { version: version("v-active", "active", 10) }, draft: null });

function setUp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const allowRef = { current: false };
  return renderHook(
    () => {
      const editor = useDraftEditor({ planId: "p1", preview });
      useDraftNavigationGuard({ allowRef, flush: editor.flush });
      return editor;
    },
    { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> },
  );
}

/** @param {ReturnType<typeof setUp>["result"]} result @param {string} valueText */
function type(result, valueText) {
  const id = result.current.lines[0]?.id ?? "";
  act(() => result.current.actions.updateLine(id, { valueText }));
}

const onScreen = () => useAllocationDraft.getState().lines[0]?.valueText;
/** @param {string} route */
const callsTo = (route) => h.calls.filter((c) => `${c.method} ${c.path}` === route);

beforeEach(() => {
  h.calls = [];
  h.confirm = vi.fn(async () => true);
  h.routes = { [OPEN]: () => ({ body: { draft: version("v-draft", "draft", 10), created: true } }), [SAVE]: saved };
  useAllocationDraft.getState().reset();
});

describe("when the other device applies or discards the changes being edited", () => {
  it("keeps what was typed, as new changes that do save", async () => {
    const { result } = setUp();
    type(result, "12");
    await waitFor(() => expect(callsTo(OPEN)).toHaveLength(1));
    // The version is no longer a draft by the time this save arrives.
    h.routes[SAVE] = (args) =>
      args.param.id === "v-draft"
        ? { status: 400, body: { error: { code: "immutable_version", message: "Version 1 is active." } } }
        : saved(args);
    h.routes[OPEN] = () => ({ body: { draft: version("v-next", "draft", 11), created: true } });

    let flushed;
    await act(async () => {
      flushed = await result.current.flush();
    });
    expect(flushed).toEqual({ ok: true });
    expect(onScreen()).toBe("12");
    expect(callsTo(SAVE).at(-1)?.args).toMatchObject({ param: { id: "v-next" }, json: { lines: [{ value: 12 }] } });
    expect(result.current.dirty).toBe(false);
  });
});

describe("when the changes can't be started", () => {
  it("says so, asks once rather than once per keystroke, and Retry opens them and saves", async () => {
    h.routes[OPEN] = () => ({ status: 503, body: { error: { message: "Restarting." } } });
    const { result } = setUp();
    type(result, "1");
    await waitFor(() => expect(result.current.saveFailure?.message).toBe("Restarting."));
    type(result, "12");
    type(result, "125");
    type(result, "12.5");
    expect(callsTo(OPEN)).toHaveLength(1);
    expect(result.current.dirty).toBe(true);

    h.routes[OPEN] = () => ({ body: { draft: version("v-draft", "draft", 10), created: true } });
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.dirty).toBe(false), { timeout: 4000 });
    expect(result.current.saveFailure).toBeNull();
    expect(callsTo(SAVE).at(-1)?.args.json.lines[0].value).toBe(12.5);
  });
});

describe("Use theirs", () => {
  /** A 409 carrying the other device's 25%. */
  async function inConflict() {
    h.routes[SAVE] = () => ({
      status: 409,
      body: { error: { code: "draft_changed", message: "Changed." }, version: version("v-draft", "draft", 25, 5) },
    });
    const view = setUp();
    type(view.result, "12");
    await act(async () => {
      await view.result.current.flush();
    });
    expect(view.result.current.conflict).not.toBeNull();
    return view;
  }

  it("keeps this device's copy in the history before showing theirs", async () => {
    h.routes[STASH] = () => ({ status: 201, body: { stashedVersion: 4 } });
    const { result } = await inConflict();
    await act(async () => {
      await result.current.useTheirs();
    });
    expect(callsTo(STASH)[0]?.args).toMatchObject({ param: { id: "p1" }, json: { lines: [{ label: "Savings", value: 12 }] } });
    expect(onScreen()).toBe("25");
    expect(result.current.conflict).toBeNull();
  });

  it("changes nothing when this device's copy can't be kept", async () => {
    const { result } = await inConflict();
    await act(async () => {
      await result.current.useTheirs();
    });
    expect(onScreen()).toBe("12");
    expect(result.current.conflict).not.toBeNull();
  });

  it("asks first when a line isn't finished, since that can't be stored", async () => {
    h.confirm = vi.fn(async () => false);
    const { result } = await inConflict();
    type(result, "");
    await act(async () => {
      await result.current.useTheirs();
    });
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(callsTo(STASH)).toHaveLength(0);
    expect(result.current.conflict).not.toBeNull();
  });
});

describe("leaving the page straight after typing", () => {
  it("saves and leaves, without asking", async () => {
    const { result } = setUp();
    type(result, "12");
    let blocked;
    await act(async () => {
      blocked = await h.blocker.shouldBlockFn();
    });
    expect(blocked).toBe(false);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(callsTo(SAVE).at(-1)?.args.json.lines[0].value).toBe(12);
  });

  it("asks when it can't be saved, and Stay stays", async () => {
    h.routes[SAVE] = () => ({ status: 503, body: { error: { message: "Restarting." } } });
    h.confirm = vi.fn(async () => false);
    const { result } = setUp();
    type(result, "12");
    let blocked;
    await act(async () => {
      blocked = await h.blocker.shouldBlockFn();
    });
    expect(blocked).toBe(true);
    expect(/** @type {any} */ (h.confirm).mock.calls[0][0].description).toContain("couldn't be saved");
    expect(onScreen()).toBe("12");
  });
});

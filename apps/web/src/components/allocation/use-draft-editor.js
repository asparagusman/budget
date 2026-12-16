import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { toast } from "sonner";
import { useStore } from "zustand";
import { useConfirm } from "@/components/confirm-dialog.jsx";
import { api } from "@/lib/api.js";
import { ApiError, apiErrorFrom } from "@/lib/api-error.js";
import {
  allocationDraftHistory,
  draftLinesSignature,
  draftLinesToPayload,
  draftProblems,
  serverLinesSignature,
  serverLinesToDraft,
  unfinishedLines,
  useAllocationDraft,
} from "@/lib/allocation-draft.js";
import { DraftChangedError, invalidateAllocation, saveErrorFrom } from "./allocation-queries.js";

/** @import { DraftLine } from "@/lib/allocation-draft.js" */
/** @import { Preview, Version } from "./allocation-types.js" */

const AUTOSAVE_DELAY_MS = 800;

/**
 * How long to wait before trying a failed autosave again: 2s, then doubling,
 * capped at a minute. Long enough not to hammer an API that is restarting,
 * short enough that a blip clears itself before anyone notices.
 *
 * @param {number} failures consecutive failures so far (1 after the first)
 */
function autosaveRetryDelay(failures) {
  return Math.min(60_000, 2_000 * 2 ** Math.max(0, failures - 1));
}

/**
 * Whether asking again could help. A network failure or a server error might
 * clear; a refusal (4xx) says the draft itself is the problem, and only an
 * edit changes that. A 401 is neither — the session ended, and the app has
 * already gone to sign-in.
 *
 * @param {unknown} err
 */
function isRetryableSaveError(err) {
  if (!(err instanceof ApiError)) return true;
  return err.status >= 500 || err.status === 408 || err.status === 429;
}

/**
 * @typedef {{ count: number, retryable: boolean, signature: string, message: string }} SaveFailure
 * @typedef {{ ok: true } | { ok: false, reason: "unfinished" | "conflict" | "failed", unfinished?: ReturnType<typeof unfinishedLines> }} FlushResult
 */

/**
 * The editing half of `/allocation`: the lines on screen for one plan, and
 * everything that keeps them safe.
 *
 * - **Whose lines.** The store outlives the page, so what is shown is read from
 *   it only when it holds THIS plan's lines; otherwise from the server's copy.
 *   A page for plan B therefore never shows plan A's lines, not even for the
 *   render before the effect that replaces them.
 * - **The first change opens the draft.** Editing is always on. The first edit
 *   takes the lines on screen into the store and asks the server for a draft;
 *   whatever is typed meanwhile stays in the store and is saved once the draft
 *   exists.
 * - **Autosave** with `baseRevision`, retried with backoff. A 409 stops it and
 *   keeps the local edits until the household chooses (`conflict`).
 * - **`flush`**: save now, or say why it can't be. Used before anything that
 *   leaves the lines behind (switching plan, income or date; Use; Apply; Load).
 *
 * @param {{ planId: string | null, preview: Preview | null }} args `preview`
 *   must be the preview for `planId` (it is fetched under a key that includes
 *   the plan), never another plan's.
 */
export function useDraftEditor({ planId, preview }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();

  const storePlanId = useAllocationDraft((s) => s.planId);
  const storeLines = useAllocationDraft((s) => s.lines);
  const dirty = useAllocationDraft((s) => s.dirty);
  const versionId = useAllocationDraft((s) => s.versionId);

  const serverDraft = preview?.draft ?? null;
  const activeVersion = preview?.active?.version ?? null;
  const serverRows = serverDraft?.version.lines ?? activeVersion?.lines ?? null;

  const mapped = useMemo(() => serverLinesToDraft(serverRows ?? []), [serverRows]);
  const mine = storePlanId !== null && storePlanId === planId;
  /** @type {DraftLine[]} */
  const lines = mine ? storeLines : mapped;

  const [conflict, setConflictState] = useState(/** @type {{ version: Version } | null} */ (null));
  const conflictRef = useRef(/** @type {{ version: Version } | null} */ (null));
  const setConflict = useCallback((/** @type {{ version: Version } | null} */ next) => {
    conflictRef.current = next;
    setConflictState(next);
  }, []);

  const [saveFailure, setSaveFailure] = useState(/** @type {SaveFailure | null} */ (null));
  // The save and the draft-opening on the wire, if any, so a flush can wait
  // for them rather than send a second PUT that might land first and be
  // overwritten by the older one.
  const savePromiseRef = useRef(/** @type {Promise<unknown> | null} */ (null));
  const createPromiseRef = useRef(/** @type {Promise<unknown> | null} */ (null));

  // Opening a draft from inside a save's error handler, which is defined first.
  const startCreateRef = useRef(() => {});

  // What the callbacks below need, read at call time so they can stay stable
  // (a row's `onChange` changing identity would re-render every row).
  const latest = useRef({ planId, serverDraft, activeVersion, failed: false });
  latest.current = { planId, serverDraft, activeVersion, failed: saveFailure !== null };

  // A failure and a conflict belong to the plan they happened on.
  useEffect(() => {
    setSaveFailure(null);
    setConflict(null);
  }, [planId, setConflict]);
  useEffect(() => {
    setSaveFailure(null);
  }, [versionId]);

  const saveLines = useMutation({
    // What to send is read from the store when the save STARTS, and its
    // signature travels with it: that is what `markSaved` records, so a
    // keystroke landing while this is in flight still counts as unsaved.
    mutationFn: async (
      /** @type {{ planId: string, versionId: string, lines: DraftLine[], revision: number }} */ draft,
    ) => {
      const res = await api["allocation-versions"][":id"].lines.$put({
        param: { id: draft.versionId },
        json: { lines: draftLinesToPayload(draft.lines), baseRevision: draft.revision },
      });
      if (!res.ok) throw await saveErrorFrom(res);
      return /** @type {{ version: Version }} */ (/** @type {unknown} */ (await res.json()));
    },
    onSuccess: (result, draft) => {
      setSaveFailure(null);
      const state = useAllocationDraft.getState();
      // A save for a draft since discarded, applied or swapped for another
      // plan's says nothing about the one on screen now.
      if (state.versionId === draft.versionId) {
        state.markSaved(
          draftLinesSignature(draft.lines),
          serverLinesSignature(result.version.lines),
          result.version.revision,
        );
      }
      // Write what was just saved into the cached preview too. Left alone the
      // cache keeps the draft as it was when the page opened, and a refetch or
      // a visit back would then look like the other device's edit. Only the
      // version is patched: the page recomputes the figures locally.
      queryClient.setQueriesData({ queryKey: ["allocation-preview", draft.planId] }, (
        /** @type {Preview | undefined} */ old,
      ) =>
        old && old.draft && old.draft.version.id === result.version.id
          ? {
              ...old,
              draft: {
                ...old.draft,
                version: { ...old.draft.version, lines: result.version.lines, revision: result.version.revision },
              },
            }
          : old,
      );
      queryClient.invalidateQueries({ queryKey: ["allocation-versions", draft.planId] });
    },
    onError: (err, draft) => {
      // Another device saved first. Nothing is thrown away and nothing is
      // retried: autosave waits for the choice.
      if (err instanceof DraftChangedError) {
        if (useAllocationDraft.getState().versionId === draft.versionId) setConflict({ version: err.version });
        return;
      }
      // The draft is gone: the other device applied it or set it aside. Saving
      // to it can never work again, so what is on screen becomes a new set of
      // changes on whatever the plan holds now.
      if (err instanceof ApiError && (err.code === "immutable_version" || err.code === "not_found")) {
        const state = useAllocationDraft.getState();
        if (state.versionId !== draft.versionId) return;
        state.detach();
        startCreateRef.current();
        toast.info("This plan was applied or changed on another device. What you typed is kept as new changes.");
        void invalidateAllocation(queryClient);
        return;
      }
      // Said in the status line above the sections, where it stays until the
      // save goes through; a toast too, but only for the first failure of a
      // run — a retry every few seconds toasting each time would be noise.
      setSaveFailure((previous) => {
        if (!previous) toast.error(`Couldn't save the changes: ${err.message}`);
        return {
          count: (previous?.count ?? 0) + 1,
          retryable: isRetryableSaveError(err),
          signature: draftLinesSignature(draft.lines),
          message: err.message,
        };
      });
    },
  });

  // Picked out on their own because react-query hands back a new result object
  // every render: depending on that would rebuild every callback below, and with
  // them every row, on each keystroke.
  const { mutateAsync: sendSave, isPending: saving } = saveLines;

  /** Sends the lines as they stand right now. */
  const runSave = useCallback(() => {
    const state = useAllocationDraft.getState();
    const current = latest.current.planId;
    if (!state.versionId || !current || state.planId !== current) return Promise.resolve();
    const promise = sendSave({
      planId: current,
      versionId: state.versionId,
      lines: state.lines,
      revision: state.revision,
    });
    savePromiseRef.current = promise;
    // The failure is handled by onError; this only stops tracking it.
    promise
      .catch(() => undefined)
      .finally(() => {
        if (savePromiseRef.current === promise) savePromiseRef.current = null;
      });
    return promise;
  }, [sendSave]);

  const createDraft = useMutation({
    mutationFn: async (/** @type {string} */ forPlanId) => {
      const res = await api["allocation-plans"][":id"].draft.$post({ param: { id: forPlanId } });
      if (!res.ok) throw await apiErrorFrom(res);
      return /** @type {{ draft: Version, created: boolean }} */ (/** @type {unknown} */ (await res.json()));
    },
    onSuccess: ({ draft, created }, forPlanId) => {
      setSaveFailure(null);
      const state = useAllocationDraft.getState();
      if (state.planId !== forPlanId) return;
      // A draft that was already open (another device made it a moment ago)
      // holds lines we didn't start from. Typing over them silently would
      // throw its edits away, so it is the same choice as a 409.
      if (!created && state.dirty && serverLinesSignature(draft.lines) !== state.savedSignature) {
        setConflict({ version: draft });
        return;
      }
      state.attach(draft.id, draft.lines, draft.revision);
      queryClient.invalidateQueries({ queryKey: ["allocation-plans"] });
      queryClient.invalidateQueries({ queryKey: ["allocation-versions", forPlanId] });
    },
    onError: (err, forPlanId) => {
      // Nothing was opened: take the lines back to what is on screen from the
      // server unless something was typed, in which case they stay, the status
      // line says they aren't saved, and it is tried again like a failed save.
      const state = useAllocationDraft.getState();
      if (state.planId !== forPlanId || state.versionId !== null) return;
      if (!state.dirty) {
        toast.error(`Couldn't start your changes: ${err.message}`);
        state.reset();
        return;
      }
      setSaveFailure((previous) => {
        if (!previous) toast.error(`Couldn't save the changes: ${err.message}`);
        return {
          count: (previous?.count ?? 0) + 1,
          retryable: isRetryableSaveError(err),
          signature: draftLinesSignature(state.lines),
          message: err.message,
        };
      });
    },
  });

  const { mutateAsync: sendCreate, isPending: opening } = createDraft;
  const startCreate = useCallback(() => {
    const current = latest.current.planId;
    if (!current || createPromiseRef.current) return;
    const promise = sendCreate(current);
    createPromiseRef.current = promise;
    promise
      .catch(() => undefined)
      .finally(() => {
        if (createPromiseRef.current === promise) createPromiseRef.current = null;
      });
  }, [sendCreate]);
  startCreateRef.current = startCreate;

  // Adopt the server's draft when it isn't the one already held — a fresh page
  // load, a different plan, or another device having saved. Never over unsaved
  // local edits: those are theirs until they choose (the conflict below).
  //
  // "Already held" is judged against the store's own record of what the server
  // wrote back on the last load or save, which outlives this page, so coming
  // back with the same draft loads nothing and our own save coming back
  // rounded isn't taken for someone else's edit.
  useEffect(() => {
    if (!planId || !preview) return;
    const state = useAllocationDraft.getState();
    const theirs = preview.draft?.version ?? null;

    if (!theirs) {
      if (state.planId === planId) {
        // Applied or discarded elsewhere. Unsaved edits stay (the next save
        // will say what happened); a copy with nothing unsaved goes.
        if (state.versionId !== null && !state.dirty) state.reset();
      } else if (state.planId !== null) {
        state.reset();
      }
      return;
    }

    if (state.planId === planId && state.versionId === theirs.id) {
      if (!state.dirty && theirs.revision !== state.revision) {
        if (serverLinesSignature(theirs.lines) !== state.serverSignature) {
          state.load(planId, theirs.id, theirs.lines, theirs.revision);
        } else {
          state.markSaved(state.savedSignature ?? "", state.serverSignature ?? undefined, theirs.revision);
        }
      }
      return;
    }

    if (state.planId === planId && state.dirty) {
      // Opening a draft right now (nothing to adopt: createDraft reconciles),
      // or edits on a version that is no longer the plan's draft.
      if (state.versionId !== null) setConflict({ version: theirs });
      return;
    }
    state.load(planId, theirs.id, theirs.lines, theirs.revision);
  }, [planId, preview, setConflict]);

  /**
   * Makes sure the store holds this plan's lines and a draft is being opened
   * for them. Called by every edit, before it is applied, so the first change
   * is the one that opens the draft and nothing it types is lost.
   */
  const openDraft = useCallback(() => {
    const { planId: current, serverDraft: draft, activeVersion: active } = latest.current;
    if (!current) return;
    const state = useAllocationDraft.getState();
    if (state.planId !== current) {
      if (draft) state.load(current, draft.version.id, draft.version.lines, draft.version.revision);
      else state.begin(current, active?.lines ?? []);
    }
    // After a failure the timer below tries again; one request per keystroke
    // at a server that is down helps nobody.
    if (useAllocationDraft.getState().versionId === null && !latest.current.failed) startCreate();
  }, [startCreate]);

  const actions = useMemo(
    () => ({
      /** @param {string} id @param {Partial<DraftLine>} patch */
      updateLine: (id, patch) => {
        openDraft();
        useAllocationDraft.getState().updateLine(id, patch);
      },
      /** @param {string} accountId */
      addLine: (accountId) => {
        openDraft();
        useAllocationDraft.getState().addLine(accountId);
      },
      /** @param {string} id */
      removeLine: (id) => {
        openDraft();
        useAllocationDraft.getState().removeLine(id);
      },
      /** @param {string} id @param {-1 | 1} direction */
      moveLine: (id, direction) => {
        openDraft();
        useAllocationDraft.getState().moveLine(id, direction);
      },
      /** @param {string} id @param {string} targetId */
      moveLineBefore: (id, targetId) => {
        openDraft();
        useAllocationDraft.getState().moveLineBefore(id, targetId);
      },
      undo: () => allocationDraftHistory.getState().undo(),
      redo: () => allocationDraftHistory.getState().redo(),
    }),
    [openDraft],
  );

  // The history is the store's, and another plan's steps are none of this
  // page's business.
  const pastDepth = useStore(allocationDraftHistory, (s) => s.pastStates.length);
  const futureDepth = useStore(allocationDraftHistory, (s) => s.futureStates.length);
  const undoDepth = mine ? pastDepth : 0;
  const redoDepth = mine ? futureDepth : 0;

  const problems = useMemo(() => (mine ? draftProblems(storeLines) : null), [mine, storeLines]);
  const problemCount = problems?.count ?? 0;
  const signature = useMemo(() => draftLinesSignature(lines), [lines]);

  // Debounced autosave so a reload never loses work and the other device sees
  // the same draft. Undo/redo stays local and instant — it never waits on this.
  useEffect(() => {
    if (!mine || !dirty) return undefined;
    // No draft to save to: the edit that needed one is opening it now, unless
    // that failed, and then this is what tries again.
    if (!versionId && (opening || !saveFailure)) return undefined;
    // The choice comes first: sending now would overwrite what the other
    // device saved.
    if (conflict) return undefined;
    // One save at a time. When this one settles the effect runs again, and
    // anything typed meanwhile is still dirty, so it goes next.
    if (saving) return undefined;
    // An incomplete line would only be refused, and refused with it goes
    // every other change in the draft. Hold everything until it's finished;
    // the line says what's missing and the status line says nothing is
    // being saved.
    if (versionId && problemCount > 0) return undefined;
    let delay = AUTOSAVE_DELAY_MS;
    if (saveFailure) {
      // Refused: sending the same draft again gets the same answer. Wait for
      // an edit (a new signature), then save as usual.
      if (!saveFailure.retryable && saveFailure.signature === signature) return undefined;
      // Unreachable or a server error: try again, backing off.
      if (saveFailure.retryable) delay = autosaveRetryDelay(saveFailure.count);
    }
    const timer = setTimeout(() => {
      if (versionId) void runSave().catch(() => undefined);
      else startCreate();
    }, delay);
    return () => clearTimeout(timer);
  }, [mine, dirty, versionId, signature, problemCount, saveFailure, saving, opening, conflict, runSave, startCreate]);

  /** "Retry now", whichever of the two requests it was that failed. */
  const retry = useCallback(() => {
    if (useAllocationDraft.getState().versionId) void runSave().catch(() => undefined);
    else startCreate();
  }, [runSave, startCreate]);

  /**
   * Saves what is on screen, or says why it can't. Waits for a draft that is
   * still being opened and for a save on the wire first.
   *
   * @returns {Promise<FlushResult>}
   */
  const flush = useCallback(/** @type {() => Promise<FlushResult>} */ (async () => {
    if (createPromiseRef.current) await createPromiseRef.current.catch(() => undefined);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (savePromiseRef.current) await savePromiseRef.current.catch(() => undefined);
      const state = useAllocationDraft.getState();
      if (state.planId !== latest.current.planId || !state.dirty) return /** @type {FlushResult} */ ({ ok: true });
      if (conflictRef.current) return { ok: false, reason: "conflict" };
      const unfinished = unfinishedLines(state.lines);
      if (unfinished.length > 0) return { ok: false, reason: "unfinished", unfinished };
      if (!state.versionId) {
        startCreate();
        await createPromiseRef.current?.catch(() => undefined);
        if (conflictRef.current) return { ok: false, reason: "conflict" };
        if (!useAllocationDraft.getState().versionId) return { ok: false, reason: "failed" };
        continue;
      }
      try {
        await runSave();
      } catch {
        if (conflictRef.current) return { ok: false, reason: "conflict" };
        // The draft was gone and a new one is being opened for these lines:
        // go round again and save to that.
        if (useAllocationDraft.getState().versionId !== null) return { ok: false, reason: "failed" };
      }
    }
    return useAllocationDraft.getState().dirty ? { ok: false, reason: "failed" } : { ok: true };
  }), [runSave, startCreate]);

  /** "Keep mine": their copy becomes the base, our lines are sent over it. */
  const keepMine = useCallback(() => {
    const theirs = conflictRef.current?.version;
    if (!theirs) return;
    useAllocationDraft.getState().rebase(theirs.id, theirs.lines, theirs.revision);
    setConflict(null);
    setSaveFailure(null);
  }, [setConflict]);

  const stashLines = useMutation({
    mutationFn: async (/** @type {{ planId: string, lines: DraftLine[] }} */ args) => {
      const res = await api["allocation-plans"][":id"].stash.$post({
        param: { id: args.planId },
        json: { lines: draftLinesToPayload(args.lines) },
      });
      if (!res.ok) throw await apiErrorFrom(res);
      return /** @type {{ stashedVersion: number }} */ (/** @type {unknown} */ (await res.json()));
    },
  });
  const { mutateAsync: sendStash, isPending: choosing } = stashLines;

  /**
   * "Use theirs": our lines make way for the other device's copy, and go into
   * the history first. If they can't be kept nothing is replaced, unless the
   * household says so: a line with no amount yet has nothing to store.
   */
  const useTheirs = useCallback(async () => {
    const theirs = conflictRef.current?.version;
    const current = latest.current.planId;
    if (!theirs || !current) return;
    const mineNow = useAllocationDraft.getState().lines;
    const unfinished = unfinishedLines(mineNow);
    if (unfinished.length > 0) {
      const ok = await confirm({
        title: "Use their copy?",
        description: `${unfinished[0]?.name} isn't finished, so your copy can't be kept in History. To keep it, finish that line first.`,
        confirmLabel: "Use theirs",
        cancelLabel: "Stay",
      });
      if (!ok) return;
    } else {
      try {
        const kept = await sendStash({ planId: current, lines: mineNow });
        toast.success(`Your copy is kept as version ${kept.stashedVersion}, in History.`);
      } catch (err) {
        toast.error(`Nothing was changed: your copy couldn't be kept. ${err instanceof Error ? err.message : ""}`.trim());
        return;
      }
    }
    useAllocationDraft.getState().load(current, theirs.id, theirs.lines, theirs.revision);
    setConflict(null);
    setSaveFailure(null);
    void invalidateAllocation(queryClient, { scope: "plan" });
  }, [confirm, queryClient, sendStash, setConflict]);

  return {
    lines,
    /** Whether an open draft is behind the lines on screen. */
    hasDraft: serverDraft !== null || (mine && (versionId !== null || dirty)),
    dirty: mine && dirty,
    saving: saving || opening,
    opening,
    problems,
    problemCount,
    saveFailure,
    conflict,
    signature,
    undoDepth,
    redoDepth,
    actions,
    flush,
    retry,
    keepMine,
    useTheirs,
    choosing,
  };
}

/**
 * Blocks leaving the page while there are edits that aren't saved, and asks.
 *
 * `useUnsavedGuard` takes a boolean from the render, and a navigation that
 * follows a save in the same tick sees the render before it. This reads the
 * store at the moment of navigation instead. The router asks its blockers on
 * every push, replace and back/forward, including one that changes only the
 * search (`?plan=`), so a change of plan, income or date goes through it too:
 * those are made by this page with `allowRef` set, after `flush` has either
 * saved or asked, so that they aren't asked twice.
 *
 * It saves first and asks only if that can't be done: a link pressed right
 * after typing is the ordinary case, and there is nothing to decide about it.
 *
 * @param {{ allowRef: import("react").RefObject<boolean>, flush: () => Promise<FlushResult> }} args
 */
export function useDraftNavigationGuard({ allowRef, flush }) {
  const confirm = useConfirm();

  useBlocker({
    enableBeforeUnload: () => useAllocationDraft.getState().dirty,
    shouldBlockFn: async () => {
      if (!useAllocationDraft.getState().dirty) return false;
      if (allowRef.current) return false;
      const flushed = await flush();
      if (flushed.ok) return false;
      const leave = await confirm({
        title: "Leave with changes that aren't saved?",
        description:
          flushed.reason === "unfinished"
            ? `${flushed.unfinished?.[0]?.name ?? "A line"} isn't finished, so your latest changes haven't been saved. Leave now and they're lost.`
            : flushed.reason === "conflict"
              ? "This plan was changed on another device and you haven't chosen which copy to keep. Leave now and your changes here are lost."
              : "Your latest changes couldn't be saved. Leave now and they're lost.",
        confirmLabel: "Leave",
        cancelLabel: "Stay",
      });
      // The blocker asks "should this navigation be blocked", which is the
      // opposite of what the operator was asked.
      return !leave;
    },
  });
}

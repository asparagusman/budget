import { toCents } from "@budget/engine";
import { create } from "zustand";
import { temporal } from "zundo";

/** @import { AllocationLine, Basis } from "@budget/engine" */

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   basis: Basis,
 *   valueText: string,
 *   goalPctText: string,
 *   accountId: string,
 * }} DraftLine
 *
 * The editor's own line shape. `valueText` and `goalPctText` are the raw
 * strings from their inputs, not numbers or nulls: the preview recomputes on
 * every keystroke, and a number would make "7." or "" unrepresentable — the
 * field would fight the operator mid-type. They also make undo restore exactly
 * what was typed.
 *
 * A plan holds its middle section and nothing else, so there is no stage: every
 * line here is "Save, Invest & Give". Costs and leftover are built around it
 * by the engine (`composeAllocationLines`).
 */

/**
 * One line as the server sends it. `id` is the stored row's, which is also what
 * the draft line is keyed by: opening a draft from the lines on screen then
 * keeps every row mounted, instead of remounting them (and dropping the focus
 * of the field being typed in) on the first keystroke.
 *
 * @typedef {{
 *   id?: string, label: string, basis: Basis, value: number | null, goalPct: number | null,
 *   accountId: string, sortOrder: number,
 * }} ServerLineRow
 */

// Ids are local to the editing session and never sent anywhere: PUT
// /allocation-versions/:id/lines replaces the whole set, so the server assigns
// its own. They only need to be unique for React keys and for the engine's
// line-to-result mapping.
let lineSeq = 0;
function nextLineId() {
  lineSeq += 1;
  return `draft-line-${lineSeq}`;
}

/**
 * The value input means a different thing per basis — a percentage, a dollar
 * amount, or a relative weight (see packages/schema/src/tables/allocation.js).
 * Stored `value` is a percentage, integer CENTS, or a weight to match, so the
 * text conversion has to know the basis both ways.
 *
 * @param {Basis} basis
 * @param {number | null} value
 */
export function lineValueToText(basis, value) {
  if (value === null) return "";
  return basis === "fixed_amount" ? String(value / 100) : String(value);
}

/**
 * @param {Basis} basis
 * @param {string} text
 * @returns {number | null}
 */
export function textToLineValue(basis, text) {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (Number.isNaN(parsed)) return null;
  return basis === "fixed_amount" ? toCents(parsed) : parsed;
}

/** @param {string} text */
function textToGoalPct(text) {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Draft line -> the engine's pure `AllocationLine`, always in the middle
 * section (stage 2). The one conversion the live preview depends on;
 * everything downstream of it is engine arithmetic.
 *
 * @param {DraftLine} line
 * @returns {AllocationLine}
 */
export function draftLineToEngine(line) {
  return {
    id: line.id,
    stage: 2,
    label: line.label,
    basis: line.basis,
    value: textToLineValue(line.basis, line.valueText),
    goalPct: textToGoalPct(line.goalPctText),
    accountId: line.accountId,
  };
}

/**
 * Draft line -> the API's line payload. `sortOrder` comes from the line's
 * position, so a drag or a move up/down is what persists — there is no
 * separate ordering field for the operator to get wrong. No `stage`: the API
 * stores every line in the middle section.
 *
 * @param {DraftLine[]} lines
 */
export function draftLinesToPayload(lines) {
  return lines.map((line, index) => ({
    label: line.label.trim() === "" ? "Untitled" : line.label.trim(),
    basis: /** @type {"pct_of_gross" | "pct_of_remaining" | "fixed_amount" | "sweep"} */ (line.basis),
    value: textToLineValue(line.basis, line.valueText),
    goalPct: textToGoalPct(line.goalPctText),
    accountId: line.accountId,
    sortOrder: index,
  }));
}

/**
 * Server line -> draft line.
 *
 * @param {ServerLineRow} row
 * @returns {DraftLine}
 */
export function serverLineToDraft(row) {
  return {
    id: row.id ?? nextLineId(),
    label: row.label,
    basis: row.basis,
    valueText: lineValueToText(row.basis, row.value),
    goalPctText: row.goalPct === null ? "" : String(row.goalPct),
    accountId: row.accountId,
  };
}

/**
 * Server lines -> draft lines, in the order the server means them.
 *
 * @param {ServerLineRow[]} rows
 * @returns {DraftLine[]}
 */
export function serverLinesToDraft(rows) {
  return [...rows].sort((a, b) => a.sortOrder - b.sortOrder).map(serverLineToDraft);
}

/**
 * A stable signature of what the server holds, used to tell "this draft
 * changed in the other session" from "this is the same draft we already have".
 * Deliberately ignores line ids, which are reassigned on every save.
 *
 * @param {Omit<ServerLineRow, "id">[]} rows
 */
export function serverLinesSignature(rows) {
  return JSON.stringify(
    [...rows].sort((a, b) => a.sortOrder - b.sortOrder).map((r) => [r.label, r.basis, r.value, r.goalPct, r.accountId]),
  );
}

/**
 * The same signature for the draft being edited — what `serverLinesSignature`
 * will read once this draft is saved. Built from the save payload itself, so
 * whatever a save normalises (a blank label sent as "Untitled", stray spaces,
 * the position becoming `sortOrder`) normalises here too, and a draft compares
 * equal to the server copy it was loaded from or saved as. That equality is
 * what `dirty` is.
 *
 * @param {DraftLine[]} lines
 */
export function draftLinesSignature(lines) {
  return serverLinesSignature(draftLinesToPayload(lines));
}

// The API's own limits on a line (packages/schema/src/zod/allocation.js), so a
// draft that breaks one is caught here and marked on its row rather than sent
// and refused — which used to 400 the WHOLE autosave, with nothing on screen
// saying which line was the problem.
const LABEL_MAX = 160;
const VALUE_MAX = 99_999_999;

/**
 * Why this line can't be saved yet, or null when it can. Mirrors the API's
 * checks (`basisValueError` and the line schema), worded for the row it is
 * shown under. A line part-way through being typed is the usual case — a new
 * row with no value yet, or "150" on its way to "15" — so these read as
 * "finish this", not as a fault. `field` says which control it is about, so
 * the row can mark that one and not its neighbours.
 *
 * @typedef {{ field: "label" | "basis" | "value" | "goal" | "destination", message: string }} LineProblem
 *
 * @param {DraftLine} line
 * @returns {LineProblem | null}
 */
export function draftLineProblem(line) {
  if (line.label.trim().length > LABEL_MAX) {
    return { field: "label", message: `The name can be at most ${LABEL_MAX} characters.` };
  }
  if (line.accountId === "") return { field: "destination", message: "Choose where this goes." };

  const value = textToLineValue(line.basis, line.valueText);
  if (value === null) {
    return {
      field: "value",
      message: line.valueText.trim() === "" ? "Needs a value." : "The value isn't a number.",
    };
  }
  if (value < 0) return { field: "value", message: "The value can't be negative." };
  if ((line.basis === "pct_of_gross" || line.basis === "pct_of_remaining") && value > 100) {
    return { field: "value", message: "A percentage — 100 is the most it can be." };
  }
  if (value > VALUE_MAX) return { field: "value", message: "The value is too large." };

  if (line.goalPctText.trim() !== "") {
    const goal = textToGoalPct(line.goalPctText);
    if (goal === null) return { field: "goal", message: "The goal isn't a number." };
    if (goal < 0 || goal > 100) return { field: "goal", message: "The goal is a percentage — between 0 and 100." };
  }
  return null;
}

/**
 * Every reason the draft can't be saved as it stands, per line. Empty means the
 * draft can be sent.
 *
 * @param {DraftLine[]} lines
 */
export function draftProblems(lines) {
  /** @type {Map<string, LineProblem>} */
  const byLine = new Map();
  for (const line of lines) {
    const problem = draftLineProblem(line);
    if (problem) byLine.set(line.id, problem);
  }
  return { byLine, count: byLine.size };
}

/**
 * The lines that can't be saved yet, by name, for a sentence that says which
 * ("Mojo needs a value") instead of dropping them.
 *
 * @param {DraftLine[]} lines
 * @returns {{ id: string, name: string, message: string }[]}
 */
export function unfinishedLines(lines) {
  const out = [];
  for (const line of lines) {
    const problem = draftLineProblem(line);
    if (problem) out.push({ id: line.id, name: line.label.trim() === "" ? "A line with no name" : line.label.trim(), message: problem.message });
  }
  return out;
}

/**
 * Leading-edge throttle: runs `fn` on the FIRST call of a burst and swallows
 * the rest. That direction matters for undo — the state worth remembering is
 * the one from before the operator started typing, not the one from the last
 * keystroke, which is where a trailing debounce would land.
 *
 * @template {unknown[]} A
 * @param {(...args: A) => void} fn
 * @param {number} ms
 */
function throttleLeading(fn, ms) {
  let last = 0;
  return (/** @type {A} */ ...args) => {
    const now = Date.now();
    if (now - last < ms) return;
    last = now;
    fn(...args);
  };
}

// One undo step per burst of typing rather than one per character: an
// operator dragging a percentage from 8 to 12 pressed two keys, and having to
// press undo twice to get back reads as a bug. A structural edit (adding a
// line, a reorder) inside the same 300ms window rides along in that one step;
// rare enough to be worth the trade.
const HISTORY_THROTTLE_MS = 300;

// 100 steps is deep enough that the operator never hits the end during a real
// editing session, and shallow enough that the whole history stays small.
const HISTORY_LIMIT = 100;

/**
 * Puts a whole different set of lines in the store: a draft loaded, started or
 * put away. None of those is an edit, so the history starts again from here.
 * Tracking is paused while it happens rather than only cleared afterwards:
 * otherwise this would count as the start of a burst of typing, and the first
 * real edit, made in the same moment, would leave nothing to undo.
 *
 * @param {() => void} replace
 */
function startHistoryAgain(replace) {
  const history = useAllocationDraft.temporal.getState();
  history.pause();
  replace();
  history.resume();
  history.clear();
}

/**
 * The draft being edited, with undo/redo over it. History lives here and
 * nowhere else: undo never round-trips to the server, it just replays a
 * previous `lines` array. Autosave is a separate concern — the page debounces a
 * PUT off `dirty`.
 *
 * `planId` says whose lines these are. The store outlives the page, so a page
 * for plan B must never read lines left here by plan A, even for one render.
 *
 * `versionId` is null while the first change is opening the draft on the
 * server (POST /:id/draft). The lines are held here the whole time, so what is
 * typed meanwhile isn't lost: once the draft exists, it simply differs from
 * what the server holds and is saved.
 *
 * `dirty` is derived, never set: it is "this draft's signature differs from
 * `savedSignature`" (see the subscription below the store). It used to be a
 * flag every edit set and every save cleared, and both halves lost work:
 *
 * - A save clearing it unconditionally dropped whatever was typed while that
 *   save was in flight — the edit was on screen, `dirty` said it wasn't, and
 *   nothing ever sent it.
 * - An undo after a save restored older lines without setting it, so the
 *   draft looked saved, autosave never ran, and Apply promoted the lines the
 *   operator had just undone.
 *
 * Comparing signatures makes both impossible: a save marks saved exactly the
 * signature it SENT, and any state that differs from that — however it came
 * about — is dirty.
 */
export const useAllocationDraft = create(
  temporal(
    /** @returns {{
     *   planId: string | null,
     *   versionId: string | null,
     *   revision: number,
     *   lines: DraftLine[],
     *   dirty: boolean,
     *   savedSignature: string | null,
     *   serverSignature: string | null,
     *   load: (planId: string, versionId: string, rows: ServerLineRow[], revision: number) => void,
     *   begin: (planId: string, rows: ServerLineRow[]) => void,
     *   attach: (versionId: string, rows: ServerLineRow[], revision: number) => void,
     *   rebase: (versionId: string, rows: ServerLineRow[], revision: number) => void,
     *   detach: () => void,
     *   reset: () => void,
     *   markSaved: (sentSignature: string, serverSignature?: string, revision?: number) => void,
     *   updateLine: (id: string, patch: Partial<DraftLine>) => void,
     *   addLine: (accountId: string) => void,
     *   removeLine: (id: string) => void,
     *   moveLine: (id: string, direction: -1 | 1) => void,
     *   moveLineBefore: (id: string, targetId: string) => void,
     * }} */
    (set, get) => ({
      planId: null,
      versionId: null,
      // The server's save counter for this draft. Sent with every save so a
      // second device's save in between is noticed instead of overwritten.
      revision: 0,
      /** @type {DraftLine[]} */
      lines: [],
      dirty: false,
      // What the server holds for this draft as far as this browser knows:
      // the signature loaded, or the one each save SENT. `dirty` is the draft
      // differing from it. Kept HERE, with `serverSignature` below, not in
      // the page, so both outlive the page: a component ref
      // started over at null on every visit, which made the page re-adopt
      // the cached preview each time — new line ids, so every row remounted
      // — and that cache could be older than this browser's own last
      // autosave (.claude/plans/perf-inp-plan.md, P2 #1).
      /** @type {string | null} */
      savedSignature: null,
      // The same record as the server itself wrote it back, which is what a
      // refetched preview will show. Usually identical to `savedSignature`;
      // it differs only when the database rounds what was sent (a goal of
      // 12.345% is stored as 12.35). The page compares refetches against
      // THIS, so our own rounded save isn't mistaken for the other session's
      // edit and reloaded over the operator's undo history.
      /** @type {string | null} */
      serverSignature: null,

      load: (planId, versionId, rows, revision) => {
        const signature = serverLinesSignature(rows);
        startHistoryAgain(() =>
          set({
            planId,
            versionId,
            revision,
            lines: serverLinesToDraft(rows),
            dirty: false,
            savedSignature: signature,
            serverSignature: signature,
          }),
        );
      },

      // The first change on a plan with no open draft: take the lines on
      // screen as the starting point, before the server has a draft to point
      // at. `savedSignature` is what they came from, so the change that
      // follows reads as unsaved.
      begin: (planId, rows) => {
        const signature = serverLinesSignature(rows);
        startHistoryAgain(() =>
          set({
            planId,
            versionId: null,
            revision: 0,
            lines: serverLinesToDraft(rows),
            dirty: false,
            savedSignature: signature,
            serverSignature: signature,
          }),
        );
      },

      // The server's draft now exists. Lines are left as typed; what changes is
      // what they are compared with, so anything typed while the draft was
      // being opened is unsaved and goes next.
      attach: (versionId, rows, revision) => {
        const signature = serverLinesSignature(rows);
        set({ versionId, revision, savedSignature: signature, serverSignature: signature });
      },

      // "Keep mine": the other device's copy is now the base, our lines stay.
      rebase: (versionId, rows, revision) => {
        const signature = serverLinesSignature(rows);
        set({ versionId, revision, savedSignature: signature, serverSignature: signature });
      },

      // The draft these lines were being saved to is gone: applied or set aside
      // on another device. The lines stay, unsaved, until a new one is opened.
      detach: () => set({ versionId: null, revision: 0 }),

      reset: () => {
        // Already empty: leave it be. The page calls this on every visit to a
        // plan with no draft, and a fresh `lines: []` re-rendered everything
        // subscribed to the lines for nothing.
        const state = get();
        if (
          state.planId === null &&
          state.versionId === null &&
          state.lines.length === 0 &&
          !state.dirty &&
          state.savedSignature === null
        ) {
          return;
        }
        startHistoryAgain(() =>
          set({
            planId: null,
            versionId: null,
            revision: 0,
            lines: [],
            dirty: false,
            savedSignature: null,
            serverSignature: null,
          }),
        );
      },

      // `sentSignature` is the draft's signature at the moment the save was
      // SENT, not now: anything typed while it was in flight still differs
      // from it, so the draft stays dirty and the next autosave sends it.
      // Comparing against what was sent — not what came back — is also what
      // stops a rounded value from looking unsaved forever and autosaving in
      // a loop.
      markSaved: (sentSignature, serverSignature = sentSignature, revision) =>
        set((state) => ({
          savedSignature: sentSignature,
          serverSignature,
          revision: revision ?? state.revision,
        })),

      // Every edit below only changes the lines; `dirty` follows from them
      // (see the subscription after the store).
      updateLine: (id, patch) =>
        set((state) => ({
          lines: state.lines.map((line) => (line.id === id ? { ...line, ...patch } : line)),
        })),

      // A new line is a percentage of pay, the most common kind. A starting
      // value in an editable control, never a rule.
      addLine: (accountId) =>
        set((state) => ({
          lines: [
            ...state.lines,
            {
              id: nextLineId(),
              label: "",
              basis: "pct_of_gross",
              valueText: "",
              goalPctText: "",
              accountId,
            },
          ],
        })),

      removeLine: (id) => set((state) => ({ lines: state.lines.filter((line) => line.id !== id) })),

      moveLine: (id, direction) =>
        set((state) => {
          const index = state.lines.findIndex((line) => line.id === id);
          const line = state.lines[index];
          const target = state.lines[index + direction];
          if (index === -1 || !line || !target) return state;
          const next = [...state.lines];
          next[index] = target;
          next[index + direction] = line;
          return { lines: next };
        }),

      moveLineBefore: (id, targetId) =>
        set((state) => {
          if (id === targetId) return state;
          const line = state.lines.find((l) => l.id === id);
          const target = state.lines.find((l) => l.id === targetId);
          if (!line || !target) return state;
          const without = state.lines.filter((l) => l.id !== id);
          const to = without.indexOf(target);
          return { lines: [...without.slice(0, to), line, ...without.slice(to)] };
        }),
    }),
    {
      // The lines are undoable; `dirty`, `versionId`, `planId` and the
      // signatures are bookkeeping.
      partialize: (state) => ({ lines: state.lines }),
      // ...and a set that touches only bookkeeping records nothing. Without
      // this every autosave's `markSaved` pushed a copy of the current lines
      // onto the undo stack and cleared redo: one press of Undo after a save
      // did nothing visible, and the undo counter crept up on its own.
      equality: (past, current) => past.lines === current.lines,
      limit: HISTORY_LIMIT,
      handleSet: (handleSet) => throttleLeading(handleSet, HISTORY_THROTTLE_MS),
    },
  ),
);

/**
 * Whether the draft differs from what the server was last known to hold.
 *
 * @param {{ lines: DraftLine[], savedSignature: string | null }} state
 */
function isDirty(state) {
  if (state.savedSignature === null) return false;
  return draftLinesSignature(state.lines) !== state.savedSignature;
}

// `dirty`, kept in step with the lines and the saved signature — whatever
// changed them. A subscription rather than a line in each action, because undo
// and redo don't go through the actions: zundo writes the past lines straight
// into the store, and an undo back past a save is exactly the change that has
// to make the draft dirty again. The `setState` here touches only `dirty`, so
// it records no history and does not re-trigger itself.
useAllocationDraft.subscribe((state, previous) => {
  if (state.lines === previous.lines && state.savedSignature === previous.savedSignature) {
    return;
  }
  const dirty = isDirty(state);
  if (dirty !== state.dirty) useAllocationDraft.setState({ dirty });
});

/** The temporal (undo/redo) store behind `useAllocationDraft`. */
export const allocationDraftHistory = useAllocationDraft.temporal;

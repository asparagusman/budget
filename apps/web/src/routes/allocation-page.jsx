import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { AlertTriangleIcon, ArrowLeftRightIcon, CheckIcon, ClipboardCopyIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { sumCents } from "@budget/engine";
import { Button } from "@/components/ui/button.jsx";
import { EmptyState } from "@/components/empty-state.jsx";
import { PanelSkeleton, SectionsSkeleton } from "@/components/loading.jsx";
import { Notice } from "@/components/notice.jsx";
import { PageHeader } from "@/components/page-header.jsx";
import { QueryError } from "@/components/query-error.jsx";
import { useConfirm } from "@/components/confirm-dialog.jsx";
import {
  ChangeVariantDialog,
  LeftoverSplitsDialog,
  NewPlanDialog,
  RenamePlanDialog,
  UsePlanDialog,
} from "@/components/allocation/dialogs.jsx";
import { CostsSection, LeftoverSection } from "@/components/allocation/costs-leftover.jsx";
import {
  buildTransferRows,
  changedRows,
  comparisonRows,
  computeForLines,
  diffAgainstCurrent,
  sameFigures,
} from "@/components/allocation/figures.js";
import { VersionHistory } from "@/components/allocation/history.jsx";
import { MiddleSection } from "@/components/allocation/middle-section.jsx";
import { NowBeside, comparisonLabels } from "@/components/allocation/now-beside.jsx";
import { NoPlanNotices, OverAllocationNotice, PreviewWarnings } from "@/components/allocation/notices.jsx";
import { PlanPickers, PreviewBanner, ViewSwitch } from "@/components/allocation/pickers.jsx";
import { ConflictNotice, DraftSaveStatus, PlanStatus } from "@/components/allocation/plan-status.jsx";
import {
  archiveText,
  chooseSelectedPlan,
  defaultOn,
  fromOptions,
  scheduledVariantOn,
  variantsWithoutPlan,
} from "@/components/allocation/plan-selection.js";
import { MobilePreviewDrawer, PreviewPanel } from "@/components/allocation/transfers.jsx";
import { previewQueryOptions, versionsQueryOptions } from "@/components/allocation/allocation-queries.js";
import { useDraftEditor, useDraftNavigationGuard } from "@/components/allocation/use-draft-editor.js";
import { usePlanActions } from "@/components/allocation/use-plan-actions.js";
import { ApiError } from "@/lib/api-error.js";
import { draftLinesToPayload, serverLinesSignature, unfinishedLines, useAllocationDraft } from "@/lib/allocation-draft.js";
import { registerCommands } from "@/lib/commands.js";
import { CADENCE_PERIOD_NOUNS } from "@/lib/constants.js";
import { copyText } from "@/lib/copy-text.js";
import { formatPayday } from "@/lib/plans.js";
import { useSettings } from "@/lib/settings.jsx";
import { useTodayIso } from "@/lib/use-today.js";
import { cn } from "@/lib/utils.js";
import { LG, useMediaQuery } from "@/lib/use-media-query.js";
import {
  accountsQueryOptions,
  allocationPlansQueryOptions,
  incomeVariantsQueryOptions,
  paySegmentsQueryOptions,
  variantScheduleQueryOptions,
} from "@/lib/queries.js";

/** @import { Cadence } from "@budget/engine" */
/** @import { Plan } from "@/lib/plans.js" */
/** @import { FlushResult } from "@/components/allocation/use-draft-editor.js" */
/** @import { Version } from "@/components/allocation/allocation-types.js" */

/**
 * Why the lines couldn't be saved, in a sentence for the question "switch
 * anyway?".
 *
 * @param {Extract<FlushResult, { ok: false }>} result
 */
function leaveText(result) {
  if (result.reason === "unfinished") {
    const first = result.unfinished?.[0];
    return `${first?.name ?? "A line"} isn't finished (${(first?.message ?? "").replace(/\.$/, "").toLowerCase()}), so your changes since the last save haven't been saved. Switch now and they're lost.`;
  }
  if (result.reason === "conflict") {
    return "This plan was changed on another device and you haven't chosen which copy to keep. Switch now and your changes here are lost.";
  }
  return "Your latest changes couldn't be saved. Switch now and they're lost.";
}

/**
 * The one place a plan is looked at and changed. It answers, at a glance:
 * which plan is this, is it the one in use, and what would the button do and
 * when. Costs come out first, then the middle that the plan holds, then what is
 * left; the transfers beside it say what to set at the bank.
 */
export function AllocationPage() {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const isDesktop = useMediaQuery(LG);
  const search = /** @type {{ plan?: string, on?: string, income?: string }} */ (useSearch({ strict: false }));
  const today = useTodayIso();
  const { locale } = useSettings();
  const actions = usePlanActions();

  const [view, setView] = useState(/** @type {Cadence | null} */ (null));
  const [previewOpen, setPreviewOpen] = useState(false);
  const [dragTargetId, setDragTargetId] = useState(/** @type {string | null} */ (null));
  const draggingIdRef = useRef(/** @type {string | null} */ (null));
  // Set by this page around its own navigations: they have flushed or asked
  // already, and the blocker shouldn't ask again.
  const allowLeaveRef = useRef(false);

  const [useDialog, setUseDialog] = useState(/** @type {"use" | "apply" | null} */ (null));
  const [renameOpen, setRenameOpen] = useState(false);
  const [variantOpen, setVariantOpen] = useState(false);
  const [splitsOpen, setSplitsOpen] = useState(false);
  const [newPlan, setNewPlan] = useState(
    /** @type {{ variantId: string, name: string } | null} */ (null),
  );
  const [newPlanError, setNewPlanError] = useState(/** @type {string | null} */ (null));
  const [loadNote, setLoadNote] = useState(/** @type {string | null} */ (null));

  const plansQuery = useQuery(allocationPlansQueryOptions(today));
  const variantsQuery = useQuery(incomeVariantsQueryOptions());
  const accountsQuery = useQuery(accountsQueryOptions());
  const scheduleQuery = useQuery(variantScheduleQueryOptions());
  const segmentsQuery = useQuery(paySegmentsQueryOptions());

  const payload = plansQuery.data ?? null;
  const plans = useMemo(() => payload?.plans ?? [], [payload]);
  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);
  const variants = useMemo(
    () => (variantsQuery.data?.variants ?? []).map((v) => ({ id: v.id, name: v.name })),
    [variantsQuery.data],
  );
  const variantNames = useMemo(() => new Map(variants.map((v) => [v.id, v.name])), [variants]);
  const entries = useMemo(() => scheduleQuery.data ?? [], [scheduleQuery.data]);

  // Which plan: the one asked for, else the one in use now. A `?plan=` that
  // isn't in the list yet (just created, list still refreshing) waits for the
  // refresh rather than opening on a different plan.
  //
  // A bare /allocation keeps the plan it opened on. "The one in use now" can
  // change while the page is open (another device, midnight), and moving to it
  // would take the screen, and anything half typed, out from under the person.
  const [openedOn, setOpenedOn] = useState(/** @type {string | null} */ (null));
  const chosen = payload ? chooseSelectedPlan(payload, search.plan ?? openedOn ?? undefined) : { plan: null, missing: false };
  const plan = chosen.missing && plansQuery.isFetching ? null : chosen.plan;
  const planId = plan?.id ?? null;
  useEffect(() => {
    setOpenedOn(search.plan ? null : planId);
  }, [search.plan, planId]);
  const on = search.on ?? (plan ? defaultOn(plan, today) : today);
  const incomeId = search.income ?? plan?.incomeVariantId ?? null;
  const previewVariantId = plan && incomeId && incomeId !== plan.incomeVariantId ? incomeId : null;

  const previewQuery = useQuery({
    ...previewQueryOptions({ planId: planId ?? "", on, variantId: previewVariantId, today }),
    enabled: planId !== null,
    // Moving between incomes and days of the SAME plan keeps the figures on
    // screen while the next ones arrive. Another plan's never carries over.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === planId ? previous : undefined),
  });
  const preview = previewQuery.data && previewQuery.data.plan.id === planId ? previewQuery.data : null;
  const inputs = preview?.inputs ?? null;

  const versionsQuery = useQuery({ ...versionsQueryOptions(planId ?? ""), enabled: planId !== null });

  const editor = useDraftEditor({ planId, preview });
  useDraftNavigationGuard({ allowRef: allowLeaveRef, flush: editor.flush });

  // The choice is at the top of the page and the typing happens well below it,
  // so a message that stays until it is made says that saving has stopped.
  const conflictRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const inConflict = editor.conflict !== null;
  useEffect(() => {
    if (!inConflict) return undefined;
    const id = toast.warning("This plan was changed on another device, so your changes aren't saving.", {
      duration: Infinity,
      action: {
        label: "Choose",
        onClick: (event) => {
          event.preventDefault();
          conflictRef.current?.scrollIntoView({ block: "center" });
        },
      },
    });
    return () => void toast.dismiss(id);
  }, [inConflict]);

  // The same pure engine the API calls, on every keystroke.
  const result = useMemo(() => (inputs ? computeForLines(inputs, editor.lines) : null), [inputs, editor.lines]);

  const current = preview?.current ?? null;
  const now = preview?.now ?? null;
  const diff = useMemo(
    () =>
      inputs
        ? diffAgainstCurrent({
            current,
            shown: result,
            shownCadence: inputs.payCadence,
            nowCadence: now?.inputs.payCadence ?? null,
          })
        : null,
    [current, result, inputs, now],
  );
  const rows = useMemo(() => buildTransferRows({ current, shown: result, diff, accounts }), [current, result, diff, accounts]);
  const totalPerPayCents = result ? sumCents(result.transfers.map((t) => t.perPayCents)) : 0;
  const toChange = changedRows(rows).length;

  const shownView = view ?? (inputs?.hasPrimaryPaySchedule ? inputs.payCadence : "monthly");

  // What the one button is for. Changes are "not applied yet" only against a
  // plan that is in use; a plan that isn't is waiting to be used, edits or not.
  const activeSignature = preview?.active ? serverLinesSignature(preview.active.version.lines) : null;
  const hasChanges =
    preview !== null && editor.hasDraft && (activeSignature === null ? editor.lines.length > 0 : editor.signature !== activeSignature);
  const variantName = plan?.incomeVariantName ?? "its income";
  const primary = !plan
    ? null
    : !plan.isInUse
      ? { kind: /** @type {const} */ ("use"), label: `Use for ${variantName}` }
      : hasChanges
        ? { kind: /** @type {const} */ ("apply"), label: "Apply changes" }
        : null;

  // ── The real case ─────────────────────────────────────────────────────
  // The button acts on the plan for ITS variant, whatever is previewed: today
  // if that variant is running, else the day it starts. If what is on screen
  // isn't that case, it is fetched when the dialog opens.
  const realOn = plan ? (plan.variantRunning ? today : (plan.variantStartsOn ?? today)) : today;
  const screenIsReal = previewVariantId === null && on === realOn;
  const realQuery = useQuery({
    ...previewQueryOptions({ planId: planId ?? "", on: realOn, variantId: null, today }),
    enabled: planId !== null && useDialog !== null && !screenIsReal,
  });
  // While another income or day is loading, the figures on screen are still the
  // last one's, and they must not be what is confirmed.
  const changingView = previewQuery.isPlaceholderData;
  const realPreview =
    useDialog === null
      ? null
      : screenIsReal
        ? changingView
          ? null
          : preview
        : realQuery.data?.plan.id === planId
          ? realQuery.data
          : null;
  const realRows = useMemo(() => {
    if (!realPreview) return [];
    const shown = computeForLines(realPreview.inputs, editor.lines);
    return buildTransferRows({
      current: realPreview.current,
      shown,
      diff: diffAgainstCurrent({
        current: realPreview.current,
        shown,
        shownCadence: realPreview.inputs.payCadence,
        nowCadence: realPreview.now?.inputs.payCadence ?? null,
      }),
      accounts,
    });
  }, [realPreview, editor.lines, accounts]);

  const dialogProblem = (() => {
    const unfinished = unfinishedLines(editor.lines);
    if (unfinished.length > 0) {
      return `${unfinished[0]?.name} isn't finished (${(unfinished[0]?.message ?? "").replace(/\.$/, "").toLowerCase()}). Finish or remove it first.`;
    }
    if (editor.conflict) return "This plan was changed on another device. Choose Keep mine or Use theirs first.";
    return null;
  })();

  // ── Navigation ────────────────────────────────────────────────────────
  /**
   * Moves to another plan, income or day. Saves what is being edited first; if
   * that can't be done and the lines would be left behind (another plan), asks.
   * An income or a day on the same plan leaves the lines where they are, so
   * nothing can be lost by it.
   *
   */
  const go = useCallback(
    async (
      /** @type {{ plan?: string, on?: string, income?: string }} */ next,
      /** @type {{ leavesPlan: boolean }} */ { leavesPlan },
    ) => {
      const flushed = await editor.flush();
      if (!flushed.ok && leavesPlan) {
        const leave = await confirm({
          title: "Switch plan with changes that aren't saved?",
          description: leaveText(flushed),
          confirmLabel: "Switch anyway",
          cancelLabel: "Stay",
        });
        if (!leave) return false;
      }
      allowLeaveRef.current = true;
      try {
        await navigate({ to: "/allocation", search: { plan: next.plan, on: next.on, income: next.income } });
      } finally {
        allowLeaveRef.current = false;
      }
      return true;
    },
    [confirm, editor, navigate],
  );

  /** @param {string} id */
  const selectPlan = (id) => {
    if (id === planId) return;
    // Choosing a plan clears the other two: its own income, from the day it
    // starts (or today).
    void go({ plan: id }, { leavesPlan: true });
  };

  /** @param {string} variantId */
  const selectIncome = (variantId) => {
    if (!plan) return;
    void go(
      { plan: plan.id, on: search.on, income: variantId === plan.incomeVariantId ? undefined : variantId },
      { leavesPlan: false },
    );
  };

  /** @param {string} day */
  const selectFrom = (day) => {
    if (!plan) return;
    // A payday brings in the income scheduled for it.
    const scheduled = scheduledVariantOn(entries, day);
    void go(
      { plan: plan.id, on: day, income: scheduled && scheduled !== plan.incomeVariantId ? scheduled : undefined },
      { leavesPlan: false },
    );
  };

  const resetPreview = () => {
    if (plan) void go({ plan: plan.id }, { leavesPlan: false });
  };

  const fromDays = useMemo(() => fromOptions(segmentsQuery.data ?? [], today), [segmentsQuery.data, today]);

  // ── Buttons ───────────────────────────────────────────────────────────
  async function confirmUse(/** @type {string | null} */ note) {
    if (!plan || !useDialog) return;
    const flushed = await editor.flush();
    if (!flushed.ok) {
      toast.error(
        flushed.reason === "unfinished"
          ? "A line isn't finished, so the changes couldn't be saved."
          : flushed.reason === "conflict"
            ? "This plan was changed on another device. Choose which copy to keep first."
            : "The latest changes couldn't be saved, so nothing was applied.",
      );
      return;
    }
    try {
      const done = await actions.applyPlan.mutateAsync({ kind: useDialog, planId: plan.id, today, note });
      setUseDialog(null);
      toast.success(
        done.effect.running
          ? `"${plan.name}" is in use now.`
          : done.effect.startsOn
            ? `"${plan.name}" starts ${formatPayday(done.effect.startsOn, locale, today)}.`
            : `"${plan.name}" is set for ${variantName}, which isn't scheduled.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  async function discard() {
    if (!plan) return;
    // Saved first, because only what is saved can be set aside.
    const flushed = await editor.flush();
    if (!flushed.ok && flushed.reason !== "unfinished") {
      toast.error(
        flushed.reason === "conflict"
          ? "This plan was changed on another device. Choose which copy to keep first."
          : "Your latest changes couldn't be saved, so nothing was discarded.",
      );
      return;
    }
    const never = !plan.activeVersion;
    const kept = flushed.ok
      ? "They are set aside, not deleted: you can bring them back from History."
      : `${flushed.unfinished?.[0]?.name ?? "A line"} isn't finished, so anything since the last save is lost. Everything saved before that is set aside, and you can bring it back from History.`;
    const ok = await confirm({
      title: "Discard these changes?",
      description: `${kept}${
        never ? ` "${plan.name}" has never been used, so it will be left empty until you restore them.` : ""
      }`,
      confirmLabel: "Discard changes",
    });
    if (!ok) return;
    try {
      if (editor.hasDraft) {
        const done = await actions.discardChanges.mutateAsync(plan.id);
        toast.success(
          done.stashedVersion
            ? `Set aside as version ${done.stashedVersion}. You can bring it back from History.`
            : "Nothing had changed, so nothing was kept.",
        );
      }
      useAllocationDraft.getState().reset();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  async function archive() {
    if (!plan) return;
    const ok = await confirm({
      title: `Archive "${plan.name}"?`,
      description: archiveText(plan),
      confirmLabel: "Archive",
    });
    if (!ok) return;
    try {
      await actions.archivePlan.mutateAsync(plan.id);
      useAllocationDraft.getState().reset();
      setOpenedOn(null);
      toast.success(plan.isInUse ? `"${plan.name}" archived. ${variantName} has no plan in use.` : `"${plan.name}" archived.`);
      await go({}, { leavesPlan: false });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  /** @param {string} name */
  async function rename(name) {
    if (!plan) return;
    try {
      await actions.updatePlan.mutateAsync({ planId: plan.id, patch: { name } });
      setRenameOpen(false);
      toast.success("Renamed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  /** @param {string} variantId */
  async function changeVariant(variantId) {
    if (!plan) return;
    try {
      await actions.updatePlan.mutateAsync({ planId: plan.id, patch: { incomeVariantId: variantId } });
      setVariantOpen(false);
      toast.success(`"${plan.name}" is now for ${variantNames.get(variantId) ?? "that variant"}.`);
      await go({ plan: plan.id }, { leavesPlan: false });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  /** @param {import("@/components/allocation/dialogs.jsx").CopySource & { name: string, incomeVariantId: string }} value */
  async function createPlan(value) {
    setNewPlanError(null);
    try {
      /** @type {Parameters<typeof actions.createPlan.mutateAsync>[0]} */
      const body = { name: value.name, incomeVariantId: value.incomeVariantId };
      // Without its figures loaded there are no lines on screen to send, so the
      // server copies the plan it has saved.
      if (value.kind === "screen" && preview) body.lines = draftLinesToPayload(editor.lines);
      else if (value.kind === "screen" && plan) body.copyFromPlanId = plan.id;
      else if (value.kind === "plan") body.copyFromPlanId = value.planId;
      const created = await actions.createPlan.mutateAsync(body);
      setNewPlan(null);
      toast.success(`"${created.plan.name}" created. It isn't in use until you use it.`);
      await go({ plan: created.plan.id }, { leavesPlan: true });
    } catch (err) {
      setNewPlanError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  /** @param {Version} version */
  async function loadVersion(version) {
    const flushed = await editor.flush();
    if (!flushed.ok) {
      const ok = await confirm({
        title: `Load v${version.version}?`,
        description: `${leaveText(flushed).replace(/Switch now/, "Load it now")} Everything that was saved is kept in History.`,
        confirmLabel: "Load anyway",
        cancelLabel: "Stay",
      });
      if (!ok) return;
      useAllocationDraft.getState().reset();
    }
    try {
      const done = await actions.loadVersion.mutateAsync(version.id);
      toast.success(`Loaded v${version.version} as your open changes.`);
      // Where the changes that were open went stays on screen; a toast is gone
      // before anyone wonders.
      setLoadNote(
        done.stashedVersion
          ? `Loaded v${version.version} as your open changes. The changes that were open are kept as v${done.stashedVersion}, in History.`
          : null,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  // A note about a load belongs to the plan it happened on.
  useEffect(() => {
    setLoadNote(null);
  }, [planId]);

  const copyTransfers = useCallback(async () => {
    const list = rows.filter((r) => !r.isNoOp);
    const text = list.map((r) => `${r.name}\t${((r.thenPerPayCents ?? 0) / 100).toFixed(2)}`).join("\n");
    try {
      await copyText(text);
      toast.success(`${list.length} transfer${list.length === 1 ? "" : "s"} copied.`);
    } catch {
      toast.error("Couldn't copy — your browser blocked clipboard access.");
    }
  }, [rows]);

  // Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z, including inside a field: the lines are
  // the document here, so an undo aimed at a percentage should walk the plan
  // back, not the input's own edit history.
  const editing = editor.hasDraft || editor.dirty;
  const { undo, redo } = editor.actions;
  useEffect(() => {
    if (!editing) return undefined;
    /** @param {KeyboardEvent} e */
    const onKeyDown = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return;
      // A note typed in a dialog is not the plan.
      if (e.target instanceof Element && e.target.closest('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, undo, redo]);

  const primaryKind = primary?.kind ?? null;
  const canDiscard = editor.hasDraft && editor.conflict === null;
  useEffect(
    () =>
      registerCommands([
        {
          id: "allocation:use",
          group: "Actions",
          label: primaryKind === "apply" ? "Apply changes" : "Use this plan",
          icon: CheckIcon,
          run: () => (primaryKind ? setUseDialog(primaryKind) : toast.info("Nothing to use or apply.")),
        },
        {
          id: "allocation:discard",
          group: "Actions",
          label: "Discard changes",
          icon: Trash2Icon,
          run: () => (canDiscard ? void discard() : toast.info("No changes to discard.")),
        },
        {
          id: "allocation:new-plan",
          group: "Actions",
          label: "New plan",
          icon: PlusIcon,
          run: () => openNewPlan(),
        },
        {
          id: "allocation:copy-transfers",
          group: "Actions",
          label: "Copy transfers",
          icon: ClipboardCopyIcon,
          run: copyTransfers,
        },
      ]),
    // The handlers read what they need when they run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [primaryKind, canDiscard, copyTransfers, plan, variants],
  );

  /**
   * @param {{ variantId?: string, name?: string }} [opts]
   */
  function openNewPlan(opts = {}) {
    setNewPlanError(null);
    const variantId = opts.variantId ?? plan?.incomeVariantId ?? variants[0]?.id ?? "";
    setNewPlan({ variantId, name: opts.name ?? "" });
  }

  const noPlanNotices = useMemo(
    () => variantsWithoutPlan({ plans, entries, today, variantNames }),
    [plans, entries, today, variantNames],
  );

  const defaultAccountId = accounts.find((a) => !a.isIncomeLanding)?.id ?? accounts[0]?.id ?? "";
  const unfinished = useMemo(() => unfinishedLines(editor.lines), [editor.lines]);

  const newPlanDialog = (
    <NewPlanDialog
      open={newPlan !== null}
      onOpenChange={(open) => {
        if (!open) setNewPlan(null);
      }}
      plans={plans}
      screenPlan={plan}
      variants={variants}
      initialVariantId={newPlan?.variantId ?? ""}
      initialName={newPlan?.name ?? ""}
      unfinished={unfinished}
      submitting={actions.createPlan.isPending}
      error={newPlanError}
      onSubmit={(value) => void createPlan({ ...value.source, name: value.name, incomeVariantId: value.incomeVariantId })}
    />
  );

  // A failed plans query is not "no plans": rendering it as the empty state
  // invited creating a duplicate of the plan that was there all along.
  if (plansQuery.isError) {
    return (
      <>
        <PageHeader title="Allocation" description={DESCRIPTION} />
        <QueryError error={plansQuery.error} onRetry={() => plansQuery.refetch()} what="your allocation plans" />
      </>
    );
  }

  if (plansQuery.isSuccess && plans.length === 0) {
    return (
      <>
        <PageHeader title="Allocation" description={DESCRIPTION} />
        <EmptyState
          icon={ArrowLeftRightIcon}
          title="No plan yet"
          description="A plan says how one income variant's pay is divided. Make one, add what you set aside, then use it to get your transfer amounts."
          action={
            <Button onClick={() => openNewPlan()}>
              <PlusIcon />
              New plan
            </Button>
          }
        />
        {newPlanDialog}
      </>
    );
  }

  const incomeName = previewVariantId ? (variantNames.get(previewVariantId) ?? "that income") : variantName;
  const thenLabel = `with "${plan?.name ?? "this plan"}"${previewVariantId ? ` on ${incomeName}` : ""} ${on === today ? "today" : `from ${formatPayday(on, locale, today)}`}`;
  const noPlanFetching = plan === null && (plansQuery.isPending || chosen.missing);

  const showNow =
    now !== null &&
    result !== null &&
    plan !== null &&
    (now.plan.id !== plan.id || now.variant.id !== (preview?.variant.id ?? "") || !sameFigures(now.result, result));
  const comparison =
    showNow && now && result && inputs && plan
      ? {
          rows: comparisonRows({ now, result, inputs, lines: editor.lines, view: shownView }),
          ...comparisonLabels(
            {
              nowOn: now.on,
              previewOn: on,
              today,
              previewName: plan.name,
              nowPlanName: now.plan.name,
              nowVariantName: now.variant.name,
            },
            locale,
          ),
        }
      : null;

  return (
    <>
      <PageHeader
        title="Allocation"
        description={DESCRIPTION}
        actions={
          <Button variant="outline" onClick={() => openNewPlan()}>
            <PlusIcon />
            New plan
          </Button>
        }
      />

      <section className="flex flex-col gap-4 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-card) md:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <PlanPickers
            plans={plans}
            plan={plan}
            variants={variants}
            incomeId={incomeId}
            on={on}
            fromDays={fromDays}
            today={today}
            onPlan={selectPlan}
            onIncome={selectIncome}
            onFrom={selectFrom}
          />
          <ViewSwitch view={shownView} onChange={setView} />
        </div>

        {plan && previewVariantId ? (
          <PreviewBanner
            variantName={incomeName}
            ownName={variantName}
            onSaveAsNew={() =>
              openNewPlan({ variantId: previewVariantId, name: `${plan.name} for ${incomeName}` })
            }
            onReset={resetPreview}
          />
        ) : null}

        {plan ? (
          <>
            <hr className="border-border" />
            <PlanStatus
              plan={plan}
              today={today}
              hasChanges={hasChanges}
              primary={primary}
              busy={actions.applyPlan.isPending}
              canDiscard={canDiscard}
              onPrimary={() => primary && setUseDialog(primary.kind)}
              onRename={() => setRenameOpen(true)}
              onChangeVariant={() => setVariantOpen(true)}
              onNewPlan={() => openNewPlan()}
              onDiscard={() => void discard()}
              onArchive={() => void archive()}
            />
            {editing ? (
              <DraftSaveStatus
                hasDraft={editor.hasDraft}
                dirty={editor.dirty}
                saving={editor.saving}
                opening={editor.opening}
                problemCount={editor.problemCount}
                failure={editor.saveFailure}
                signature={editor.signature}
                waiting={editor.conflict !== null}
                undoDepth={editor.undoDepth}
                redoDepth={editor.redoDepth}
                onUndo={undo}
                onRedo={redo}
                onRetry={editor.retry}
              />
            ) : null}
          </>
        ) : noPlanFetching ? null : (
          <p className="text-sm text-text-muted">No plan to show.</p>
        )}
      </section>

      {editor.conflict ? (
        <div ref={conflictRef}>
          <ConflictNotice busy={editor.choosing} onKeepMine={editor.keepMine} onUseTheirs={() => void editor.useTheirs()} />
        </div>
      ) : null}

      <NoPlanNotices
        items={noPlanNotices}
        today={today}
        canCopy={plans.length > 0}
        onCopy={(variantId) =>
          openNewPlan({ variantId, name: `${plan?.name ?? "Plan"} for ${variantNames.get(variantId) ?? "variant"}` })
        }
      />

      {previewQuery.error instanceof ApiError && previewQuery.error.code === "no_income_landing_account" ? (
        // A setup step, not a fault: the engine needs to know which account pay
        // lands in before it can tell a transfer from money that stays put.
        <EmptyState
          icon={AlertTriangleIcon}
          title="Can't work this out yet"
          description="Mark the account your pay lands in, and every transfer here can be worked out from it."
          action={
            <Button asChild>
              <Link to="/accounts">Go to Accounts</Link>
            </Button>
          }
        />
      ) : previewQuery.isError ? (
        <QueryError error={previewQuery.error} onRetry={() => previewQuery.refetch()} what="this allocation" />
      ) : null}

      {preview ? <PreviewWarnings warnings={preview.warnings} /> : null}

      {plan && preview && inputs && result ? (
        <div
          aria-busy={changingView || undefined}
          className={cn(
            "grid grid-cols-1 items-start gap-6 transition-opacity lg:grid-cols-[minmax(0,1fr)_22rem]",
            changingView && "opacity-60",
          )}
        >
          <div className="flex min-w-0 flex-col gap-4">
            <OverAllocationNotice
              result={result}
              payCadence={inputs.payCadence}
              hasPrimaryPaySchedule={inputs.hasPrimaryPaySchedule}
            />

            <CostsSection
              result={result}
              inputs={inputs}
              accounts={accounts}
              view={shownView}
              payCadence={inputs.payCadence}
              onGoalCommit={(next) => actions.saveSettings.mutate({ costsGoalPct: next })}
            />

            <MiddleSection
              lines={editor.lines}
              result={result}
              accounts={accounts}
              view={shownView}
              payCadence={inputs.payCadence}
              problems={editor.problems}
              dragTargetId={dragTargetId}
              onChange={editor.actions.updateLine}
              onRemove={editor.actions.removeLine}
              onMove={editor.actions.moveLine}
              onAddLine={() => editor.actions.addLine(defaultAccountId)}
              onDragStart={(id) => {
                draggingIdRef.current = id;
              }}
              onDragOver={setDragTargetId}
              onDrop={(id) => {
                if (draggingIdRef.current) editor.actions.moveLineBefore(draggingIdRef.current, id);
                draggingIdRef.current = null;
                setDragTargetId(null);
              }}
              onDragEnd={() => {
                draggingIdRef.current = null;
                setDragTargetId(null);
              }}
            />

            <LeftoverSection
              result={result}
              inputs={inputs}
              accounts={accounts}
              view={shownView}
              payCadence={inputs.payCadence}
              onGoalCommit={(next) => actions.saveSettings.mutate({ leftoverGoalPct: next })}
              onEditSplits={() => setSplitsOpen(true)}
            />

            {comparison ? (
              <NowBeside
                nowLabel={comparison.nowLabel}
                previewLabel={comparison.previewLabel}
                view={shownView}
                rows={comparison.rows}
              />
            ) : null}

            {loadNote ? (
              <Notice>
                <p role="status">{loadNote}</p>
              </Notice>
            ) : null}
            {versionsQuery.isError ? (
              <QueryError
                compact
                error={versionsQuery.error}
                onRetry={() => versionsQuery.refetch()}
                what="this plan's history"
              />
            ) : versionsQuery.data && versionsQuery.data.length > 0 ? (
              <VersionHistory
                versions={versionsQuery.data}
                accounts={accounts}
                loading={actions.loadVersion.isPending}
                onLoad={(version) => void loadVersion(version)}
              />
            ) : null}
          </div>

          {/* Pinned just below the page's own pinned header (PageHeader
              publishes its height), not under it. Mounted only on a wide
              screen: below it the same panel is the drawer, and two copies
              would answer every "Copy" button twice. */}
          {isDesktop ? (
            <aside className="sticky top-[calc(var(--page-header-h,0px)+1rem)] rounded-(--radius-card) bg-surface p-5 shadow-(--shadow-card)">
              <PreviewPanel
                rows={rows}
                inputs={inputs}
                result={result}
                accounts={accounts}
                view={shownView}
                current={current}
                thenLabel={thenLabel}
                totalPerPayCents={totalPerPayCents}
              />
            </aside>
          ) : null}
        </div>
      ) : !previewQuery.isError && planId !== null ? (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <SectionsSkeleton sections={[2, 4, 3]} label="Loading this plan" />
          <PanelSkeleton height={420} label="Loading transfers" />
        </div>
      ) : !plan && (plansQuery.isPending || chosen.missing) ? (
        <SectionsSkeleton sections={[2, 4, 3]} label="Loading your plans" />
      ) : null}

      {!isDesktop && inputs && result ? (
        <>
          {/* Spacer so the drawer never covers the last section on mobile. */}
          <div className="h-16" aria-hidden="true" />
          <MobilePreviewDrawer
            open={previewOpen}
            onToggle={() => setPreviewOpen((v) => !v)}
            summary={
              <span className="flex flex-wrap items-center gap-x-2">
                <span className="font-medium text-text">Transfers</span>
                {current ? (
                  <span className={toChangeClass(toChange)}>
                    · {toChange === 0 ? "none to change" : `${toChange} to change`}
                  </span>
                ) : null}
              </span>
            }
          >
            <PreviewPanel
              rows={rows}
              inputs={inputs}
              result={result}
              accounts={accounts}
              view={shownView}
              current={current}
              thenLabel={thenLabel}
              totalPerPayCents={totalPerPayCents}
            />
          </MobilePreviewDrawer>
        </>
      ) : null}

      {plan && useDialog ? (
        <UsePlanDialog
          open
          onOpenChange={(open) => {
            if (!open) setUseDialog(null);
          }}
          kind={useDialog}
          plan={plan}
          today={today}
          realOn={realOn}
          previewingOther={!screenIsReal}
          state={realPreview ? "ready" : realQuery.isError && !screenIsReal ? "error" : "loading"}
          error={realQuery.error instanceof Error ? realQuery.error.message : null}
          rows={realRows}
          payNoun={
            realPreview?.inputs.hasPrimaryPaySchedule
              ? CADENCE_PERIOD_NOUNS[realPreview.inputs.payCadence][0]
              : "month"
          }
          hasLines={editor.lines.length > 0}
          problem={dialogProblem}
          submitting={actions.applyPlan.isPending}
          onConfirm={(note) => void confirmUse(note)}
        />
      ) : null}

      {plan ? (
        <>
          <RenamePlanDialog
            open={renameOpen}
            onOpenChange={setRenameOpen}
            plan={plan}
            submitting={actions.updatePlan.isPending}
            onSubmit={(name) => void rename(name)}
          />
          <ChangeVariantDialog
            open={variantOpen}
            onOpenChange={setVariantOpen}
            plan={plan}
            plans={plans}
            variants={variants}
            submitting={actions.updatePlan.isPending}
            onSubmit={(variantId) => void changeVariant(variantId)}
          />
        </>
      ) : null}
      {inputs ? (
        <LeftoverSplitsDialog
          open={splitsOpen}
          onOpenChange={setSplitsOpen}
          splits={inputs.leftoverSplits}
          submitting={actions.saveSettings.isPending}
          onSubmit={(splits) => {
            actions.saveSettings.mutate({ leftoverSplits: splits }, { onSuccess: () => setSplitsOpen(false) });
          }}
        />
      ) : null}
      {newPlanDialog}
    </>
  );
}

const DESCRIPTION =
  "Costs come out first, then what you set aside, then what's left. Nothing changes your standing transfers until you use a plan or apply its changes.";

/** @param {number} toChange */
function toChangeClass(toChange) {
  return toChange === 0 ? "text-text-muted" : "text-warning-strong";
}

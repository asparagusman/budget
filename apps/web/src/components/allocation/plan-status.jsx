import {
  ArchiveIcon,
  CheckIcon,
  CopyPlusIcon,
  MoreVerticalIcon,
  PencilIcon,
  RedoIcon,
  Trash2Icon,
  UndoIcon,
  UsersIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge.jsx";
import { Button } from "@/components/ui/button.jsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.jsx";
import { InlineError, Notice } from "@/components/notice.jsx";
import { planStatusText } from "@/lib/plans.js";
import { useSettings } from "@/lib/settings.jsx";
import { cn } from "@/lib/utils.js";

/** @import { Plan } from "@/lib/plans.js" */
/** @import { SaveFailure } from "./use-draft-editor.js" */

/**
 * Which plan this is, whether it is the one in use, and what the one button
 * would do — said in words, because the household opens this about once a month
 * and has to be able to tell at a glance. The button is there without pressing
 * Edit: editing is always on, and using a plan is a separate thing.
 *
 * @param {{
 *   plan: Plan, today: string,
 *   hasChanges: boolean,
 *   primary: { label: string } | null,
 *   busy: boolean,
 *   canDiscard: boolean,
 *   onPrimary: () => void,
 *   onRename: () => void, onChangeVariant: () => void, onNewPlan: () => void,
 *   onDiscard: () => void, onArchive: () => void,
 * }} props
 */
export function PlanStatus({
  plan,
  today,
  hasChanges,
  primary,
  busy,
  canDiscard,
  onPrimary,
  onRename,
  onChangeVariant,
  onNewPlan,
  onDiscard,
  onArchive,
}) {
  const { locale } = useSettings();
  const inUseNow = plan.isInUse && plan.variantRunning;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h2 className="truncate text-lg font-semibold text-text">{plan.name}</h2>
        <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-sm", plan.isInUse ? "text-text" : "text-text-muted")}>
          <span className="flex items-center gap-1.5" data-testid="plan-status">
            {inUseNow ? <CheckIcon className="size-4 shrink-0 text-positive" aria-hidden="true" /> : null}
            {planStatusText(plan, { locale, today })}
          </span>
          {plan.isInUse && hasChanges ? <Badge variant="attention">Changes not applied yet</Badge> : null}
        </p>
      </div>

      <div className="flex items-center gap-2">
        {primary ? (
          <Button disabled={busy} onClick={onPrimary}>
            {primary.label}
          </Button>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label="More for this plan">
              <MoreVerticalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-44">
            <DropdownMenuItem onSelect={onRename}>
              <PencilIcon />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onChangeVariant}>
              <UsersIcon />
              Change variant
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onNewPlan}>
              <CopyPlusIcon />
              New plan
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!canDiscard} onSelect={onDiscard}>
              <Trash2Icon />
              Discard changes
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onArchive}>
              <ArchiveIcon />
              Archive
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/**
 * Where the edits stand against the server, in one line that stays in the same
 * place. Every state it can be in has its own words, and the ones that need the
 * household (an unfinished line, a failed save) are amber.
 *
 * @param {{
 *   hasDraft: boolean, dirty: boolean, saving: boolean, opening: boolean, problemCount: number,
 *   failure: SaveFailure | null, signature: string, waiting: boolean,
 *   undoDepth: number, redoDepth: number,
 *   onUndo: () => void, onRedo: () => void, onRetry: () => void,
 * }} props `waiting` is a conflict waiting for a choice.
 */
export function DraftSaveStatus({
  hasDraft,
  dirty,
  saving,
  opening,
  problemCount,
  failure,
  signature,
  waiting,
  undoDepth,
  redoDepth,
  onUndo,
  onRedo,
  onRetry,
}) {
  /** @type {import("react").ReactNode} */
  let content = null;
  if (waiting) {
    content = <p className="text-xs text-text-muted">Your changes aren't saved yet: choose below.</p>;
  } else if (opening) {
    content = <p className="text-xs text-text-muted">Starting your changes…</p>;
  } else if (saving) {
    content = <p className="text-xs text-text-muted">Saving…</p>;
  } else if (dirty && problemCount > 0) {
    content = (
      <InlineError size="xs">
        Not saved yet. {problemCount === 1 ? "One line below needs" : `${problemCount} lines below need`} finishing
        first. Nothing is lost while you do.
      </InlineError>
    );
  } else if (dirty && failure) {
    // A refusal waits for an edit; anything else is retried on its own.
    const waitingForEdit = !failure.retryable && failure.signature === signature;
    content = (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <InlineError size="xs">
          Couldn&apos;t save your changes: {failure.message}{" "}
          {waitingForEdit ? "It will try again after your next change." : "Trying again automatically."}
        </InlineError>
        <Button size="sm" variant="outline" className="h-7" onClick={onRetry}>
          Retry now
        </Button>
      </div>
    );
  } else if (dirty) {
    content = <p className="text-xs text-text-muted">Not saved yet. Saving shortly.</p>;
  } else if (hasDraft) {
    content = (
      <p className="flex items-center gap-1 text-xs text-text-muted">
        <CheckIcon className="size-3.5" aria-hidden="true" />
        All changes saved.
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div role="status" aria-live="polite" className="min-h-5">
        {content}
      </div>
      <div className="flex items-center gap-1 rounded-(--radius-control) bg-surface-muted px-1">
        <Button size="icon-sm" variant="ghost" aria-label={`Undo (${undoDepth})`} disabled={undoDepth === 0} onClick={onUndo}>
          <UndoIcon />
        </Button>
        <span className="min-w-8 text-center text-xs text-text-muted" aria-hidden="true">
          {undoDepth}/{redoDepth}
        </span>
        <Button size="icon-sm" variant="ghost" aria-label={`Redo (${redoDepth})`} disabled={redoDepth === 0} onClick={onRedo}>
          <RedoIcon />
        </Button>
      </div>
    </div>
  );
}

/**
 * Another device saved this plan while it was open here. Nothing is thrown
 * away until one of the two is pressed, and autosave waits.
 *
 * @param {{ busy: boolean, onKeepMine: () => void, onUseTheirs: () => void }} props
 */
export function ConflictNotice({ busy, onKeepMine, onUseTheirs }) {
  return (
    <Notice>
      <div className="flex flex-col gap-2">
        <p className="font-medium">This plan was changed on another device.</p>
        <p className="text-text-muted">
          Your changes are still here and aren&apos;t saved yet. <strong>Keep mine</strong> saves what you see now
          over their copy. <strong>Use theirs</strong> shows their copy and keeps yours in History.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={onKeepMine}>
            Keep mine
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={onUseTheirs}>
            Use theirs
          </Button>
        </div>
      </div>
    </Notice>
  );
}

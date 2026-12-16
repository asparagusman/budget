import { useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button.jsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.jsx";
import { Input } from "@/components/ui/input.jsx";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group.jsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.jsx";
import { Textarea } from "@/components/ui/textarea.jsx";
import { Delta } from "@/components/delta.jsx";
import { FieldRow } from "@/components/field-row.jsx";
import { Money } from "@/components/money.jsx";
import { InlineError, Notice } from "@/components/notice.jsx";
import { planEffectText, formatPayday } from "@/lib/plans.js";
import { useNumericText } from "@/lib/use-numeric-text.js";
import { useSettings } from "@/lib/settings.jsx";
import { changeVariantText } from "./plan-selection.js";

/** @import { Plan } from "@/lib/plans.js" */
/** @import { TransferRow } from "./figures.js" */

/**
 * Said before the button is pressed: which transfers this changes, and when.
 * The figures are for the plan's own income on the day it takes effect (today
 * if its variant is running, else the day it starts) — which isn't always what
 * is on screen, so the page fetches that case when this opens.
 *
 * @param {{
 *   open: boolean, onOpenChange: (open: boolean) => void,
 *   kind: "use" | "apply", plan: Plan, today: string,
 *   realOn: string, previewingOther: boolean,
 *   state: "loading" | "ready" | "error", error: string | null,
 *   rows: TransferRow[], payNoun: string, hasLines: boolean,
 *   problem: string | null, submitting: boolean,
 *   onConfirm: (note: string | null) => void,
 * }} props
 */
export function UsePlanDialog({
  open,
  onOpenChange,
  kind,
  plan,
  today,
  realOn,
  previewingOther,
  state,
  error,
  rows,
  payNoun,
  hasLines,
  problem,
  submitting,
  onConfirm,
}) {
  const { locale } = useSettings();
  const variant = plan.incomeVariantName ?? "its income";
  // With no difference to show for any row there is nothing at the bank in the
  // same pay frequency to compare with. "No change" would be a guess; the full
  // amounts are not.
  const moving = rows.filter((r) => !r.isNoOp);
  const comparable = moving.length === 0 || moving.some((r) => r.deltaPerPayCents !== null);
  const changed = comparable
    ? moving.filter((r) => r.deltaPerPayCents !== null && r.deltaPerPayCents !== 0)
    : moving.filter((r) => r.thenPerPayCents !== null);
  const when = plan.variantRunning
    ? "now"
    : plan.variantStartsOn
      ? `from ${formatPayday(realOn, locale, today)}`
      : `once ${variant} is scheduled`;
  const title = kind === "use" ? `Use "${plan.name}" for ${variant}` : `Apply changes to "${plan.name}"`;
  const confirmLabel = !hasLines ? (kind === "use" ? "Use it empty" : "Apply it empty") : kind === "use" ? `Use for ${variant}` : "Apply changes";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? (
          <UsePlanForm
            title={title}
            confirmLabel={confirmLabel}
            description={state === "ready" ? planEffectText(plan, comparable ? changed.length : null, { locale, today }) : null}
            onOpenChange={onOpenChange}
            submitting={submitting}
            disabled={state !== "ready" || problem !== null}
            onConfirm={onConfirm}
          >
            {previewingOther ? (
              <p className="text-xs text-text-muted">
                Worked out for {variant} on {formatPayday(realOn, locale, today)}, which is what this plan is for, not
                for the preview on screen.
              </p>
            ) : null}

            {kind === "use" && plan.inUsePlan && plan.inUsePlan.id !== plan.id ? (
              <p className="text-sm text-text-muted">
                It takes over from &ldquo;{plan.inUsePlan.name}&rdquo;, which stays in your list.
              </p>
            ) : null}

            {state === "loading" ? <p className="text-sm text-text-muted">Working out the transfers…</p> : null}
            {state === "error" ? <InlineError>{error ?? "Couldn't work out the transfers."}</InlineError> : null}

            {state === "ready" ? (
              changed.length === 0 ? (
                <p className="text-sm text-text-muted">No transfer amounts change.</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <p className="text-xs text-text-muted">
                    Per {payNoun}, {when}
                    {comparable ? ":" : ". These are the full amounts: there is nothing at the bank in the same pay frequency to compare them with."}
                  </p>
                  <ul className="flex flex-col gap-2 text-sm">
                    {changed.map((row) => (
                      <li key={row.accountId} className="flex items-center justify-between gap-3">
                        <span className="truncate text-text">{row.name}</span>
                        <span className="shrink-0 text-text-muted">
                          {comparable ? (
                            <>{row.nowPerPayCents !== null ? <Money value={row.nowPerPayCents} /> : "—"} → </>
                          ) : null}
                          <span className="font-semibold text-text">
                            {row.thenPerPayCents !== null ? <Money value={row.thenPerPayCents} /> : "—"}
                          </span>
                          {comparable ? (
                            <span className="ml-1.5">
                              <Delta value={row.deltaPerPayCents ?? 0} kind="cents" />
                            </span>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )
            ) : null}

            {state === "ready" && !hasLines ? (
              <Notice className="p-3">
                This plan has no lines, so everything left after costs would be leftover. Go ahead only if that is what
                you mean.
              </Notice>
            ) : null}

            {problem ? <InlineError>{problem}</InlineError> : null}
          </UsePlanForm>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The dialog's body, mounted only while it is open so the note starts empty
 * each time.
 *
 * @param {{
 *   title: string, description: string | null, confirmLabel: string,
 *   children: import("react").ReactNode, onOpenChange: (open: boolean) => void,
 *   submitting: boolean, disabled: boolean, onConfirm: (note: string | null) => void,
 * }} props
 */
function UsePlanForm({ title, description, confirmLabel, children, onOpenChange, submitting, disabled, onConfirm }) {
  const [note, setNote] = useState("");
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 leading-snug">{title}</DialogTitle>
        <DialogDescription>{description ?? "Working out what changes…"}</DialogDescription>
      </DialogHeader>
      {children}
      <FieldRow label="Note" htmlFor="allocation-use-note" hint="Optional: why this changed.">
        <Textarea id="allocation-use-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </FieldRow>
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button disabled={submitting || disabled} onClick={() => onConfirm(note.trim() === "" ? null : note.trim())}>
          {submitting ? "Working…" : confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * @typedef {{ kind: "screen" } | { kind: "plan", planId: string } | { kind: "empty" }} CopySource
 */

/**
 * New plan: a name, the variant it's for, and what to start from. It defaults
 * to the plan on screen as it stands, unapplied changes and all; "Start empty"
 * is the last choice. The new plan is never in use until it is used.
 *
 * @param {{
 *   open: boolean, onOpenChange: (open: boolean) => void,
 *   plans: Plan[], screenPlan: Plan | null,
 *   variants: { id: string, name: string }[],
 *   initialVariantId: string, initialName: string,
 *   unfinished: { name: string, message: string }[],
 *   submitting: boolean, error: string | null,
 *   onSubmit: (value: { name: string, incomeVariantId: string, source: CopySource }) => void,
 * }} props
 */
export function NewPlanDialog({
  open,
  onOpenChange,
  plans,
  screenPlan,
  variants,
  initialVariantId,
  initialName,
  unfinished,
  submitting,
  error,
  onSubmit,
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? (
          <NewPlanForm
            onOpenChange={onOpenChange}
            plans={plans}
            screenPlan={screenPlan}
            variants={variants}
            initialVariantId={initialVariantId}
            initialName={initialName}
            unfinished={unfinished}
            submitting={submitting}
            error={error}
            onSubmit={onSubmit}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** @param {Omit<Parameters<typeof NewPlanDialog>[0], "open">} props */
function NewPlanForm({
  onOpenChange,
  plans,
  screenPlan,
  variants,
  initialVariantId,
  initialName,
  unfinished,
  submitting,
  error,
  onSubmit,
}) {
  const [name, setName] = useState(initialName);
  const [variantId, setVariantId] = useState(initialVariantId);
  const [source, setSource] = useState(screenPlan ? "screen" : plans[0] ? `plan:${plans[0].id}` : "empty");

  /** @returns {CopySource} */
  const parsed = () =>
    source === "screen"
      ? { kind: "screen" }
      : source === "empty"
        ? { kind: "empty" }
        : { kind: "plan", planId: source.slice("plan:".length) };

  const blockedByLine = source === "screen" && unfinished.length > 0;
  const noVariants = variants.length === 0;

  return (
    <>
      <DialogHeader>
        <DialogTitle>New plan</DialogTitle>
        <DialogDescription>
          A plan says how one income variant&apos;s pay is divided. A new plan is not in use until you use it.
        </DialogDescription>
      </DialogHeader>
      <FieldRow label="Name" htmlFor="allocation-plan-name" required>
        <Input id="allocation-plan-name" value={name} placeholder="e.g. Usual" onChange={(e) => setName(e.target.value)} />
      </FieldRow>
      {noVariants ? (
        <Notice className="p-3">Add an income variant on Income first: a plan divides one variant&apos;s pay.</Notice>
      ) : (
        <FieldRow label="For income variant" htmlFor="allocation-plan-variant" required>
          <Select value={variantId} onValueChange={setVariantId}>
            <SelectTrigger id="allocation-plan-variant" className="w-full">
              <SelectValue placeholder="Choose a variant" />
            </SelectTrigger>
            <SelectContent>
              {variants.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldRow>
      )}
      <FieldRow label="Start from" htmlFor="allocation-plan-source">
        <Select value={source} onValueChange={setSource}>
          <SelectTrigger id="allocation-plan-source" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {screenPlan ? <SelectItem value="screen">{screenPlan.name}, as it is on screen</SelectItem> : null}
            {plans
              .filter((p) => p.id !== screenPlan?.id)
              .map((p) => (
                <SelectItem key={p.id} value={`plan:${p.id}`}>
                  {p.name}
                  {p.incomeVariantName ? ` (${p.incomeVariantName})` : ""}
                </SelectItem>
              ))}
            <SelectItem value="empty">Start empty</SelectItem>
          </SelectContent>
        </Select>
      </FieldRow>
      {blockedByLine ? (
        <InlineError>
          {unfinished[0]?.name} isn&apos;t finished ({unfinished[0]?.message.replace(/\.$/, "")}).
          {unfinished.length > 1 ? ` ${unfinished.length - 1} more.` : ""} Finish or remove{" "}
          {unfinished.length === 1 ? "it" : "them"}, or start from another plan.
        </InlineError>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button
          disabled={submitting || name.trim() === "" || variantId === "" || blockedByLine}
          onClick={() => onSubmit({ name: name.trim(), incomeVariantId: variantId, source: parsed() })}
        >
          {submitting ? "Creating…" : "Create plan"}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * @param {{
 *   open: boolean, onOpenChange: (open: boolean) => void, plan: Plan,
 *   submitting: boolean, onSubmit: (name: string) => void,
 * }} props
 */
export function RenamePlanDialog({ open, onOpenChange, plan, submitting, onSubmit }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? <RenameForm onOpenChange={onOpenChange} plan={plan} submitting={submitting} onSubmit={onSubmit} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/** @param {Omit<Parameters<typeof RenamePlanDialog>[0], "open">} props */
function RenameForm({ onOpenChange, plan, submitting, onSubmit }) {
  const [name, setName] = useState(plan.name);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Rename plan</DialogTitle>
        <DialogDescription>Only the name changes.</DialogDescription>
      </DialogHeader>
      <FieldRow label="Name" htmlFor="allocation-rename" required>
        <Input id="allocation-rename" value={name} onChange={(e) => setName(e.target.value)} />
      </FieldRow>
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button disabled={submitting || name.trim() === "" || name.trim() === plan.name} onClick={() => onSubmit(name.trim())}>
          Rename
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Change which income variant a plan is for, saying first what that does to
 * what is in use.
 *
 * @param {{
 *   open: boolean, onOpenChange: (open: boolean) => void, plan: Plan, plans: Plan[],
 *   variants: { id: string, name: string }[], submitting: boolean,
 *   onSubmit: (variantId: string) => void,
 * }} props
 */
export function ChangeVariantDialog({ open, onOpenChange, plan, plans, variants, submitting, onSubmit }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? (
          <ChangeVariantForm
            onOpenChange={onOpenChange}
            plan={plan}
            plans={plans}
            variants={variants}
            submitting={submitting}
            onSubmit={onSubmit}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** @param {Omit<Parameters<typeof ChangeVariantDialog>[0], "open">} props */
function ChangeVariantForm({ onOpenChange, plan, plans, variants, submitting, onSubmit }) {
  const [variantId, setVariantId] = useState("");
  const chosen = variants.find((v) => v.id === variantId);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Change variant</DialogTitle>
        <DialogDescription>
          &ldquo;{plan.name}&rdquo; is for {plan.incomeVariantName ?? "its income variant"}. To use it for another, copy it
          with New plan instead.
        </DialogDescription>
      </DialogHeader>
      <FieldRow label="Move it to" htmlFor="allocation-change-variant">
        <Select value={variantId} onValueChange={setVariantId}>
          <SelectTrigger id="allocation-change-variant" className="w-full">
            <SelectValue placeholder="Choose a variant" />
          </SelectTrigger>
          <SelectContent>
            {variants
              .filter((v) => v.id !== plan.incomeVariantId)
              .map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
      </FieldRow>
      {chosen ? (
        <p className="text-sm text-text" data-testid="change-variant-outcome">
          {changeVariantText({ plan, newVariantId: chosen.id, newVariantName: chosen.name, plans })}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button disabled={submitting || !chosen} onClick={() => onSubmit(variantId)}>
          Change variant
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * @param {{ split: { label: string, share: string }, onChange: (patch: Partial<{ label: string, share: string }>) => void, onRemove: () => void, index: number }} props
 */
function SplitRow({ split, onChange, onRemove, index }) {
  const numeric = useNumericText({ value: split.share, onChange: (share) => onChange({ share }), step: 5, min: 0, max: 100 });
  return (
    <li className="flex items-center gap-2">
      <Input
        aria-label={`Split ${index + 1} name`}
        className="h-8 min-w-0 flex-1"
        value={split.label}
        placeholder="e.g. Holidays"
        onChange={(e) => onChange({ label: e.target.value })}
      />
      <InputGroup className="h-8 w-24 shrink-0">
        <InputGroupInput aria-label={`Split ${index + 1} share`} className="text-right tabular-nums" {...numeric} />
        <InputGroupAddon align="inline-end">
          <InputGroupText className="text-xs">%</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
      <Button size="icon-sm" variant="ghost" aria-label={`Remove split ${index + 1}`} onClick={onRemove}>
        <XIcon />
      </Button>
    </li>
  );
}

const MAX_SPLITS = 12;

/**
 * The notional splits of the leftover: a name and a share each. Display only,
 * saved to the household's settings.
 *
 * @param {{
 *   open: boolean, onOpenChange: (open: boolean) => void,
 *   splits: { label: string, share: number }[], submitting: boolean,
 *   onSubmit: (splits: { label: string, share: number }[]) => void,
 * }} props
 */
export function LeftoverSplitsDialog({ open, onOpenChange, splits, submitting, onSubmit }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? <SplitsForm onOpenChange={onOpenChange} splits={splits} submitting={submitting} onSubmit={onSubmit} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/** @param {Omit<Parameters<typeof LeftoverSplitsDialog>[0], "open">} props */
function SplitsForm({ onOpenChange, splits, submitting, onSubmit }) {
  // Keyed rows, so removing one in the middle doesn't hand its text to the next.
  const [rows, setRows] = useState(() =>
    splits.map((s, i) => ({ key: `split-${i}`, label: s.label, share: String(s.share) })),
  );
  const [nextKey, setNextKey] = useState(splits.length);

  const parsed = rows.map((r) => ({ label: r.label.trim(), share: Number(r.share) }));
  const invalid = parsed.some((s) => s.label === "" || s.label.length > 80 || !(s.share > 0) || s.share > 100);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Leftover splits</DialogTitle>
        <DialogDescription>
          Roughly what the leftover is for. Nothing is sent anywhere because of it. Shares don&apos;t have to add to 100.
        </DialogDescription>
      </DialogHeader>
      <ul className="flex flex-col gap-2">
        {rows.map((row, i) => (
          <SplitRow
            key={row.key}
            index={i}
            split={row}
            onChange={(patch) => setRows((all) => all.map((r) => (r.key === row.key ? { ...r, ...patch } : r)))}
            onRemove={() => setRows((all) => all.filter((r) => r.key !== row.key))}
          />
        ))}
      </ul>
      {rows.length < MAX_SPLITS ? (
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setRows((all) => [...all, { key: `split-${nextKey}`, label: "", share: "" }]);
              setNextKey((n) => n + 1);
            }}
          >
            <PlusIcon />
            Add a split
          </Button>
        </div>
      ) : null}
      {invalid ? (
        <InlineError size="xs">Each split needs a name and a share above 0 and up to 100.</InlineError>
      ) : null}
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button disabled={submitting || invalid} onClick={() => onSubmit(parsed)}>
          Save splits
        </Button>
      </DialogFooter>
    </>
  );
}

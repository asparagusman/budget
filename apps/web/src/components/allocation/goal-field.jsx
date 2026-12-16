import { useEffect, useState } from "react";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group.jsx";
import { useNumericText } from "@/lib/use-numeric-text.js";
import { cn } from "@/lib/utils.js";

/**
 * A household goal (costs, leftover) edited in place. It is typed freely and
 * saved when the field is left or Enter is pressed, not on every keystroke:
 * each save is a settings write that moves every figure on screen, and "5"
 * on the way to "50" is not a goal anyone set. A cleared field clears the goal.
 * Something that isn't 0–100 puts the old value back.
 *
 * @param {{
 *   label: string, value: number | null,
 *   onCommit: (next: number | null) => void, className?: string,
 * }} props
 */
export function GoalField({ label, value, onCommit, className }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  // What the server says wins when it changes (a save landed, another device
  // edited it); typing in between is this field's own.
  useEffect(() => {
    setText(value === null ? "" : String(value));
  }, [value]);

  const numeric = useNumericText({ value: text, onChange: setText, step: 1, min: 0, max: 100 });

  function commit() {
    const trimmed = text.trim();
    const next = trimmed === "" ? null : Number(trimmed);
    if (next !== null && (Number.isNaN(next) || next < 0 || next > 100)) {
      setText(value === null ? "" : String(value));
      return;
    }
    if (next !== value) onCommit(next);
  }

  return (
    <label className={cn("flex items-center gap-2 text-xs text-text-muted", className)}>
      {label}
      <InputGroup className="h-8 w-20">
        <InputGroupInput
          aria-label={label}
          className="text-right tabular-nums"
          {...numeric}
          onBlur={() => {
            numeric.onBlur();
            commit();
          }}
          onKeyDown={(e) => {
            numeric.onKeyDown?.(e);
            if (e.key === "Enter") commit();
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText className="text-xs">%</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
    </label>
  );
}

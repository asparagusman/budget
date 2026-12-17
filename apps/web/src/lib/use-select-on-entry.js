import { useMemo, useRef } from "react";

/**
 * Arriving in a field selects what it holds, so the next keystroke replaces
 * it, the way a spreadsheet cell does. Handlers to spread onto an `<input>`.
 *
 * - **The first click selects everything; the next one places the caret.**
 *   Selecting on focus alone does not survive a click: the browser puts its
 *   caret down after the focus event, so a click has to be finished first.
 * - **A drag highlights, always.** Dragging across the digits on the way in
 *   keeps the part that was dragged over. Once everything is selected the
 *   browser would read the next drag as picking the text up to move it, so a
 *   press on a focused field lets go of the selection first.
 * - **Coming back to the window is not arriving.** Half a figure typed, a look
 *   at the bank's tab, and the rest typed must not lose the first half.
 *
 * They are the capture-phase handlers so that a field's own `onFocus` or
 * `onBlur` is added to these rather than replacing them.
 */
export function useSelectOnEntry() {
  // A press that began outside the field and is about to focus it.
  const entering = useRef(false);
  // The field was left by leaving the window, so it will be focused again
  // without anyone having gone to it.
  const windowLeft = useRef(false);

  return useMemo(
    () => ({
      /** @param {import("react").MouseEvent<HTMLInputElement>} e */
      onMouseDownCapture(e) {
        if (e.button !== 0) return;
        const field = e.currentTarget;
        entering.current = document.activeElement !== field;
        // Shift-click extends the selection there is, so it has to stay.
        if (!entering.current && !e.shiftKey) {
          field.setSelectionRange(field.value.length, field.value.length);
        }
      },
      /** @param {import("react").FocusEvent<HTMLInputElement>} e */
      onFocusCapture(e) {
        if (!entering.current && !windowLeft.current) e.currentTarget.select();
        windowLeft.current = false;
      },
      /** @param {import("react").MouseEvent<HTMLInputElement>} e */
      onClickCapture(e) {
        const field = e.currentTarget;
        if (entering.current && field.selectionStart === field.selectionEnd) field.select();
        entering.current = false;
      },
      /** @param {import("react").FocusEvent<HTMLInputElement>} e */
      onBlurCapture(e) {
        entering.current = false;
        windowLeft.current = document.activeElement === e.currentTarget;
      },
    }),
    [],
  );
}

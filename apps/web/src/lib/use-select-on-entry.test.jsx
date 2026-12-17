import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { PercentInput } from "@/components/money-input.jsx";

// Through a real field rather than a bare input: what matters is that every
// number field in the app behaves this way, and they all share the one hook.

/** @param {{ onFocus?: () => void, onBlur?: () => void }} props */
function Share(props) {
  const [value, setValue] = useState(/** @type {number | null} */ (6.5));
  return (
    <>
      <button type="button">Before</button>
      <PercentInput aria-label="Share" value={value} onChange={setValue} {...props} />
    </>
  );
}

const field = () => /** @type {HTMLInputElement} */ (screen.getByRole("textbox", { name: "Share" }));
const highlighted = () => field().value.slice(field().selectionStart ?? 0, field().selectionEnd ?? 0);

describe("useSelectOnEntry", () => {
  it("replaces the figure when it is clicked and typed over", async () => {
    render(<Share />);

    await userEvent.click(field());
    expect(highlighted()).toBe("6.5");

    await userEvent.keyboard("8");
    expect(field()).toHaveValue("8");
  });

  it("places the caret on a second click", async () => {
    const user = userEvent.setup();
    render(<Share />);

    await user.click(field());
    await user.pointer({ target: field(), offset: 1, keys: "[MouseLeft]" });

    expect(highlighted()).toBe("");
    expect(field().selectionStart).toBe(1);
  });

  it("keeps the part that was dragged over on the way in", async () => {
    const user = userEvent.setup();
    render(<Share />);

    await user.pointer([
      { target: field(), offset: 0, keys: "[MouseLeft>]" },
      { target: field(), offset: 2 },
      { keys: "[/MouseLeft]" },
    ]);

    expect(highlighted()).toBe("6.");
  });

  it("selects the figure when the unit beside it is clicked", async () => {
    render(<Share />);
    await userEvent.click(screen.getByText("%"));
    expect(field()).toHaveFocus();
    expect(highlighted()).toBe("6.5");
  });

  it("selects the figure when it is tabbed to", async () => {
    const user = userEvent.setup();
    render(<Share />);
    await user.click(screen.getByRole("button", { name: "Before" }));
    await user.tab();
    expect(highlighted()).toBe("6.5");
  });

  it("leaves a half-typed figure alone when the window is left and come back to", async () => {
    render(<Share />);
    await userEvent.click(field());
    await userEvent.keyboard("12");

    // The field stays `document.activeElement` while the window is elsewhere,
    // which is all that tells this blur from an ordinary one.
    fireEvent.blur(field());
    fireEvent.focus(field());
    expect(highlighted()).toBe("");

    await userEvent.keyboard("5");
    expect(field()).toHaveValue("125");
  });

  it("is added to a field's own focus and blur handlers", async () => {
    const onFocus = vi.fn();
    const onBlur = vi.fn();
    const user = userEvent.setup();
    render(<Share onFocus={onFocus} onBlur={onBlur} />);

    await user.click(field());
    expect(highlighted()).toBe("6.5");
    await user.tab();

    expect(onFocus).toHaveBeenCalledOnce();
    expect(onBlur).toHaveBeenCalledOnce();
  });
});

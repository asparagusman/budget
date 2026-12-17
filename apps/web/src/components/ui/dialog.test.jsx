import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog.jsx";

// A regression test in the same vein as tabs.test.jsx: the generated dialog is
// centred with no height cap, so a form taller than the screen lost its title
// off the top and its Save button off the bottom, with no way to scroll to
// either. jsdom has no layout, so this checks the cap and the scroller are
// there, not that they fit.
//
// Re-running `pnpm dlx shadcn@latest add dialog` reintroduces it.

/** @param {{ scrollable?: boolean }} props */
function renderDialog(props = {}) {
  render(
    <Dialog open>
      <DialogContent {...props}>
        <DialogTitle>Add schedule entry</DialogTitle>
        <DialogDescription>Which income runs from a day.</DialogDescription>
        <button type="button">Save</button>
      </DialogContent>
    </Dialog>,
  );
  const dialog = screen.getByRole("dialog");
  return { dialog, viewport: dialog.querySelector('[data-slot="scroll-area-viewport"]') };
}

describe("DialogContent", () => {
  it("is capped to the visible screen and scrolls its body inside that", () => {
    const { dialog, viewport } = renderDialog();
    expect(dialog.className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(viewport).toContainElement(screen.getByRole("button", { name: "Save" }));
  });

  it("keeps the close button out of the scrolling part", () => {
    const { dialog, viewport } = renderDialog();
    const close = screen.getByRole("button", { name: "Close" });
    expect(dialog).toContainElement(close);
    expect(viewport).not.toContainElement(close);
  });

  it("leaves the scrolling to the content when asked", () => {
    expect(renderDialog({ scrollable: false }).viewport).toBeNull();
  });
});

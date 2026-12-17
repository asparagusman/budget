import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MiddleSection } from "./middle-section.jsx";

vi.mock("@/lib/settings.jsx", () => ({ useSettings: () => ({ locale: "en-AU", currency: "AUD" }) }));

// Dragging a line. The figures don't matter here, so the engine's result is
// empty and every amount shows a dash.

const accounts = [{ id: "account-1", name: "Raiz" }];
/** @type {any} */
const emptyResult = { lines: [], stages: [], transfers: [] };

/** @param {string} id @param {string} label */
const line = (id, label) => ({
  id,
  label,
  basis: /** @type {const} */ ("pct_of_gross"),
  valueText: "6.5",
  goalPctText: "10",
  accountId: "account-1",
});

const onDragStart = vi.fn();
const onDragOver = vi.fn();
const onDrop = vi.fn();

function renderLines() {
  return render(
    <MiddleSection
      lines={[line("a", "Invest"), line("b", "Save")]}
      result={emptyResult}
      accounts={/** @type {any} */ (accounts)}
      view="fortnightly"
      payCadence="fortnightly"
      problems={null}
      dragTargetId={null}
      onChange={() => {}}
      onRemove={() => {}}
      onMove={() => {}}
      onAddLine={() => {}}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={() => {}}
    />,
  );
}

// jsdom has no DataTransfer; this is the part of it the rows use.
function dataTransfer() {
  /** @type {Map<string, string>} */
  const data = new Map();
  return {
    get types() {
      return [...data.keys()];
    },
    /** @param {string} type @param {string} value */
    setData: (type, value) => data.set(type, value),
    setDragImage: vi.fn(),
  };
}

beforeEach(() => {
  onDragStart.mockReset();
  onDragOver.mockReset();
  onDrop.mockReset();
});

describe("MiddleSection dragging", () => {
  it("keeps every field out of anything draggable", () => {
    renderLines();
    const fields = screen.getAllByRole("textbox");
    expect(fields).toHaveLength(6);
    for (const field of fields) expect(field.closest("[draggable='true']")).toBeNull();
  });

  it("moves a line dragged by its grip onto another", () => {
    const { container } = renderLines();
    const grips = container.querySelectorAll("[draggable='true']");
    expect(grips).toHaveLength(2);

    const carried = { dataTransfer: dataTransfer() };
    fireEvent.dragStart(/** @type {Element} */ (grips[0]), carried);
    expect(onDragStart).toHaveBeenCalledWith("a");

    const over = screen.getByRole("textbox", { name: "Save value" });
    fireEvent.dragOver(over, carried);
    expect(onDragOver).toHaveBeenCalledWith("b");
    fireEvent.drop(over, carried);
    expect(onDrop).toHaveBeenCalledWith("b");
  });

  it("ignores text dragged out of a field", () => {
    renderLines();
    const text = dataTransfer();
    text.setData("text/plain", "Invest");
    const target = screen.getByRole("textbox", { name: "Save value" });

    const over = createEvent.dragOver(target, { dataTransfer: text });
    fireEvent(target, over);
    fireEvent.drop(target, { dataTransfer: text });

    expect(over.defaultPrevented).toBe(false);
    expect(onDragOver).not.toHaveBeenCalled();
    expect(onDrop).not.toHaveBeenCalled();
  });
});

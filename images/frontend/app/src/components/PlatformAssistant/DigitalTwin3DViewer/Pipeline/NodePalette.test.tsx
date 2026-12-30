import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import NodePalette from "./NodePalette";

it("every node of the palette says what it does when the mouse is over it", () => {
    const { container } = render(<NodePalette />);
    const items = [...container.querySelectorAll('[draggable="true"]')];
    expect(items.length).toBeGreaterThan(35);
    const box = () => container.querySelector('[data-testid="node-tooltip"]')?.textContent ?? "";
    const without = items.filter((item) => {
        fireEvent.mouseEnter(item);
        return box().length < 20;
    });
    expect(without.map((item) => item.textContent)).toEqual([]);
    fireEvent.mouseEnter(screen.getByText("Raster").closest('[draggable="true"]')!);
    expect(box()).toMatch(/terrain/);
});

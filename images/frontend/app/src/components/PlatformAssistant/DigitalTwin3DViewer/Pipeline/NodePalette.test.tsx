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

it("in a View tab, those only for Operate are grey, and say so", () => {
    const { container } = render(<NodePalette isViewTab />);
    const item = (label: string) => screen.getByText(label).closest("[draggable]")!;
    expect(item("Alarm")).toHaveAttribute("draggable", "false");
    expect(item("IoT DB")).toHaveAttribute("draggable", "true");
    fireEvent.mouseEnter(item("Alarm"));
    expect(container.querySelector('[data-testid="node-tooltip"]')?.textContent).toMatch(/Only for Operate tabs/);
});

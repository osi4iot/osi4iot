import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import FemPlacementFields from "./FemPlacementFields";
import type { FemPlacement } from "../Workspace/workspaceLayout";

const at: FemPlacement = { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 };

describe("3D model settings: placement of the FEM model", () => {
    it("a number typed is a new placement; one out of its limits is not", () => {
        const onChange = vi.fn();
        render(<FemPlacementFields placement={at} saved={at} onChange={onChange} gizmo={null} onGizmo={vi.fn()} />);
        fireEvent.change(screen.getByLabelText("FEM model position y"), { target: { value: "2.5" } });
        expect(onChange).toHaveBeenLastCalledWith({ ...at, position: [0, 2.5, 0] });
        onChange.mockClear();
        fireEvent.change(screen.getByLabelText("FEM model rotation x"), { target: { value: "720" } });
        expect(onChange).not.toHaveBeenCalled();
        expect(screen.getByLabelText("FEM model rotation x")).toHaveAttribute("aria-invalid", "true");
        fireEvent.change(screen.getByLabelText("FEM model scale"), { target: { value: "0" } });
        expect(onChange).not.toHaveBeenCalled();
    });

    it("the handles are turned on and off, and what changed is saved", () => {
        const onGizmo = vi.fn();
        const onSave = vi.fn();
        const moved: FemPlacement = { ...at, position: [1, 0, 0] };
        const { rerender } = render(<FemPlacementFields placement={moved} saved={at} onChange={vi.fn()} gizmo={null} onGizmo={onGizmo} onSave={onSave} />);
        fireEvent.click(screen.getByTitle("Turn it with the handles"));
        expect(onGizmo).toHaveBeenLastCalledWith("rotate");
        fireEvent.click(screen.getByRole("button", { name: "Save placement in the slide" }));
        expect(onSave).toHaveBeenCalledWith(moved);
        rerender(<FemPlacementFields placement={moved} saved={moved} onChange={vi.fn()} gizmo="rotate" onGizmo={onGizmo} onSave={onSave} />);
        expect(screen.getByRole("button", { name: "Save placement in the slide" })).toBeDisabled();
        fireEvent.click(screen.getByTitle("Turn it with the handles"));
        expect(onGizmo).toHaveBeenLastCalledWith(null);
    });
});

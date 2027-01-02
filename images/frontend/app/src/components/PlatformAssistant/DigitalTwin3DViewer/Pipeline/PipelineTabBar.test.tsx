import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import PipelineTabBar from "./PipelineTabBar";
import { EditorPipeline, newTab } from "./editorTabs";

const pipeline: EditorPipeline = {
    tabs: [
        { ...newTab("Motions", "View"), tabUid: "m", revision: 1 },
        { ...newTab("Forecast", "Operate"), tabUid: "f", changes: 2 },
    ],
    active: "m",
    deleted: [],
    moved: false,
};
const setup = () => {
    const calls = { onShow: vi.fn(), onAdd: vi.fn(), onRename: vi.fn(() => null), onAction: vi.fn() };
    render(<PipelineTabBar pipeline={pipeline} status={{ m: "running" }} top={0} left={0} right={0} {...calls} />);
    return calls;
};

describe("bar of the tabs of the pipeline", () => {
    it("shows the class, the state and the changes of each tab", () => {
        const { onShow } = setup();
        const [motions, forecast] = screen.getAllByRole("tab");
        expect(motions).toHaveAttribute("aria-selected", "true");
        expect(motions.title).toMatch(/View[\s\S]*Status: running/);
        expect(forecast.title).toMatch(/Operate[\s\S]*Changes not deployed/);
        fireEvent.click(forecast);
        expect(onShow).toHaveBeenCalledWith("f");
    });

    it("adds a tab of a class, and does the actions of the menu", () => {
        const { onAdd, onAction } = setup();
        fireEvent.click(screen.getByLabelText("New tab"));
        fireEvent.click(screen.getByText("New View tab"));
        expect(onAdd).toHaveBeenCalledWith("View");
        fireEvent.click(screen.getByLabelText("Options of the tab Motions"));
        expect(screen.getByText("Move left")).toBeDisabled();
        fireEvent.click(screen.getByText("Change to Operate"));
        expect(onAction).toHaveBeenCalledWith("class", "m");
    });

    it("offers only what the role may do with the tabs of each class", () => {
        const onAction = vi.fn();
        const bar = (active: string, operate: "see" | "run") => (
            <PipelineTabBar pipeline={{ ...pipeline, active }} status={{}} top={0} left={0} right={0} onShow={vi.fn()} onAdd={vi.fn()} onRename={vi.fn()} onAction={onAction} levels={{ View: "edit", Operate: operate }} />
        );
        const { rerender } = render(bar("f", "see"));
        expect(screen.queryByLabelText("Options of the tab Forecast")).toBeNull();
        fireEvent.doubleClick(screen.getAllByRole("tab")[1]);
        expect(screen.queryByLabelText("Name of the tab")).toBeNull();
        fireEvent.click(screen.getByLabelText("New tab"));
        expect(screen.getAllByRole("menuitem").map((one) => one.textContent)).toEqual(["New View tab"]);
        fireEvent.keyDown(document, { key: "Escape" });
        rerender(bar("f", "run"));
        fireEvent.click(screen.getByLabelText("Options of the tab Forecast"));
        expect(screen.getAllByRole("menuitem").map((one) => one.textContent)).toEqual(["Start", "Stop"]);
        fireEvent.keyDown(document, { key: "Escape" });
        rerender(bar("m", "run"));
        fireEvent.click(screen.getByLabelText("Options of the tab Motions"));
        expect(screen.getByText("Change to Operate")).toBeDisabled();
        expect(screen.getByText("Delete")).toBeEnabled();
    });

    it("renames a tab", () => {
        const { onRename } = setup();
        fireEvent.doubleClick(screen.getAllByRole("tab")[0]);
        const input = screen.getByLabelText("Name of the tab");
        fireEvent.change(input, { target: { value: "Sea" } });
        fireEvent.keyDown(input, { key: "Enter" });
        expect(onRename).toHaveBeenCalledWith("m", "Sea");
        expect(screen.queryByLabelText("Name of the tab")).toBeNull();
    });
});

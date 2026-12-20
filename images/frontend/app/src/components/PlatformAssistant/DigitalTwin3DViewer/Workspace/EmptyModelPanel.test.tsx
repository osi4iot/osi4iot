import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import EmptyModelPanel from "./EmptyModelPanel";

describe("an empty 3D Model panel", () => {
    it("offers the editors to load the slide's model", () => {
        const onLoad = vi.fn();
        render(<EmptyModelPanel onLoad={onLoad} />);
        expect(screen.getByText("This slide has no 3D model yet.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Load 3D model" }));
        expect(onLoad).toHaveBeenCalled();
    });

    it("shows the model being read, and why it could not be", () => {
        const { rerender } = render(<EmptyModelPanel loading={0.42} />);
        expect(screen.getByRole("status")).toHaveTextContent("Loading the 3D model… 42%");
        rerender(<EmptyModelPanel error="The 3D model pump.glb could not be loaded" />);
        expect(screen.getByRole("alert")).toHaveTextContent("pump.glb");
    });

    it("follows the .json of a FEM model calculated on the server, and says why it ended without results", () => {
        const { rerender } = render(<EmptyModelPanel onLoad={vi.fn()} serverJob={{ name: "frame_3D.json", active: true, text: "calculating · time 12 s" }} />);
        expect(screen.getByRole("status")).toHaveTextContent("frame_3D.json on the server: calculating · time 12 s");
        expect(screen.queryByText("This slide has no 3D model yet.")).toBeNull();
        rerender(<EmptyModelPanel onLoad={vi.fn()} serverJob={{ name: "frame_3D.json", active: false, failed: true, text: "no FEM runner" }} />);
        expect(screen.getByRole("alert")).toHaveTextContent("frame_3D.json: no FEM runner");
        expect(screen.getByRole("button", { name: "Load 3D model" })).toBeInTheDocument();
    });

    it("while the layout is edited, asks to save the slide first; the others only read", () => {
        const { rerender } = render(<EmptyModelPanel onLoad={vi.fn()} editing />);
        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.getByText("Save the slide, then load its 3D model here.")).toBeInTheDocument();
        rerender(<EmptyModelPanel />);
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("takes a .glb dropped on it, and says when the file is not a model", () => {
        const onDropFiles = vi.fn();
        render(<EmptyModelPanel onLoad={vi.fn()} onDropFiles={onDropFiles} />);
        const panel = screen.getByTestId("empty-model-panel");
        const glb = new File(["x"], "tank.glb");
        fireEvent.dragOver(panel, { dataTransfer: { types: ["Files"], files: [glb] } });
        expect(screen.getByText(/Drop it to load it/)).toBeInTheDocument();
        fireEvent.drop(panel, { dataTransfer: { types: ["Files"], files: [glb] } });
        expect(onDropFiles).toHaveBeenCalledWith([glb], "model");
        fireEvent.drop(panel, { dataTransfer: { types: ["Files"], files: [new File(["x"], "notes.txt")] } });
        expect(screen.getByRole("alert")).toHaveTextContent("Drop a .glb or .gltf file, or the files of a FEM model.");
        expect(onDropFiles).toHaveBeenCalledTimes(1);
    });

    it("offers a FEM model with its mesh, and takes its files dropped together", () => {
        const onLoadFem = vi.fn();
        const onDropFiles = vi.fn();
        render(<EmptyModelPanel onLoad={vi.fn()} onLoadFem={onLoadFem} onDropFiles={onDropFiles} />);
        fireEvent.click(screen.getByRole("button", { name: "Load FEM model" }));
        expect(onLoadFem).toHaveBeenCalled();
        const panel = screen.getByTestId("empty-model-panel");
        const gid = [new File(["m"], "dam.post.msh"), new File(["r"], "dam.post.res")];
        fireEvent.drop(panel, { dataTransfer: { types: ["Files"], files: gid } });
        expect(onDropFiles).toHaveBeenCalledWith(gid, "fem");
        const own = [new File(["x"], "fem.glb"), new File(["{}"], "fem.json")];
        fireEvent.drop(panel, { dataTransfer: { types: ["Files"], files: own } });
        expect(onDropFiles).toHaveBeenLastCalledWith(own, "fem");
    });

    it("takes no file from those who cannot load the model", () => {
        const onDropFiles = vi.fn();
        render(<EmptyModelPanel onDropFiles={onDropFiles} />);
        fireEvent.drop(screen.getByTestId("empty-model-panel"), { dataTransfer: { types: ["Files"], files: [new File(["x"], "a.glb")] } });
        expect(onDropFiles).not.toHaveBeenCalled();
    });
});

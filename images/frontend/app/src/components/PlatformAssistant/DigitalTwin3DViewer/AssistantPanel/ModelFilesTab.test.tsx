import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ModelFilesTab from "./ModelFilesTab";

const props = () => ({
    model: "pump.glb" as string | null,
    femCount: 2 as number | null,
    femMax: 3,
    busy: null as string | null,
    onShow: vi.fn(),
    onLoadFiles: vi.fn(),
    onDownloadModel: vi.fn(),
    onRemoveModel: vi.fn(),
    onDownloadFem: vi.fn(),
    onSetFemMax: vi.fn(),
});

describe("3D model settings: Files", () => {
    it("shows the model and its FEM results, downloads them and removes the model after confirming", () => {
        const p = props();
        render(<ModelFilesTab {...p} />);
        expect(p.onShow).toHaveBeenCalled();
        expect(screen.getByText("pump.glb")).toBeInTheDocument();
        expect(screen.getByText("2 files")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Download the 3D model" }));
        expect(p.onDownloadModel).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Download the FEM results" }));
        expect(p.onDownloadFem).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Remove the 3D model" }));
        expect(p.onRemoveModel).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Confirm: remove the 3D model" }));
        expect(p.onRemoveModel).toHaveBeenCalled();
    });

    it("loads the chosen files and saves how many FEM results are kept", () => {
        const p = props();
        render(<ModelFilesTab {...p} />);
        const file = new File(["x"], "new.glb");
        fireEvent.change(screen.getByTestId("model-file"), { target: { files: [file] } });
        expect(p.onLoadFiles).toHaveBeenCalledWith([file]);
        fireEvent.change(screen.getByLabelText("FEM result files kept"), { target: { value: "7" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(p.onSetFemMax).toHaveBeenCalledWith(7);
    });

    it("without a model there is nothing to download or remove; busy, every button waits", () => {
        const p = props();
        const { rerender } = render(<ModelFilesTab {...p} model={null} femCount={0} />);
        expect(screen.getByRole("button", { name: "Download the 3D model" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Remove the 3D model" })).toBeDisabled();
        rerender(<ModelFilesTab {...p} busy="Loading viewer data…" />);
        expect(screen.getByRole("status")).toHaveTextContent("Loading viewer data…");
        expect(screen.getByRole("button", { name: "Download the 3D model" })).toBeDisabled();
    });

    it("each FEM model over the 3D model: loaded, its results, downloaded and removed apart", () => {
        const p = {
            ...props(),
            femModels: [
                { name: "fem", file: "fem_0123456789abcdef.glb", results: 2 },
                { name: "seccion_A", file: "sec.glb", results: 0 },
            ],
            onLoadFemModel: vi.fn(),
            onDownloadFemModel: vi.fn(),
            onRemoveFemModel: vi.fn(),
            onLoadFemResults: vi.fn(),
            onDownloadFemResults: vi.fn(),
        };
        render(<ModelFilesTab {...p} />);
        expect(screen.getByText(/fem_0123456789abcdef\.glb \(saved by the pipeline\) · 2 FEM results files/)).toBeInTheDocument();
        const file = new File(["x"], "beam.glb");
        fireEvent.change(screen.getByTestId("fem-model-file-seccion_A"), { target: { files: [file] } });
        expect(p.onLoadFemModel).toHaveBeenCalledWith("seccion_A", file);
        const results = new File(["{}"], "r.json");
        fireEvent.change(screen.getByTestId("fem-results-files-fem"), { target: { files: [results] } });
        expect(p.onLoadFemResults).toHaveBeenCalledWith("fem", [results]);
        fireEvent.click(screen.getByRole("button", { name: "Download the FEM model fem" }));
        expect(p.onDownloadFemModel).toHaveBeenCalledWith("fem");
        expect(screen.getByRole("button", { name: "Download the FEM results of seccion_A" })).toBeDisabled();
        fireEvent.click(screen.getByRole("button", { name: "Download the FEM results of fem" }));
        expect(p.onDownloadFemResults).toHaveBeenCalledWith("fem");
        fireEvent.click(screen.getByRole("button", { name: "Remove the FEM model seccion_A" }));
        fireEvent.click(screen.getByRole("button", { name: "Confirm: remove the FEM model seccion_A" }));
        expect(p.onRemoveFemModel).toHaveBeenCalledWith("seccion_A");
        expect(p.onRemoveModel).not.toHaveBeenCalled();
    });

    it("a new FEM model needs a name of its own (the first one is fem)", () => {
        const onLoadFemModel = vi.fn();
        const { rerender } = render(<ModelFilesTab {...props()} onLoadFemModel={onLoadFemModel} />);
        const file = new File(["x"], "beam.glb");
        fireEvent.change(screen.getByTestId("fem-model-file"), { target: { files: [file] } });
        expect(onLoadFemModel).toHaveBeenCalledWith("fem", file);
        rerender(<ModelFilesTab {...props()} onLoadFemModel={onLoadFemModel} femModels={[{ name: "fem", file: "a.glb", results: 0 }]} />);
        const load = () => screen.getByRole("button", { name: "Load the new FEM model" });
        expect(load()).toBeDisabled();
        fireEvent.change(screen.getByLabelText("Name of the new FEM model"), { target: { value: "fem" } });
        expect(load()).toBeDisabled();
        fireEvent.change(screen.getByLabelText("Name of the new FEM model"), { target: { value: "a b" } });
        expect(load()).toBeDisabled();
        fireEvent.change(screen.getByLabelText("Name of the new FEM model"), { target: { value: "seccion_A" } });
        expect(load()).toBeEnabled();
        fireEvent.change(screen.getByTestId("fem-model-file"), { target: { files: [file] } });
        expect(onLoadFemModel).toHaveBeenLastCalledWith("seccion_A", file);
    });

    it("separates the FEM objects of the scene after confirming", () => {
        const onSeparateFem = vi.fn();
        render(<ModelFilesTab {...props()} onSeparateFem={onSeparateFem} />);
        fireEvent.click(screen.getByRole("button", { name: "Separate the FEM from the scene" }));
        expect(onSeparateFem).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Confirm: separate the FEM from the scene" }));
        expect(onSeparateFem).toHaveBeenCalled();
    });
});

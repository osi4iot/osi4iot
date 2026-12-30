import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ModelFilesTab from "../AssistantPanel/ModelFilesTab";
import EmptyModelPanel from "./EmptyModelPanel";
import NewModelNotice from "./NewModelNotice";
import PipelineModelOption from "./PipelineModelOption";
import { REMOVED_SCENE, hasNewModel, isPipelineModelFile, loadsByItself, modelPanelOf, newSlideModelOf, removedModelMark, setFemLooks, setFemSizes, setModelFromPipeline } from "./pipelineModel";
import { sanitizeWorkspaceLayout } from "./workspaceLayout";

const v = "0123456789abcdef";
const info = (gltfFileName: string) => ({ gltfFileName, gltfFileDate: "", gltfFileSize: 1, femResults: 1 });
const label = "The pipeline can replace this 3D model";

describe("the notice of a model saved by the pipeline", () => {
    it("is read from its message, and nothing else is", () => {
        const of = (m: unknown) => newSlideModelOf(JSON.stringify({ newSlideModel: m }));
        expect(of({ slide: "slide-1", version: v })).toEqual({ slide: "slide-1", version: v, fem: "fem" });
        expect(of({ slide: "s:f_1", version: v, fem: "seccion_A" })).toEqual({ slide: "s:f_1", version: v, fem: "seccion_A" });
        expect(of({ slide: "s", version: v, fem: "a/b" })).toBeNull();
        // a FEM model that the pipeline removed
        expect(of({ slide: "chat", fem: "sections", removed: true })).toEqual({ slide: "chat", version: "", fem: "sections", removed: true });
        expect(of({ slide: "chat", fem: "a/b", removed: true })).toBeNull();
        expect(of({ slide: "chat", fem: "sections", removed: "yes" })).toBeNull();
        // a scene saved from Blender
        expect(of({ slide: "s:f_1", version: v, scene: true })).toEqual({ slide: "s:f_1", version: v, fem: "fem", scene: true });
        expect(of({ slide: "s", version: "x", scene: true })).toBeNull();
        // the scene removed (the scene of the conversation linked to the slide was emptied)
        expect(of({ slide: "s:f_1", scene: true, removed: true })).toEqual({ slide: "s:f_1", version: "", fem: "fem", scene: true, removed: true });
        expect(of({ slide: "../s", scene: true, removed: true })).toBeNull();
        for (const bad of [null, 3, {}, { slide: "a" }, { slide: "../a", version: v }, { slide: "a:b:c", version: v }, { slide: "a", version: "../x" }]) {
            expect(of(bad)).toBeNull();
        }
        expect(newSlideModelOf('{"newSlideModel"')).toBeNull();
        expect(newSlideModelOf('{"camera":{}}')).toBeNull();
    });

    it("is a new model while the slide's is another one", () => {
        expect(hasNewModel(undefined, info("a.glb"))).toBe(false);
        expect(hasNewModel(v, undefined)).toBe(true);
        expect(hasNewModel(v, info("a.glb"))).toBe(true);
        expect(hasNewModel(v, info(`fem_${v}.glb`))).toBe(false);
        expect(hasNewModel(v, info(`blender_${v}.glb`))).toBe(false);
        // saved as a FEM model of the slide, whatever its name
        const withFem = (file: string) => ({ ...info("a.glb"), femModels: [{ name: "seccion_A", gltfFileName: file, gltfFileDate: "d", gltfFileSize: 1, femResults: 0 }] });
        expect(hasNewModel(v, withFem(`fem_${v}.glb`))).toBe(false);
        expect(hasNewModel(v, withFem("other.glb"))).toBe(true);
        // removed: while the slide still lists it
        expect(hasNewModel(removedModelMark("seccion_A"), withFem("x.glb"))).toBe(true);
        expect(hasNewModel(removedModelMark("other"), withFem("x.glb"))).toBe(false);
        expect(hasNewModel(removedModelMark("seccion_A"), undefined)).toBe(false);
        // the scene removed: while the slide still lists it
        expect(hasNewModel(REMOVED_SCENE, info("a.glb"))).toBe(true);
        expect(hasNewModel(REMOVED_SCENE, info(""))).toBe(false);
        expect(hasNewModel(REMOVED_SCENE, undefined)).toBe(false);
        expect(isPipelineModelFile(`fem_${v}.glb`)).toBe(true);
        expect(isPipelineModelFile("fem_pump.glb")).toBe(false);
        expect(isPipelineModelFile(null)).toBe(false);
    });

    it("is loaded by itself, but not while the layout is edited, nor again if it failed", () => {
        const state = { editing: false, loading: false };
        expect(loadsByItself(v, info("a.glb"), state)).toBe(true);
        expect(loadsByItself(v, undefined, state)).toBe(true);
        expect(loadsByItself(v, info(`fem_${v}.glb`), state)).toBe(false);
        expect(loadsByItself(undefined, info("a.glb"), state)).toBe(false);
        expect(loadsByItself(v, info("a.glb"), { ...state, editing: true })).toBe(false);
        expect(loadsByItself(v, info("a.glb"), { ...state, loading: true })).toBe(false);
        expect(loadsByItself(v, info("a.glb"), { ...state, failed: v })).toBe(false);
        expect(loadsByItself(v, info("a.glb"), { ...state, failed: "fedcba9876543210" })).toBe(true);
    });

    it("has a button that shows it, once", () => {
        const onShow = vi.fn();
        const { rerender } = render(<NewModelNotice loading={false} onShow={onShow} />);
        fireEvent.click(screen.getByRole("button", { name: "There is a new model: show it" }));
        expect(onShow).toHaveBeenCalledTimes(1);
        rerender(<NewModelNotice loading onShow={onShow} />);
        expect(screen.getByRole("button")).toBeDisabled();
    });
});

describe("the panel whose model the pipeline can replace", () => {
    const panel = (o: object) => ({ id: "m", type: "model", x: 0, y: 0, w: 4, h: 4, ...o });
    it("is kept in the layout, only in a 3D model panel", () => {
        const read = (o: object) => (sanitizeWorkspaceLayout({ version: 2, slides: [{ id: "s", title: "S", tag: "S", panels: [panel(o)] }] }, { hasModel: true }) as any).slides[0].panels[0].modelFromPipeline;
        expect(read({ modelFromPipeline: true })).toBe(true);
        expect(read({ modelFromPipeline: 1 })).toBeUndefined();
        expect(read({ type: "alarms", modelFromPipeline: true })).toBeUndefined();
    });

    it("is marked and unmarked, and no other", () => {
        const slide: any = { panels: [panel({}), panel({ id: "n", frame: "f" }), panel({ id: "a", type: "alarms" })] };
        const on = setModelFromPipeline(slide, "n", true);
        expect(on.panels.map((p: any) => p.modelFromPipeline)).toEqual([undefined, true, undefined]);
        expect(setModelFromPipeline(on, "n", false)).toEqual(slide);
        expect(setModelFromPipeline(slide, "a", true)).toEqual(slide);
    });

    it("asks before a model loaded by hand can be replaced", () => {
        const onChange = vi.fn();
        render(<PipelineModelOption checked={false} scope="slide-1" model="pump.glb" onChange={onChange} />);
        fireEvent.click(screen.getByLabelText(label));
        expect(onChange).not.toHaveBeenCalled();
        expect(screen.getByRole("alertdialog")).toHaveTextContent("it stays with its sensors");
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.click(screen.getByLabelText(label));
        fireEvent.click(screen.getByRole("button", { name: "Allow" }));
        expect(onChange).toHaveBeenCalledExactlyOnceWith(true);
    });

    it("does not ask without a model, with one of the pipeline, nor to unmark it", () => {
        for (const [checked, model] of [[false, null], [false, `fem_${v}.glb`], [true, "pump.glb"]] as const) {
            const onChange = vi.fn();
            const { unmount } = render(<PipelineModelOption checked={checked} scope="s:f" model={model} onChange={onChange} />);
            fireEvent.click(screen.getByLabelText(label));
            expect(onChange).toHaveBeenCalledExactlyOnceWith(!checked);
            unmount();
        }
    });

    it("says how the script names the slide, and is in the Files tab and in the empty panel", () => {
        const option = { checked: true, scope: "s:f", model: null, onChange: vi.fn() };
        const { unmount } = render(<EmptyModelPanel onLoad={vi.fn()} pipelineModel={option} />);
        expect(screen.getByText('fem.SaveToSlide(export, { slide: "s:f" })')).toBeInTheDocument();
        unmount();
        const none = vi.fn();
        const tab = { femCount: 1, femMax: 1, busy: null, onLoadFiles: none, onDownloadModel: none, onRemoveModel: none, onDownloadFem: none, onSetFemMax: none };
        const { rerender } = render(<ModelFilesTab {...tab} model={`fem_${v}.glb`} pipelineModel={option} />);
        expect(screen.getByLabelText(label)).toBeChecked();
        expect(screen.getByText(`fem_${v}.glb (saved by the pipeline)`)).toBeInTheDocument();
        rerender(<ModelFilesTab {...tab} model="pump.glb" />);
        expect(screen.queryByLabelText(label)).toBeNull();
    });
});

describe("the sizes of the bars and the diagrams of a 3D Model panel", () => {
    const panel = (o: object) => ({ id: "m", type: "model", x: 0, y: 0, w: 4, h: 4, ...o });
    it("are kept in the layout, only those that are valid and of a model", () => {
        const read = (o: object) => {
            const p = (sanitizeWorkspaceLayout({ version: 2, slides: [{ id: "s", title: "S", tag: "S", panels: [panel(o)] }] }, { hasModel: true }) as any).slides[0].panels[0];
            return [p.femBarSize, p.femDiagramScale];
        };
        expect(read({ femBarSize: 0.3, femDiagramScale: -1 })).toEqual([0.3, -1]);
        expect(read({ femBarSize: 9, femDiagramScale: "1" })).toEqual([undefined, undefined]);
        expect(read({ type: "alarms", femBarSize: 0.3 })).toEqual([undefined, undefined]);
    });

    it("are those of the panel of the scope of the model", () => {
        const layout: any = { slides: [{ id: "a", panels: [panel({})] }, { id: "b", panels: [panel({ id: "n", frame: "f" }), panel({ id: "x", type: "alarms" })] }] };
        expect(modelPanelOf(layout, "a")?.slide.id).toBe("a");
        expect(modelPanelOf(layout, "b:f")?.panel.id).toBe("n");
        expect([modelPanelOf(layout, "b"), modelPanelOf(layout, undefined)]).toEqual([null, null]);
        const sizes = { femBarSize: 1, femDiagramScale: 0.5 };
        expect(setFemSizes(layout.slides[1], "n", sizes).panels).toEqual([{ ...layout.slides[1].panels[0], ...sizes }, layout.slides[1].panels[1]]);
        expect(setFemSizes(layout.slides[1], "x", sizes)).toEqual(layout.slides[1]);
    });

    it("keep how the meshes look, only what is valid", () => {
        const read = (o: object) =>
            (sanitizeWorkspaceLayout({ version: 2, slides: [{ id: "s", title: "S", tag: "S", panels: [panel(o)] }] }, { hasModel: true }) as any).slides[0].panels[0].femLooks;
        expect(read({ femLooks: { fem_mesh: { material: "timber", color: "#112233", textureScale: 3, showBarSections: true, other: 1 } } })).toEqual({
            fem_mesh: { material: "timber", color: "#112233", textureScale: 3, showBarSections: true },
        });
        expect(read({ femLooks: { a: { material: "gold", color: "red", textureScale: 2 } } })).toBeUndefined();
        expect(read({ type: "alarms", femLooks: { a: { material: "steel" } } })).toBeUndefined();
        const slide: any = { id: "s", panels: [panel({ femLooks: { old: { material: "glass" } } })] };
        expect(setFemLooks(slide, "m", { fem_mesh: { material: "concrete" }, plain: {} }).panels[0].femLooks).toEqual({ fem_mesh: { material: "concrete" } });
        expect(setFemLooks(slide, "m", { plain: {} }).panels[0]).not.toHaveProperty("femLooks");
    });
});

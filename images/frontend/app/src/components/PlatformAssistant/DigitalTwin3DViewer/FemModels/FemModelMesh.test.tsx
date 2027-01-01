import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FemModelsView from "./FemModelsView";
import { highlightParts, missingGroups, namesAt, partsNamed, partsNear, reassign, renameGroup, renameInData } from "./modelMesh";
import { highlightOf, unpackView } from "./modelView";

const api = vi.hoisted(() =>
    Object.fromEntries(["listFemModels", "listFemModelVersions", "readFemModel", "readFemModelInfo", "saveFemModelDraft", "meshFemModel", "replaceFemModelFile", "listFemModelRuns", "listShownRuns"].map((name) => [name, vi.fn()])),
);
const scene = vi.hoisted(() => ({ pick: (_element: number | null, _triangle?: number) => {}, choosing: undefined as string | undefined, choose: (_tag: number) => {}, pickFace: (_face: number) => {} }));
vi.mock("./femModelsApi", async (original) => ({ ...(await original<object>()), ...api }));
vi.mock("./FemModelScene", () => ({
    default: (props: { onPick: typeof scene.pick; onPickFace: typeof scene.pickFace; choosing?: string; onChoose: typeof scene.choose }) => {
        [scene.pick, scene.pickFace, scene.choosing, scene.choose] = [props.onPick, props.onPickFace, props.choosing, props.onChoose];
        return null;
    },
}));

const pack = (values: Uint32Array | Float32Array) => btoa(String.fromCharCode(...new Uint8Array(values.buffer)));
const auth = { accessToken: "a", refreshToken: "r", authDispatch: vi.fn() } as any;
const face = (tag: number, more = {}) => ({ tag, centre: [0, 0, 0], at: [0.5, 0, tag / 10], measure: tag, solids: [1], ...more });
const view = {
    version: 1, dim: 3, points: pack(new Float32Array(12)), nodes: pack(new Uint32Array([0, 1, 2, 3])),
    triangles: pack(new Uint32Array([0, 1, 2, 0, 1, 3, 1, 2, 3])), triangleElements: pack(new Uint32Array([0, 0, 0])), triangleQuality: pack(new Float32Array([1, 1, 1])),
    triangleFaces: pack(new Uint32Array([4, 5, 0])), selections: {}, symbols: [],
    geometry: { from: "cad", size: 0.05, solids: [{ ...face(1), group: "plate" }], faces: [face(4), face(5), face(6, { group: "hole" })], edges: [face(4), face(9)], points: [face(2)],
        groups: { plate: { kind: "solids", tags: [1] }, hole: { kind: "faces", tags: [6] } } },
};
const unmeshed = { ...view, geometry: { ...view.geometry, unmeshed: true } };
const data = { problem: "structural", supports: [{ nodes: "base", fix: "fixed" }], loads: [{ boundary: ["top", "base"], p: 1000 }] };
const version = (n: number, more = {}) => ({
    version: n, state: "ready", origin: "cad", sourceName: "plate.step", sourceBytes: 1, problems: [], error: "", createdBy: "ann", created: "2026-12-31T10:00:00Z",
    base: 0, note: "", revision: "", summary: { nodes: 4, elements: 1, groups: { plate: { elements: 1 } }, sets: { top: 3 }, dim: 3 }, meshing: null, task: "source", ...more,
});
const model = (more = {}) => ({ id: "m1", name: "plate", title: "", createdBy: "", created: "", updated: "", version: version(2), draft: null, run: null, ...more });
let server: any;

beforeEach(() => {
    vi.clearAllMocks();
    server = model();
    api.listFemModels.mockImplementation(async () => [server]);
    api.listFemModelVersions.mockResolvedValue([version(2)]);
    api.readFemModel.mockResolvedValue({ data, view });
    api.listFemModelRuns.mockResolvedValue([]);
    api.listShownRuns.mockResolvedValue([]);
    api.saveFemModelDraft.mockImplementation(async () => (server = model({ draft: version(0, { base: 2, revision: "r9" }) })));
    api.meshFemModel.mockImplementation(async (_g: unknown, _id: unknown, meshing: object) => (server = model({ draft: version(0, { base: 2, revision: "r1", state: "preparing", task: "mesh", meshing, job: { state: "running", startedAt: null } }) })));
    api.replaceFemModelFile.mockImplementation(async () => (server = model({ draft: version(0, { base: 2, revision: "r1", state: "preparing", task: "file" }) })));
});

const show = async (canEdit = true, tab = "Mesh") => {
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <FemModelsView groupId="1" digitalTwinId="2" canEdit={canEdit} auth={auth} top={0} slides={[]} onNewSlide={vi.fn()} onOpenSlide={vi.fn()} />
        </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("tab", { name: tab }));
};
const write = (label: string, text: string) => {
    fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
    fireEvent.blur(screen.getByLabelText(label));
};

describe("the mesh of a FEM model", () => {
    it("that is the same one leaves nothing to save, and it is said", async () => {
        await show();
        fireEvent.click(screen.getByRole("button", { name: "Mesh again" }));
        expect(await screen.findByText(/Making the mesh/)).toBeInTheDocument();
        server = model();
        expect(await screen.findByText(/It was meshed again and it is the same/, undefined, { timeout: 4500 })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Save version" })).toBeNull();
    });

    it("is made again with the groups and the sizes that an Editor gives", async () => {
        const support = { faces: [{ tag: 4 }] };
        server = model({ version: version(2, { meshing: { cad: { groups: { support } } } }) });
        await show();
        write("Size of the elements", "20 mm");
        fireEvent.change(screen.getByLabelText("Another size for a group"), { target: { value: "support" } });
        write("Size of the elements of support", "5 mm");
        fireEvent.click(screen.getByRole("button", { name: "Mesh again" }));
        await waitFor(() => expect(api.meshFemModel).toHaveBeenCalled());
        const [, , meshing, revision] = api.meshFemModel.mock.calls[0];
        expect(revision).toBe("");
        expect(meshing.cad).toMatchObject({ size: 0.02, sizes: { support: { size: 0.005 } }, groups: { support } });
        expect(await screen.findByText(/fem_runner is preparing the model/)).toBeInTheDocument();
        // nothing is changed under the mesh that is being made
        expect(screen.queryByRole("button", { name: "Mesh again" })).toBeNull();
    });

    it("comes from another file, with the data of the platform or those of the file", async () => {
        await show();
        const input = screen.getByLabelText("Corrected file of the FEM model");
        fireEvent.change(input, { target: { files: [new File(["{}"], "plate.json")] } });
        fireEvent.change(await screen.findByLabelText("Materials, loads and other data"), { target: { value: "file" } });
        fireEvent.click(screen.getByRole("button", { name: "Import it" }));
        await waitFor(() => expect(api.replaceFemModelFile).toHaveBeenCalled());
        expect(api.replaceFemModelFile.mock.calls[0].slice(3, 5)).toEqual(["file", ""]);
    });

    it("is only read by a Viewer", async () => {
        await show(false);
        expect(screen.getByLabelText("Size of the elements")).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Mesh again" })).toBeNull();
        expect(screen.queryByLabelText("Another file")).toBeNull();
    });

    it("may lack a group that some data name, which are given to another one", async () => {
        server = model({ version: version(2, { state: "invalid", problems: [{ level: "error", path: "supports[0].nodes", message: 'there is no set or group "base"' }] }) });
        await show();
        fireEvent.click(screen.getByRole("tab", { name: "Data" }));
        const notice = await screen.findByRole("region", { name: "Groups that are not in the mesh" });
        fireEvent.change(within(notice).getByLabelText(/^base/), { target: { value: "top" } });
        await waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalled(), { timeout: 3000 });
        expect(api.saveFemModelDraft.mock.calls[0][2].data).toMatchObject({ supports: [{ nodes: "top" }], loads: [{ boundary: ["top"] }] });
    });

    it("that could not be made the first time is tried again", async () => {
        server = model({ version: version(1, { state: "failed", error: "the mesh would have 9 million elements" }) });
        render(
            <QueryClientProvider client={new QueryClient()}>
                <FemModelsView groupId="1" digitalTwinId="2" canEdit auth={auth} top={0} slides={[]} onNewSlide={vi.fn()} onOpenSlide={vi.fn()} />
            </QueryClientProvider>,
        );
        await screen.findByText(/9 million/);
        write("Size of the elements", "0.1");
        fireEvent.click(screen.getByRole("button", { name: "Read again" }));
        await waitFor(() => expect(api.meshFemModel.mock.calls[0]?.[2]).toEqual({ cad: { size: 0.1 } }));
    });
});

describe("the faces and the groups", () => {
    it("draws the chosen faces", () => {
        const d = unpackView(view as any);
        expect([...(highlightParts(d, { kind: "faces", tags: [5] })?.triangles ?? [])]).toEqual([0, 1, 3]);
        expect(highlightParts(d, { kind: "faces", tags: [] })).toBeNull();
    });
    it("draws and finds the edges and the points", () => {
        // a square of side 10, with its edges 7 (below) and 8 (on the right), and a point at (10, 10)
        const d = unpackView({
            ...view, points: pack(new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0])), selections: { "groups.rim": { lines: [1, 2, 2, 3] } },
            geometryLines: pack(new Uint32Array([0, 1, 1, 2])), geometryLineTags: pack(new Uint32Array([7, 8])), geometryPoints: pack(new Uint32Array([2])), geometryPointTags: pack(new Uint32Array([3])),
        } as any);
        expect([...(highlightParts(d, { kind: "edges", tags: [8] })?.lines ?? [])]).toEqual([1, 2]);
        expect([...(highlightParts(d, { kind: "points", tags: [3] })?.points ?? [])]).toEqual([10, 10, 0]);
        expect([...(highlightOf(d, d.selections["groups.rim"])?.lines ?? [])]).toEqual([1, 2, 2, 3]);
        const flat = ([x, y]: number[]): [number, number] => [x, y];
        expect(partsNear(d, "edges", [9, 2], 3, flat)).toEqual([{ tag: 8, point: [10, 2, 0] }, { tag: 7, point: [9, 0, 0] }]);
        expect(partsNear(d, "edges", [5, 5], 3, flat)).toEqual([]);
        expect(partsNear(d, "points", [9, 9], 3, flat)).toEqual([{ tag: 3, point: [10, 10, 0] }]);
        expect(partsNear(d, "points", [9, 9], 3, () => null)).toEqual([]);
    });
    it("only takes as missing what the check said", () => {
        expect(missingGroups(data, { sets: { top: 1 } }, [])).toEqual([]);
        const missing = missingGroups(data, { sets: { top: 1 }, kept: { missing: [{ name: "base", paths: [] }] } }, []);
        expect(missing).toEqual([{ name: "base", paths: ["supports[0].nodes", "loads[0].boundary"] }]);
        expect(reassign(data, missing[0], "top").supports).toEqual([{ nodes: "top", fix: "fixed" }]);
    });
});

describe("the groups of a CAD file", () => {
    const choose = (kind: string) => fireEvent.change(screen.getByLabelText("Choose in the drawing"), { target: { value: kind } });
    const name = (text: string) => fireEvent.change(screen.getByLabelText("Name of the group"), { target: { value: text } });
    const sent = () => api.saveFemModelDraft.mock.calls.at(-1)![2];
    const wait = { timeout: 3000 };

    it("are of its surfaces, lines, points or volumes, and its mesh is not made again", async () => {
        await show(true, "Groups");
        fireEvent.click(await screen.findByRole("button", { name: "New group" }));
        act(() => scene.pick(0, 0));
        act(() => scene.pick(0, 1));
        expect(scene.choosing).toBeUndefined();
        expect(screen.getByText("Chosen: 2 surfaces (4, 5).")).toBeInTheDocument();
        name("hole");
        expect(screen.getByRole("alert")).toHaveTextContent("There is already a group hole");
        name("support");
        fireEvent.click(screen.getByRole("button", { name: "Make the group with the surfaces" }));
        await waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalledTimes(1), wait);
        expect(sent().meshing.cad.groups).toEqual({ support: { faces: [{ tag: 4, at: [0.5, 0, 0.4], measure: 4 }, { tag: 5, at: [0.5, 0, 0.5], measure: 5 }] } });
        expect(sent().data).toEqual(data);
        fireEvent.click(screen.getByRole("button", { name: "New group" }));
        choose("edges");
        expect(scene.choosing).toBe("edges");
        expect(screen.getByText(/The geometry has 2 lines/)).toBeInTheDocument();
        act(() => scene.pick(0, 0)); // (a surface is not a line)
        expect(screen.queryByText(/^Chosen/)).toBeNull();
        act(() => scene.choose(9));
        name("rim");
        fireEvent.click(screen.getByRole("button", { name: "Make the group with the line" }));
        fireEvent.click(screen.getByRole("button", { name: "New group" }));
        choose("solids");
        act(() => scene.pick(0, 0));
        expect(screen.getByText("Chosen: 1 volume (plate).")).toBeInTheDocument();
        await waitFor(() => expect(Object.keys(sent().meshing.cad.groups)).toEqual(["support", "rim"]), wait);
        expect(api.meshFemModel).not.toHaveBeenCalled();
        // what was done last is undone, its group too
        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
        await waitFor(() => expect(Object.keys(sent().meshing.cad.groups)).toEqual(["support"]), wait);
    });

    it("take other parts and another name, with their data, and are removed", async () => {
        const groups = { base: { faces: [{ tag: 4 }] } };
        const summary = { nodes: 4, elements: 1, dim: 3, modelGroups: { base: { nodes: 3, elements: 0, faces: 1 }, plate: { nodes: 4, elements: 1 } } };
        server = model({ version: version(2, { summary, meshing: { cad: { groups, sizes: { base: { size: 0.1 } } } } }) });
        await show(true, "Groups");
        fireEvent.click(await screen.findByRole("button", { name: /^base/ }));
        fireEvent.click(screen.getByRole("button", { name: "Change the parts of base" }));
        expect(screen.getByText("Chosen: 1 surface (4).")).toBeInTheDocument();
        act(() => scene.pick(0, 1));
        fireEvent.click(screen.getByRole("button", { name: "Ok" }));
        fireEvent.click(screen.getByRole("button", { name: "Rename the group base" }));
        fireEvent.change(screen.getByLabelText("New name of base"), { target: { value: "foot" } });
        fireEvent.click(screen.getByRole("button", { name: "Ok" }));
        await waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalled(), wait);
        expect(sent().meshing.cad.groups.foot.faces.map((f: any) => f.tag)).toEqual([4, 5]);
        expect(sent().meshing.cad.sizes).toEqual({ foot: { size: 0.1 } });
        expect(sent().data).toMatchObject({ supports: [{ nodes: "foot" }], loads: [{ boundary: ["top", "foot"] }] });
        // (those of the file are not removed here)
        fireEvent.click(screen.getByRole("button", { name: /^plate.*(Properties|without data)/ }));
        expect(screen.queryByRole("button", { name: "Remove the group plate" })).toBeNull();
    });

    it("are made with a datum before there is a mesh", async () => {
        server = model({ version: version(1, { state: "geometry", summary: { nodes: 0, elements: 0, unmeshed: true, dim: 3 } }) });
        api.readFemModel.mockResolvedValue({ data, view: unmeshed });
        await show(true, "Data");
        expect(screen.getByText("No mesh yet")).toBeInTheDocument();
        expect(screen.getByLabelText("Show")).toHaveValue("geometry");
        expect(screen.getByRole("region", { name: "Geometry without a mesh" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("tab", { name: "Calculations" }));
        expect(await screen.findByText(/It has no mesh yet/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Calculate version 1/ })).toBeDisabled();
        fireEvent.click(screen.getByRole("tab", { name: "Data" }));
        // a datum makes its group, with what is clicked, in the same change
        fireEvent.click(screen.getByRole("button", { name: /^Constraints/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Fix constraints/ }));
        fireEvent.click(screen.getByRole("button", { name: "New: Fix constraints" }));
        const form = within(screen.getByRole("form", { name: "New: Fix constraints" }));
        expect(form.getByLabelText("Name of the group")).toHaveValue("Fix constraints 1");
        fireEvent.click(form.getByRole("button", { name: "Ok" }));
        expect(form.getByRole("alert")).toHaveTextContent("Choose the surfaces in the drawing");
        act(() => scene.pick(0, 0));
        expect(form.getByRole("status")).toHaveTextContent("Chosen: 1 surface (4).");
        fireEvent.click(form.getByRole("button", { name: "Ok" }));
        await waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalledTimes(1), wait);
        expect(sent().meshing.cad.groups).toEqual({ "Fix constraints 1": { faces: [{ tag: 4, at: [0.5, 0, 0.4], measure: 4 }] } });
        expect(sent().data.supports.at(-1)).toEqual({ nodes: "Fix constraints 1", fix: "pinned" });
        // once it is closed nothing is chosen any more
        act(() => scene.pick(0, 1));
        expect(screen.queryByText(/^Chosen/)).toBeNull();
    });

    it("are of a contact, also of surfaces without elements", async () => {
        server = model({ version: version(1, { state: "geometry", summary: { nodes: 0, elements: 0, unmeshed: true, dim: 3 } }) });
        api.readFemModel.mockResolvedValue({ data, view: { ...unmeshed, bareTriangles: pack(new Uint32Array([1, 2, 3])), bareFaces: pack(new Uint32Array([6])) } });
        await show(true, "Data");
        expect(screen.getByText("Without elements")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /^Contact/ }));
        fireEvent.click(screen.getByRole("button", { name: "New: Pairs" }));
        const form = within(screen.getByRole("form", { name: "New: Pairs" }));
        const clicked = (label: string) => fireEvent.change(form.getByLabelText(label), { target: { value: within(form.getByLabelText(label)).getByText<HTMLOptionElement>("Clicked in the drawing").value } });
        clicked("Slave");
        act(() => scene.pick(0, 1));
        clicked("Master");
        fireEvent.click(form.getByRole("button", { name: "Ok" }));
        expect(form.getByRole("alert")).toHaveTextContent("Master: click on its surfaces");
        act(() => scene.pickFace(6));
        fireEvent.click(form.getByRole("button", { name: "Ok" }));
        await waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalledTimes(1), wait);
        expect(sent().data.contacts).toEqual([{ slave: { boundary: "Contact surface 1" }, master: { boundary: "Contact surface 2" } }]);
        expect(Object.values(sent().meshing.cad.groups).map((g: any) => g.faces.map((f: any) => f.tag))).toEqual([[5], [6]]);
    });

    it("ask for another mesh when the properties are of other parts", async () => {
        const meshing = { cad: { size: 0.02 } };
        server = model({ version: version(2, { meshing, state: "invalid", problems: [{ level: "error", path: "properties", message: "they are of other parts of the geometry than those that were meshed: mesh it again (Bars 1 without elements)" }] }) });
        await show(true, "Data");
        fireEvent.click(screen.getByRole("button", { name: "Mesh it again" }));
        await waitFor(() => expect(api.meshFemModel).toHaveBeenCalled());
        expect(api.meshFemModel.mock.calls[0][2]).toEqual(meshing);
    });

    it("are of a scene as of a CAD file, and what its objects are is changed before", async () => {
        const of = (kind: string, tags: number[]) => ({ kind, tags });
        const drawn = {
            ...unmeshed,
            geometry: { from: "scene", unmeshed: true, faces: [face(4, { solids: undefined }), face(5)], edges: [face(4), face(9, { name: "Leg", group: "Leg" })], points: [face(2)], solids: [face(1, { name: "Block", group: "Block" })],
                groups: { Leg: of("edges", [9]), Block: of("solids", [1]) }, objects: [{ name: "Leg", role: "frame", size: [1, 0.1, 0.1] }] },
        };
        const summary = { nodes: 0, elements: 0, unmeshed: true, dim: 3, types: { FRAME3D: 1, SHELL3D: 1, TETRA4: 1 }, groups: { Leg: { elements: 1, measure: { elements: 1, length: 1 } } } };
        server = model({ version: version(1, { state: "geometry", origin: "scene", sourceName: "table.glb", meshing: { scene: { solids: true } }, summary }) });
        api.readFemModel.mockResolvedValue({ data, view: drawn });
        await show(true, "Data");
        fireEvent.click(screen.getByRole("button", { name: /^Constraints/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Fix constraints/ }));
        fireEvent.click(screen.getByRole("button", { name: "New: Fix constraints" }));
        const form = within(screen.getByRole("form", { name: "New: Fix constraints" }));
        act(() => scene.pick(0, 0));
        fireEvent.click(form.getByRole("button", { name: "Ok" }));
        await waitFor(() => expect(api.saveFemModelDraft).toHaveBeenCalledTimes(1), wait);
        expect(sent().meshing).toEqual({ scene: { solids: true, groups: { "Fix constraints 1": { faces: [{ tag: 4, at: [0.5, 0, 0.4], measure: 4 }] } } } });
        cleanup();
        vi.clearAllMocks();
        server = model({ version: version(1, { state: "geometry", origin: "scene", sourceName: "table.glb", meshing: { scene: { solids: true } }, summary }) });
        await show(true, "Mesh");
        fireEvent.change(screen.getByLabelText("What Leg is taken as"), { target: { value: "solid" } });
        fireEvent.click(screen.getByRole("button", { name: "Update the geometry" }));
        await waitFor(() => expect(api.meshFemModel).toHaveBeenCalled());
        expect(api.meshFemModel.mock.calls[0][2]).toEqual({ scene: { solids: true, roles: { Leg: "solid" } } });
        expect(api.meshFemModel.mock.calls[0][5]).toBe(true);
    });

    it("go with the values of the analysis, which are always there", async () => {
        await show(true, "Data");
        fireEvent.change(screen.getByLabelText("Type"), { target: { value: "transient" } });
        write("Steps", "a lot");
        expect(screen.getByRole("alert")).toHaveTextContent("Steps: write a number");
        write("Steps", "50");
        expect(screen.queryByRole("alert")).toBeNull();
        await waitFor(() => expect(sent().data.analysis).toEqual({ type: "transient", dt: 0.01, steps: 50 }), wait);
    });

    it("do not hinder asking for its first mesh", async () => {
        server = model({ version: version(1, { state: "geometry", summary: { nodes: 0, elements: 0, unmeshed: true, dim: 3 } }) });
        api.readFemModel.mockResolvedValue({ data, view: unmeshed });
        await show(true, "Data");
        fireEvent.click(screen.getByRole("button", { name: "Mesh it" }));
        fireEvent.click(screen.getByRole("button", { name: "Mesh" }));
        await waitFor(() => expect(api.meshFemModel).toHaveBeenCalled());
    });

    it("are only seen by a Viewer", async () => {
        await show(false, "Groups");
        expect(await screen.findByRole("button", { name: /^plate.*(Properties|without data)/ })).toBeInTheDocument();
        expect(screen.queryByRole("group", { name: "New group" })).toBeNull();
    });

    it("are found by the data that name them, and renamed in them", () => {
        const g = { ...view.geometry, groups: { a: { kind: "faces", tags: [4] }, b: { kind: "faces", tags: [5] }, c: { kind: "edges", tags: [9] } } } as any;
        const d = { materials: { a: { E: 1 } }, supports: [{ nodes: ["a", "b"], fix: "fixed" }], loads: [{ elements: { nodes: "a" }, p: 1, case: "a" }, { on: ["a", "c"] }], analysis: { monitor: { nodes: "a" } } };
        expect(partsNamed(g, namesAt(d, "supports[0]"))).toEqual({ kind: "faces", tags: [4, 5] });
        expect([partsNamed(g, namesAt(d, "loads[0]")), partsNamed(g, namesAt(d, "loads[1]")), partsNamed(g, namesAt(d, "groups.x"))]).toEqual([null, null, null]);
        expect(renameInData(d, "a", "z")).toEqual({ ...d, supports: [{ nodes: ["z", "b"], fix: "fixed" }], loads: [{ elements: { nodes: "z" }, p: 1, case: "a" }, { on: ["z", "c"] }], analysis: { monitor: { nodes: "z" } } });
        expect(renameGroup({ size: 1, groups: { a: { faces: [] } }, sizes: { a: { size: 2 } } }, "a", "z")).toMatchObject({ size: 1, groups: { z: { faces: [] } }, sizes: { z: { size: 2 } } });
    });
});

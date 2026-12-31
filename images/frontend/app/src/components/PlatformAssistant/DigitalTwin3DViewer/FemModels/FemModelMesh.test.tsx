import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FemModelsView from "./FemModelsView";
import { highlightParts, missingGroups, partsNear, reassign } from "./modelMesh";
import { highlightOf, unpackView } from "./modelView";

const api = vi.hoisted(() =>
    Object.fromEntries(["listFemModels", "listFemModelVersions", "readFemModel", "readFemModelInfo", "saveFemModelDraft", "meshFemModel", "replaceFemModelFile", "listFemModelRuns", "listShownRuns"].map((name) => [name, vi.fn()])),
);
const scene = vi.hoisted(() => ({ pick: (_element: number | null, _triangle?: number) => {}, choosing: undefined as string | undefined, choose: (_tag: number) => {} }));
vi.mock("./femModelsApi", async (original) => ({ ...(await original<object>()), ...api }));
vi.mock("./FemModelScene", () => ({
    default: (props: { onPick: typeof scene.pick; choosing?: string; onChoose: typeof scene.choose }) => {
        [scene.pick, scene.choosing, scene.choose] = [props.onPick, props.choosing, props.onChoose];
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
    geometry: { from: "cad", size: 0.05, solids: [{ ...face(1), group: "plate" }], faces: [face(4), face(5), face(6, { group: "hole" })], edges: [face(4), face(9)], points: [face(2)] },
};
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
    it("is made again with the names and the sizes that an Editor gives", async () => {
        await show();
        write("Size of the elements", "20 mm");
        await waitFor(() => scene.pick(0, 0));
        await waitFor(() => expect(screen.getByText(/Chosen: 1 face \(4\)/)).toBeInTheDocument());
        scene.pick(0, 1);
        await screen.findByText(/Chosen: 2 faces/);
        fireEvent.change(screen.getByLabelText("Name of the group"), { target: { value: "hole" } });
        expect(screen.getByRole("alert")).toHaveTextContent("There is already a group hole");
        fireEvent.change(screen.getByLabelText("Name of the group"), { target: { value: "support" } });
        fireEvent.click(screen.getByRole("button", { name: "Name the faces" }));
        write("Size of the elements of support", "5 mm");
        fireEvent.click(screen.getByRole("button", { name: "Mesh again" }));
        await waitFor(() => expect(api.meshFemModel).toHaveBeenCalled());
        const [, , meshing, revision] = api.meshFemModel.mock.calls[0];
        expect(revision).toBe("");
        expect(meshing.cad).toMatchObject({
            size: 0.02,
            sizes: { support: { size: 0.005 } },
            groups: { support: { faces: [{ tag: 4, at: [0.5, 0, 0.4], measure: 4 }, { tag: 5, at: [0.5, 0, 0.5], measure: 5 }] } },
        });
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
        fireEvent.click(screen.getByRole("button", { name: "Mesh" }));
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

describe("the names of the faces of a CAD file", () => {
    it("may be of edges and of points too", async () => {
        api.meshFemModel.mockResolvedValue(server);
        await show(true, "Mesh");
        const choose = (kind: string) => fireEvent.change(screen.getByLabelText("Choose in the drawing"), { target: { value: kind } });
        act(() => scene.pick(0, 0));
        expect(scene.choosing).toBeUndefined();
        choose("edges");
        expect(scene.choosing).toBe("edges");
        expect(screen.getByText(/The geometry has 2 edges/)).toBeInTheDocument();
        act(() => scene.pick(0, 0)); // (a face is not an edge)
        expect(screen.queryByText(/^Chosen/)).toBeNull();
        act(() => scene.choose(4));
        act(() => scene.choose(9));
        fireEvent.change(screen.getByLabelText("Name of the group"), { target: { value: "rim" } });
        fireEvent.click(screen.getByRole("button", { name: "Name the edges" }));
        choose("points");
        act(() => scene.choose(2));
        fireEvent.change(screen.getByLabelText("Name of the group"), { target: { value: "corner" } });
        fireEvent.click(screen.getByRole("button", { name: "Name the point" }));
        const rim = within(screen.getByRole("group", { name: "rim" }));
        expect(rim.getByText(/2 edges/)).toBeInTheDocument();
        fireEvent.click(rim.getByRole("button", { name: "Show" }));
        expect(screen.getByText("Chosen: 2 edges (4, 9).")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /Mesh again|^ ?Mesh$/ }));
        await waitFor(() => expect(api.meshFemModel).toHaveBeenCalled());
        const { groups } = api.meshFemModel.mock.calls[0][2].cad;
        expect([groups.rim.edges.map((e: any) => e.tag), groups.corner.points.map((e: any) => e.tag), groups.rim.faces]).toEqual([[4, 9], [2], undefined]);
    });

    const unnamed = { ...view, geometry: { ...view.geometry, faces: [face(4), face(5)] } };

    it("are found from the data, which say when no face has one", async () => {
        api.readFemModel.mockResolvedValue({ data, view: unnamed });
        await show(true, "Data");
        expect(screen.getByRole("region", { name: "Geometry without groups" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Make groups" }));
        expect(screen.getByRole("tab", { name: "Mesh" })).toHaveAttribute("aria-selected", "true");
        expect(screen.getByRole("group", { name: "Names of the geometry" })).toBeInTheDocument();
    });

    it("are not asked for when there are, nor from a Viewer", async () => {
        await show(true, "Data");
        expect(screen.getByRole("button", { name: "Make groups" })).toBeInTheDocument();
        expect(screen.queryByRole("region", { name: "Geometry without groups" })).toBeNull();
        cleanup();
        api.readFemModel.mockResolvedValue({ data, view: unnamed });
        await show(false, "Data");
        expect(screen.queryByRole("button", { name: "Make groups" })).toBeNull();
        expect(screen.queryByRole("region", { name: "Geometry without groups" })).toBeNull();
    });
});

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FemModelsView from "./FemModelsView";
import { highlightFaces, missingGroups, reassign } from "./modelMesh";
import { unpackView } from "./modelView";

const api = vi.hoisted(() =>
    Object.fromEntries(["listFemModels", "listFemModelVersions", "readFemModel", "readFemModelInfo", "saveFemModelDraft", "meshFemModel", "replaceFemModelFile", "listFemModelRuns", "listShownRuns"].map((name) => [name, vi.fn()])),
);
const scene = vi.hoisted(() => ({ pick: (_element: number | null, _triangle?: number) => {} }));
vi.mock("./femModelsApi", async (original) => ({ ...(await original<object>()), ...api }));
vi.mock("./FemModelScene", () => ({
    default: (props: { onPick: typeof scene.pick }) => {
        scene.pick = props.onPick;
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
    geometry: { from: "cad", size: 0.05, solids: [{ ...face(1), group: "plate" }], faces: [face(4), face(5), face(6, { group: "hole" })] },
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

const show = async (canEdit = true) => {
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <FemModelsView groupId="1" digitalTwinId="2" canEdit={canEdit} auth={auth} top={0} slides={[]} onOpenSlide={vi.fn()} />
        </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Mesh" }));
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
                <FemModelsView groupId="1" digitalTwinId="2" canEdit auth={auth} top={0} slides={[]} onOpenSlide={vi.fn()} />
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
        expect([...(highlightFaces(d, [5])?.triangles ?? [])]).toEqual([0, 1, 3]);
        expect(highlightFaces(d, [])).toBeNull();
    });
    it("only takes as missing what the check said", () => {
        expect(missingGroups(data, { sets: { top: 1 } }, [])).toEqual([]);
        const missing = missingGroups(data, { sets: { top: 1 }, kept: { missing: [{ name: "base", paths: [] }] } }, []);
        expect(missing).toEqual([{ name: "base", paths: ["supports[0].nodes", "loads[0].boundary"] }]);
        expect(reassign(data, missing[0], "top").supports).toEqual([{ nodes: "top", fix: "fixed" }]);
    });
});

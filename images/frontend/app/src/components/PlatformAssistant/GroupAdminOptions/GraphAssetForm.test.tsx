import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
// jsdom's Blob has no stream() (every browser's has): Node's is used instead
vi.hoisted(() => {
    const node = globalThis as unknown as { process: { getBuiltinModule: (id: string) => { Blob: unknown } } };
    (globalThis as { Blob: unknown }).Blob = node.process.getBuiltinModule("node:buffer").Blob;
});

const http = { get: vi.fn(), post: vi.fn(), patch: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../DigitalTwin3DViewer/Workspace/viewerDataApi", () => ({ readModel: vi.fn() }));
const upload = vi.fn().mockResolvedValue(undefined);
vi.mock("./assetFileTransfer", () => ({ uploadTwinOfFile: (...a: unknown[]) => upload(...a) }));
vi.mock("./ComputedTopics", () => ({ default: () => null }));
vi.mock("./AssetStateHistory", () => ({ default: () => null }));
let drop: (p: { latitude: number; longitude: number }) => boolean;
let others: { description: string }[][];
vi.mock("./PositionMap", () => ({
    default: (p: { onChange: typeof drop; others: typeof others }) => {
        drop = p.onChange;
        others = p.others;
        return <div data-testid="map" />;
    },
}));
const box = (x0: number, x1: number) => ({ type: "Polygon", coordinates: [[[x0, 1], [x1, 1], [x1, 9], [x0, 9], [x0, 1]]] });
const plan = { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: box(0, 10) }] };
const tables: Record<string, unknown[]> = {
    groupsManaged: [{ id: "7", orgId: "1", floorNumber: 0, featureIndex: 1 }],
    orgsOfGroupsManaged: [{ id: "1", buildingId: "1" }],
    buildings: [{ id: "1", name: "Hall", kind: "building", geoJsonData: plan }],
    floors: [{ id: "10", buildingId: "1", floorNumber: 0, name: null, geoJsonData: plan }],
    spaces: [
        { id: "100", floorId: "10", buildingId: "1", featureIndex: 1, name: "Lab", geometry: box(0, 4) },
        { id: "101", floorId: "10", buildingId: "1", featureIndex: 2, name: "Store", geometry: box(4, 8) },
    ],
    groupPlaces: [{ groupId: "7", siteIds: ["1"], mode: "restricted", places: [{ spaceId: "100" }, { spaceId: "101" }] }],
    assets: [{ id: "3", groupId: "7", orgId: "1", description: "Pump", longitude: 2, latitude: 5, floorId: "10", spaceId: "100", iconRadio: 1, iconSizeFactor: 1, nature: "physical" }],
};
vi.mock("../../../state", () => ({ useTable: (n: string) => tables[n] ?? [], reloadTable: vi.fn() }));

import { buildAssetZip } from "./assetFile";
import GraphAssetForm, { AssetFormMode } from "./GraphAssetForm";

const edit = { type: "edit", groupId: "7", node: { nodeUid: "n", kind: "asset", name: "Pump", assetId: "3" } } as unknown as AssetFormMode;
const show = (mode: AssetFormMode) => render(<GraphAssetForm mode={mode} onDone={vi.fn()} onCancel={vi.fn()} />);
const save = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const locate = () => press("Geolocate asset");
// the map has its own Cancel
const inMap = (name: string) => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
const type = (value: string) => fireEvent.change(screen.getByLabelText(/^Geolocation type/), { target: { value } });
const space = () => screen.getByLabelText("Space") as HTMLSelectElement;

beforeEach(() => {
    http.post.mockReset().mockResolvedValue({ data: { message: "ok" } });
    http.patch.mockReset().mockResolvedValue({ data: { message: "ok" } });
});

describe("the place of an asset in its form", () => {
    it("says the site and the floor also when there is only one, and nothing if it is not changed", async () => {
        show(edit);
        expect(screen.queryByTestId("map")).toBeNull();
        expect(screen.getByText("Hall · Floor 0 · Lab")).toBeInTheDocument();
        locate();
        const shown = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).selectedOptions[0].text;
        expect(shown("Site")).toBe("Hall");
        expect(shown("Floor")).toBe("Floor 0");
        expect(space().value).toBe("100");
        expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
        inMap("Accept");
        expect(screen.queryByTestId("map")).toBeNull();
        await save("Save");
        expect(http.patch.mock.calls[0][1]).not.toHaveProperty("spaceId");
    });
    it("takes the asset to the middle of the space chosen, when it is accepted", async () => {
        show(edit);
        locate();
        fireEvent.change(space(), { target: { value: "101" } });
        inMap("Cancel");
        expect(screen.getByText("Hall · Floor 0 · Lab")).toBeInTheDocument();
        locate();
        expect(space().value).toBe("100");
        fireEvent.change(space(), { target: { value: "101" } });
        inMap("Accept");
        expect(screen.getByText("Hall · Floor 0 · Store")).toBeInTheDocument();
        await save("Save");
        const body = http.patch.mock.calls[0][1];
        expect(body).toMatchObject({ floorId: "10", spaceId: "101" });
        expect(body.longitude).toBeCloseTo(6);
    });
    it("changes the space when it is dragged, and refuses what the group does not have", async () => {
        show(edit);
        locate();
        act(() => void expect(drop({ latitude: 5, longitude: 7 })).toBe(true));
        expect(space().value).toBe("101");
        act(() => void expect(drop({ latitude: 5, longitude: 9 })).toBe(false));
        expect(screen.getByRole("alert").textContent).toContain("does not have that place");
        expect(space().value).toBe("101");
    });
    it("Escape closes the map and not the form", () => {
        const onCancel = vi.fn();
        render(<GraphAssetForm mode={edit} onDone={vi.fn()} onCancel={onCancel} />);
        locate();
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(onCancel).not.toHaveBeenCalled();
    });
    it("a position written out of everything is of one fixed outside the sites", async () => {
        show(edit);
        fireEvent.change(screen.getByLabelText("Longitude"), { target: { value: "50" } });
        expect(screen.getByText("Out of the places of the group")).toBeInTheDocument();
        locate();
        expect(space().value).toBe("out");
        inMap("Accept");
        await save("Save");
        expect(screen.getByRole("alert").textContent).toContain("Fixed outside site");
        expect(http.patch).not.toHaveBeenCalled();
        type("outside");
        expect(screen.queryByRole("button", { name: "Geolocate asset" })).toBeNull();
        await save("Save");
        expect(http.patch.mock.calls[0][1]).toMatchObject({ geolocationMode: "static", longitude: 50, floorId: null, spaceId: null });
    });
    it("one fixed outside the sites needs a position out of them", async () => {
        show({ type: "create", groupId: "7", parent: null, rootAsset: null });
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Turbine" } });
        type("outside");
        await save("Create");
        expect(screen.getByRole("alert").textContent).toContain("Write its latitude");
        fireEvent.change(screen.getByLabelText("Latitude"), { target: { value: "5" } });
        fireEvent.change(screen.getByLabelText("Longitude"), { target: { value: "2" } });
        await save("Create");
        expect(screen.getByRole("alert").textContent).toContain("Fixed in site");
        fireEvent.change(screen.getByLabelText("Longitude"), { target: { value: "-15" } });
        await save("Create");
        expect(http.post.mock.calls[0][1]).toMatchObject({ geolocationMode: "static", latitude: 5, longitude: -15, floorId: null, spaceId: null });
    });
    it("says that an asset is outside the sites, and takes it to the first place of the group", async () => {
        const pump = tables.assets[0] as object;
        tables.assets = [{ ...pump, longitude: 50, floorId: null, spaceId: null }];
        try {
            show(edit);
            expect((screen.getByLabelText("Geolocation type") as HTMLSelectElement).value).toBe("outside");
            type("site");
            expect(screen.getByText("Hall · Floor 0 · Lab")).toBeInTheDocument();
            await save("Save");
            const body = http.patch.mock.calls[0][1];
            expect(body).toMatchObject({ geolocationMode: "static", floorId: "10", spaceId: "100" });
            expect(body.longitude).toBeCloseTo(2);
        } finally {
            tables.assets = [pump];
        }
    });
    it("goes back to its place when outside the sites was chosen by mistake", async () => {
        show(edit);
        type("outside");
        expect((screen.getByLabelText("Longitude") as HTMLInputElement).value).toBe("");
        type("site");
        expect((screen.getByLabelText("Longitude") as HTMLInputElement).value).toBe("2");
        await save("Save");
        expect(http.patch.mock.calls[0][1]).not.toHaveProperty("spaceId");
    });
    it("one that moves may start out of the places of the group, written and not on the map", async () => {
        show(edit);
        type("dynamic");
        fireEvent.change(screen.getByLabelText("Longitude"), { target: { value: "50" } });
        expect(screen.queryByText("Out of the places of the group")).toBeNull();
        expect(screen.getByText("It starts out of the places of the group")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Geolocate asset" })).toBeNull();
        await save("Save");
        expect(http.patch.mock.calls[0][1]).toMatchObject({ geolocationMode: "dynamic", longitude: 50, floorId: null, spaceId: null });
    });
    it("a new one that moves starts in the usual place, also after choosing outside the sites, and closes the map", async () => {
        show({ type: "create", groupId: "7", parent: null, rootAsset: null });
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Van" } });
        locate();
        type("outside");
        expect(screen.queryByTestId("map")).toBeNull();
        type("dynamic");
        expect(screen.getByText("It starts in Hall · Floor 0 · Lab")).toBeInTheDocument();
        await save("Create");
        expect(http.post.mock.calls[0][1]).toMatchObject({ geolocationMode: "dynamic", floorId: "10", spaceId: "100" });
    });
    it("a new asset starts in the first space of the group, and a subasset where its root asset is", async () => {
        const view = show({ type: "create", groupId: "7", parent: null, rootAsset: null });
        expect(screen.getByText("Hall · Floor 0 · Lab")).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New" } });
        await save("Create");
        expect(http.post.mock.calls[0][1]).toMatchObject({ floorId: "10", spaceId: "100", longitude: 0, latitude: 0 });
        view.unmount();
        const root = { nodeUid: "n", kind: "asset", name: "Pump", assetId: "3", longitude: 2, latitude: 5 };
        show({ type: "create", groupId: "7", parent: root, rootAsset: root } as unknown as AssetFormMode);
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Valve" } });
        await save("Create");
        expect(http.post.mock.calls[1][1]).not.toHaveProperty("spaceId");
    });
    it("a new asset accepted where it is seen keeps that position, and sees the others", async () => {
        show({ type: "create", groupId: "7", parent: null, rootAsset: null });
        locate();
        expect(others.map((l) => l.map((a) => a.description))).toEqual([["Pump"]]);
        inMap("Accept");
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New" } });
        await save("Create");
        const body = http.post.mock.calls[0][1];
        expect(body).toMatchObject({ floorId: "10", spaceId: "100" });
        expect(body.longitude).toBeCloseTo(2);
    });
});

describe("an asset from a file", () => {
    const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path d="M0 0h9v9z"/></svg>';
    const file = {
        format: "osi4iot-asset",
        version: 1,
        asset: { description: "Boiler", iconSvgString: icon, nature: "physical", geolocationMode: "dynamic", iconRadio: 0.5, iconSizeFactor: 2 },
        structure: { topicsRef: [{}], sensorsRef: [{}, {}] },
        twin: { description: "Boiler" },
        files: [{ path: "viewerImages/a.png", size: 1 }],
    };
    const choose = async (zip: Blob) => {
        fireEvent.change(screen.getByLabelText("Asset settings"), { target: { value: "file" } });
        fireEvent.change(screen.getByLabelText("File of the asset"), { target: { files: [Object.assign(zip, { name: "boiler.zip" })] } });
    };
    it("fills the form with it, and sends it with what was changed and then the files of its twin", async () => {
        const { zip } = await buildAssetZip({ getAsset: async () => file, getPart: async () => new Blob(["x"]) });
        show({ type: "create", groupId: "7", parent: null, rootAsset: null });
        await choose(zip);
        await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Boiler"));
        expect(screen.getByText("It has: 1 topic · 2 sensors · digital twin with 1 file.")).toBeInTheDocument();
        expect(screen.getByLabelText("Icon ratio (m)")).toHaveValue("0.5");
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Boiler 2" } });
        http.post.mockResolvedValue({ data: { message: "ok", assetId: "12", digitalTwinId: "5", withFiles: true } });
        await save("Create");
        expect(http.post.mock.calls[0][1]).toMatchObject({ description: "Boiler 2", iconSvgString: icon, geolocationMode: "dynamic", iconSizeFactor: 2, file });
        expect(upload.mock.calls[0].slice(0, 2)).toEqual(["7", { id: "12", name: "Boiler 2" }]);
    });
    it("asks for the file, and says what is wrong in it", async () => {
        show({ type: "create", groupId: "7", parent: null, rootAsset: null });
        fireEvent.change(screen.getByLabelText("Asset settings"), { target: { value: "file" } });
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "X" } });
        await save("Create");
        expect(screen.getByRole("alert").textContent).toBe("Choose its file");
        await choose(new Blob(["nope"]));
        await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("boiler.zip"));
        expect(http.post).not.toHaveBeenCalled();
    });
    it("is not for a subasset nor when an asset is edited", () => {
        show(edit).unmount();
        const root = { nodeUid: "n", kind: "asset", name: "Pump", assetId: "3" };
        show({ type: "create", groupId: "7", parent: root, rootAsset: root } as unknown as AssetFormMode);
        expect(screen.queryByLabelText("Asset settings")).toBeNull();
    });
});

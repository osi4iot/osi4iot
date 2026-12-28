import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = { get: vi.fn(), post: vi.fn(), patch: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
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
    groupsManaged: [{ id: 7, orgId: 1, floorNumber: 0, featureIndex: 1 }],
    orgsOfGroupsManaged: [{ id: 1, buildingId: 1 }],
    buildings: [{ id: 1, name: "Hall", kind: "building", geoJsonData: plan }],
    floors: [{ id: 10, buildingId: 1, floorNumber: 0, name: null, geoJsonData: plan }],
    spaces: [
        { id: 100, floorId: 10, buildingId: 1, featureIndex: 1, name: "Lab", geometry: box(0, 4) },
        { id: 101, floorId: 10, buildingId: 1, featureIndex: 2, name: "Store", geometry: box(4, 8) },
    ],
    groupPlaces: [{ groupId: 7, siteIds: [1], mode: "restricted", places: [{ spaceId: 100 }, { spaceId: 101 }] }],
    assets: [{ id: 3, groupId: 7, orgId: 1, description: "Pump", assetTypeId: null, longitude: 2, latitude: 5, floorId: 10, spaceId: 100, iconRadio: 1, iconSizeFactor: 1, nature: "physical" }],
};
vi.mock("../../../state", () => ({ useTable: (n: string) => tables[n] ?? [], reloadTable: vi.fn() }));

import GraphAssetForm, { AssetFormMode } from "./GraphAssetForm";

const edit = { type: "edit", groupId: 7, node: { nodeUid: "n", kind: "asset", name: "Pump", assetId: 3 } } as unknown as AssetFormMode;
const show = (mode: AssetFormMode) => render(<GraphAssetForm mode={mode} onDone={vi.fn()} onCancel={vi.fn()} />);
const save = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const locate = () => press("Geolocate asset");
// the map has its own Cancel
const inMap = (name: string) => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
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
        expect(body).toMatchObject({ floorId: 10, spaceId: 101 });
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
    it("a position written out of everything leaves it without a place", async () => {
        show(edit);
        fireEvent.change(screen.getByLabelText("Longitude"), { target: { value: "50" } });
        expect(screen.getByText("Out of the places of the group")).toBeInTheDocument();
        locate();
        expect(space().value).toBe("out");
        inMap("Accept");
        await save("Save");
        expect(http.patch.mock.calls[0][1]).toMatchObject({ longitude: 50, floorId: null, spaceId: null });
    });
    it("a new asset starts in the first space of the group, and a subasset where its root asset is", async () => {
        const view = show({ type: "create", groupId: 7, parent: null, rootAsset: null });
        expect(screen.getByText("Hall · Floor 0 · Lab")).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New" } });
        await save("Create");
        expect(http.post.mock.calls[0][1]).toMatchObject({ floorId: 10, spaceId: 100, longitude: 0, latitude: 0 });
        view.unmount();
        const root = { nodeUid: "n", kind: "asset", name: "Pump", assetId: 3, longitude: 2, latitude: 5 };
        show({ type: "create", groupId: 7, parent: root, rootAsset: root } as unknown as AssetFormMode);
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Valve" } });
        await save("Create");
        expect(http.post.mock.calls[1][1]).not.toHaveProperty("spaceId");
    });
    it("a new asset accepted where it is seen keeps that position, and sees the others", async () => {
        show({ type: "create", groupId: 7, parent: null, rootAsset: null });
        locate();
        expect(others.map((l) => l.map((a) => a.description))).toEqual([["Pump"]]);
        inMap("Accept");
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New" } });
        await save("Create");
        const body = http.post.mock.calls[0][1];
        expect(body).toMatchObject({ floorId: 10, spaceId: 100 });
        expect(body.longitude).toBeCloseTo(2);
    });
});

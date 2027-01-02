import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => ({ get }) }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn() }));
vi.mock("../Geolocation/useAssetStates", () => ({ default: () => undefined }));
const info = vi.fn();
vi.mock("react-toastify", () => ({ toast: { info: (...a: unknown[]) => info(...a) } }));
vi.mock("@xyflow/react", () => ({
    ReactFlow: (props: { nodes: { id: string; data: { label: ReactNode } }[]; onNodeClick: (e: unknown, n: { id: string }) => void }) => (
        <div data-testid="flow">
            {props.nodes.map((n) => (
                <div key={n.id} onClick={(e) => props.onNodeClick(e, n)}>
                    {n.data.label}
                </div>
            ))}
        </div>
    ),
    Background: () => null,
    Controls: () => null,
}));

import { useUiStore } from "../../../state/uiStore";
import { fittedViewport } from "../GroupAdminOptions/assetGraphView";
import HomeAssetsGraph from "./HomeAssetsGraph";

const node = (nodeUid: string, kind: string, name: string, more: object = {}) => ({ nodeUid, kind, name, props: {}, parentUid: null, position: 0, ...more });
const graphs: Record<number, unknown> = {
    7: {
        groupId: "7",
        nodes: [
            node("f1", "folder", "Cooling"),
            node("f2", "folder", "Empty folder", { position: 1 }),
            node("a1", "asset", "Chiller", { assetId: "1", parentUid: "f1", digitalTwinIds: ["5"] }),
            node("a2", "asset", "Pump", { assetId: "2", parentUid: "a1", isSubasset: true }),
            node("d1", "device", "PLC", { parentUid: "a1", position: 1 }),
            node("t1", "topic", "dev2pdb_1", { parentUid: "d1" }),
            node("s1", "sensor", "Flow rate", { parentUid: "t1" }),
        ],
        edges: [],
    },
    8: { groupId: "8", nodes: [node("b1", "asset", "Course topic", { assetId: "3", nature: "conceptual" })], edges: [] },
};
const assets = [
    { id: "1", groupId: "7", description: "Chiller", nature: "physical", floorId: "10", spaceId: "100", geolocationMode: "static" },
    { id: "2", groupId: "7", description: "Pump", nature: "physical", parentAssetId: "1" },
    { id: "3", groupId: "8", description: "Course topic", nature: "conceptual" },
];
const onOpen = vi.fn();
const show = (groups: object[], more: object = {}) =>
    render(
        <HomeAssetsGraph
            {...({
                groups,
                assets,
                sites: [{ id: "1", kind: "building", name: "Building C1" }],
                floors: [{ id: "10", buildingId: "1", floorNumber: 0, name: null }],
                spaces: [{ id: "100", floorId: "10", name: "Space 29" }],
                onOpen,
                digitalTwinsState: [],
                sensorsState: [{ orgId: "1", groupId: "7", assetId: "2", sensorId: "9", state: "alerting" }],
                setDigitalTwinsState: vi.fn(),
                setSensorsState: vi.fn(),
                ...more,
            } as any)}
        />,
    );
const both = [
    { id: "7", name: "Building" },
    { id: "8", name: "Classes" },
];

describe("Home → Assets graph", () => {
    beforeEach(() => {
        useUiStore.getState().reset();
        onOpen.mockReset().mockReturnValue(true);
        info.mockReset();
        get.mockReset().mockImplementation((url: string) => Promise.resolve({ data: graphs[Number(url.split("/").pop())] }));
    });

    it("shows groups, folders, places, assets and subassets, and nothing else", async () => {
        show(both);
        await screen.findByText("Building");
        // all open from the start
        for (const name of ["Classes", "Course topic", "Cooling", "Building C1", "Floor 0", "Space 29", "Chiller", "Pump"]) expect(screen.getByText(name)).toBeInTheDocument();
        for (const name of ["PLC", "dev2pdb_1", "Flow rate", "Empty folder"]) expect(screen.queryByText(name)).not.toBeInTheDocument();
    });

    it("opens the digital twin of an asset, and that of its root asset from a subasset", async () => {
        show(both);
        // a folder or a place closes and opens with a click
        fireEvent.click(await screen.findByText("Cooling"));
        expect(screen.queryByText("Chiller")).not.toBeInTheDocument();
        fireEvent.click(screen.getByText("Cooling"));
        expect(onOpen).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText("Chiller"));
        expect(onOpen).toHaveBeenLastCalledWith(assets[0]);
        fireEvent.click(screen.getByText("Pump"));
        expect(onOpen).toHaveBeenCalledTimes(2);
        expect(onOpen).toHaveBeenLastCalledWith(assets[0]);
    });

    it("says so when the digital twin is not made yet", async () => {
        onOpen.mockReturnValue(false);
        show([both[1]]);
        fireEvent.click(await screen.findByText("Course topic"));
        expect(info).toHaveBeenCalledWith(expect.stringContaining("Course topic"));
    });

    it("without the level of the group when there is only one; the tree tells an alarm in a closed node", async () => {
        show([both[0]]);
        fireEvent.click(await screen.findByRole("button", { name: "Tree" }));
        expect(screen.getAllByRole("treeitem")).toHaveLength(6);
        fireEvent.click(screen.getByText("Cooling"));
        expect(screen.getAllByRole("treeitem")).toHaveLength(1);
        expect(screen.getByRole("treeitem")).toHaveTextContent("Cooling");
        // (and how many assets it holds)
        expect(screen.getByRole("treeitem")).toHaveTextContent("CoolingAlerting2");
        fireEvent.change(screen.getByLabelText("Search the assets"), { target: { value: "space 29" } });
        expect(screen.getAllByRole("treeitem").map((r) => r.querySelector(".name")?.textContent)).toEqual(["Cooling", "Building C1", "Floor 0", "Space 29", "Chiller", "Pump"]);
    });

    it("keeps what was closed when it is opened again, and Collapse all and Expand all change it all", async () => {
        const first = show(both);
        fireEvent.click(await screen.findByText("Cooling"));
        first.unmount();
        show(both);
        await screen.findByText("Cooling");
        expect(screen.queryByText("Chiller")).not.toBeInTheDocument();
        expect(screen.getByText("Course topic")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
        expect(screen.getByText("Pump")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
        expect(screen.queryByText("Cooling")).not.toBeInTheDocument();
        expect(screen.getByText("Building")).toBeInTheDocument();
    });

    it("fits the graph in its place, and a large one is seen from its first nodes at a size that is read", () => {
        const small = fittedViewport([{ x: 0, y: 0 }], 1000, 600);
        expect(small.zoom).toBe(1);
        expect(small.y).toBeGreaterThan(200);
        const large = fittedViewport([{ x: 0, y: -100 }, { x: 300, y: 9000 }], 1000, 600);
        expect(large.zoom).toBe(0.5);
        // the top of the first node, just under the edge
        expect(-100 * large.zoom + large.y).toBe(24);
    });

    it("shows the other groups when one cannot be read", async () => {
        get.mockImplementation((url: string) => (url.endsWith("/8") ? Promise.reject(new Error("no")) : Promise.resolve({ data: graphs[7] })));
        show(both);
        expect(await screen.findByText(/could not be read: Classes/)).toBeInTheDocument();
        await waitFor(() => expect(screen.getByText("Cooling")).toBeInTheDocument());
    });
});

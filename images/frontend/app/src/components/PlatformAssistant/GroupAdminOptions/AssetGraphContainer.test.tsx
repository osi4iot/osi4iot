import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const put = vi.fn();
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => ({ get, post, patch, put, delete: vi.fn() }) }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn() }));
vi.mock("../DigitalTwin3DViewer/Utils/customHooks", () => ({ useNatsConnection: () => ({ natsClient: null }) }));
let role = "Admin";
vi.mock("../../../state", () => ({ useTable: () => [{ id: 7, name: "Taxis", acronym: "TX", groupUid: "g7", roleInGroup: role }], reloadTable: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@xyflow/react", () => ({ ReactFlow: () => null, Background: () => null, Controls: () => null }));

import AssetGraphContainer from "./AssetGraphContainer";

const graph = {
    groupId: 7,
    nodes: [
        { nodeUid: "nd_company01", kind: "asset", name: "Taxi company", props: {}, parentUid: null, position: 0, digitalTwinIds: [1] },
        { nodeUid: "nd_north0001", kind: "folder", name: "North", props: {}, parentUid: "nd_company01", position: 0 },
        { nodeUid: "nd_taxi00001", kind: "asset", name: "Taxi 0123", props: {}, parentUid: "nd_north0001", position: 0, isSubasset: true },
        {
            nodeUid: "nd_device001",
            kind: "device",
            name: "Taxi company · device",
            props: {},
            parentUid: "nd_company01",
            position: 1,
            deviceUid: "dv1",
            deviceHasCredentials: false,
            deviceDisabled: false,
        },
    ],
    edges: [],
};

describe("Group admin → Asset graph", () => {
    beforeEach(() => {
        get.mockReset().mockResolvedValue({ data: graph });
        post.mockReset();
        patch.mockReset();
        role = "Admin";
    });

    it("shows the tree of the group and the details of a node", async () => {
        render(<AssetGraphContainer />);
        expect(await screen.findByText("Taxi 0123")).toBeInTheDocument();
        expect(get).toHaveBeenCalledWith(expect.stringMatching(/\/admin_api\/asset_graph\/7$/), expect.anything());
        expect(screen.getByText("subasset")).toBeInTheDocument();
        fireEvent.click(screen.getByText("North"));
        expect(screen.getByRole("button", { name: /Rename/ })).toBeInTheDocument();
        expect(screen.getByText(/1 assets|2 assets/)).toBeInTheDocument();
    });

    it("creates a folder in the node chosen and shows the graph it answers", async () => {
        post.mockResolvedValue({
            data: {
                nodeUid: "nd_south0001",
                graph: { ...graph, nodes: [...graph.nodes, { nodeUid: "nd_south0001", kind: "folder", name: "South", props: {}, parentUid: "nd_company01", position: 1 }] },
            },
        });
        vi.spyOn(window, "prompt").mockReturnValue("South");
        render(<AssetGraphContainer />);
        fireEvent.click(await screen.findByText("Taxi company"));
        fireEvent.click(screen.getByRole("button", { name: /^New folder/ }));
        await waitFor(() => expect(screen.getAllByText("South").length).toBeGreaterThan(0));
        expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/folder$/), { parentNodeUid: "nd_company01", name: "South" }, expect.anything());
    });

    it("creates a folder of the group, at the top", async () => {
        post.mockResolvedValue({ data: { nodeUid: "nd_course01", graph } });
        vi.spyOn(window, "prompt").mockReturnValue("Structures II");
        render(<AssetGraphContainer />);
        fireEvent.click(await screen.findByRole("button", { name: /New group folder/ }));
        await waitFor(() =>
            expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/folder$/), { parentNodeUid: null, name: "Structures II" }, expect.anything()),
        );
    });

    it("gives a device a password and shows it once; disables it", async () => {
        post.mockResolvedValue({ data: { username: "dev_dv1", password: "s3cret-pass" } });
        patch.mockResolvedValue({ data: graph });
        vi.spyOn(window, "confirm").mockReturnValue(true);
        render(<AssetGraphContainer />);
        fireEvent.click(await screen.findByText("Taxi company · device"));
        expect(screen.getByText("dev_dv1")).toBeInTheDocument();
        expect(screen.getByText(/None yet/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /Give a password/ }));
        const dialog = await screen.findByRole("dialog", { name: "Credentials of the device" });
        expect(dialog).toHaveTextContent("s3cret-pass");
        expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/device\/nd_device001\/password$/), {}, expect.anything());
        fireEvent.click(screen.getByRole("button", { name: "Done" }));
        expect(screen.queryByText("s3cret-pass")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /Disable/ }));
        await waitFor(() =>
            expect(patch).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/device\/nd_device001$/), { isDisabled: true }, expect.anything()),
        );
    });

    it("changes the asset a sensor measures to another of its tree", async () => {
        const withSensor = {
            ...graph,
            nodes: [
                ...graph.nodes,
                { nodeUid: "nd_topic0001", kind: "topic", name: "dev2pdb_1", props: {}, parentUid: "nd_device001", position: 0, topicType: "dev2pdb" },
                { nodeUid: "nd_sensor001", kind: "sensor", name: "Load", props: {}, parentUid: "nd_topic0001", position: 0 },
            ],
            edges: [{ parentUid: "nd_company01", childUid: "nd_sensor001", relation: "measures", position: 0 }],
        };
        get.mockResolvedValue({ data: withSensor });
        put.mockResolvedValue({ data: withSensor });
        render(<AssetGraphContainer />);
        fireEvent.click(await screen.findByText("Load"));
        const select = screen.getByLabelText("Asset the sensor measures") as HTMLSelectElement;
        expect(select.value).toBe("nd_company01");
        expect([...select.options].map((o) => o.text)).toEqual(["Taxi company", "Taxi 0123 (subasset)"]);
        fireEvent.change(select, { target: { value: "nd_taxi00001" } });
        await waitFor(() =>
            expect(put).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/measures\/nd_sensor001$/), { assetNodeUid: "nd_taxi00001" }, expect.anything()),
        );
    });

    it("saves an asset as a template of the organization", async () => {
        const withIds = { ...graph, nodes: graph.nodes.map((n) => (n.nodeUid === "nd_company01" ? { ...n, assetId: 42 } : n)) };
        get.mockResolvedValue({ data: withIds });
        post.mockResolvedValue({ data: { message: "saved", id: 3 } });
        vi.spyOn(window, "prompt").mockReturnValue("Taxi company model");
        render(<AssetGraphContainer />);
        fireEvent.click(await screen.findByText("Taxi company"));
        fireEvent.click(screen.getByText("Save as template"));
        await waitFor(() =>
            expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_type_from_asset\/7\/42$/), { type: "Taxi company model" }, expect.anything()),
        );
    });

    it("creates a device under an asset", async () => {
        post.mockResolvedValue({ data: { nodeUid: "nd_device002", graph } });
        vi.spyOn(window, "prompt").mockReturnValue("Tablet");
        render(<AssetGraphContainer />);
        fireEvent.click(await screen.findByText("Taxi 0123"));
        fireEvent.click(screen.getByRole("button", { name: /New device/ }));
        await waitFor(() =>
            expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/device$/), { assetNodeUid: "nd_taxi00001", name: "Tablet" }, expect.anything()),
        );
    });

    it("lets a viewer look but not change", async () => {
        role = "Viewer";
        render(<AssetGraphContainer />);
        fireEvent.click(await screen.findByText("North"));
        expect(screen.queryByRole("button", { name: /Rename/ })).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Colour of the node")).not.toBeInTheDocument();
        expect(screen.getByText(/Only the group's administrators/)).toBeInTheDocument();
    });
});

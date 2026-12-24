import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => ({ get, post, patch: vi.fn(), delete: vi.fn() }) }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn() }));
vi.mock("../DigitalTwin3DViewer/Utils/customHooks", () => ({ useNatsConnection: () => ({ natsClient: null }) }));
let role = "Admin";
vi.mock("../../../state", () => ({ useTable: () => [{ id: 7, name: "Taxis", acronym: "TX", groupUid: "g7", roleInGroup: role }] }));
vi.mock("@xyflow/react", () => ({ ReactFlow: () => null, Background: () => null, Controls: () => null }));

import AssetGraphContainer from "./AssetGraphContainer";

const graph = {
    groupId: 7,
    nodes: [
        { nodeUid: "nd_company01", kind: "asset", name: "Taxi company", props: {}, parentUid: null, position: 0, digitalTwinIds: [1] },
        { nodeUid: "nd_north0001", kind: "folder", name: "North", props: {}, parentUid: "nd_company01", position: 0 },
        { nodeUid: "nd_taxi00001", kind: "asset", name: "Taxi 0123", props: {}, parentUid: "nd_north0001", position: 0, isSubasset: true },
    ],
    edges: [],
};

describe("Group admin → Asset graph", () => {
    beforeEach(() => {
        get.mockReset().mockResolvedValue({ data: graph });
        post.mockReset();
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

    it("lets a viewer look but not change", async () => {
        role = "Viewer";
        render(<AssetGraphContainer />);
        fireEvent.click(await screen.findByText("North"));
        expect(screen.queryByRole("button", { name: /Rename/ })).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Colour of the node")).not.toBeInTheDocument();
        expect(screen.getByText(/Only the group's administrators/)).toBeInTheDocument();
    });
});

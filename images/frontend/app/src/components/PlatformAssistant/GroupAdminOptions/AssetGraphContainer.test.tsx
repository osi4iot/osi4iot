import type { ReactNode } from "react";
import { configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// the names of the root nodes are also in the selector of the root
configure({ defaultIgnore: "script, style, option" });

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => ({ get, post, patch, put, delete: del }) }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn() }));
vi.mock("../DigitalTwin3DViewer/Utils/customHooks", () => ({ useNatsConnection: () => ({ natsClient: null }) }));
let role = "Admin";
const tables: Record<string, unknown[]> = {
    assets: [],
    digitalTwins: [],
    sensors: [{ id: "55", sensorUid: "sn1", assetId: "42", sensorRef: "sensor_1", description: "Speed", groupId: "7" }],
    topics: [{ id: "31", topicUid: "tp1", topicType: "dev2pdb", description: "Speed", natsAccessControl: "Pub & Sub", messageSchema: "{}" }],
};
vi.mock("../../../state", () => ({
    useTable: (name: string) => (name === "groupsManaged" ? [{ id: "7", orgId: "1", name: "Taxis", acronym: "TX", groupUid: "g7", roleInGroup: role }] : (tables[name] ?? [])),
    reloadTable: vi.fn(),
}));
const navigate = vi.fn();
vi.mock("react-router", () => ({ useNavigate: () => navigate }));
const requestOpenTwin = vi.fn();
vi.mock("./openTwinRequest", () => ({ requestOpenTwin: (...a: unknown[]) => requestOpenTwin(...a) }));
const downloadAsset = vi.fn();
vi.mock("./assetFileTransfer", () => ({ downloadAsset: (...a: unknown[]) => downloadAsset(...a), uploadTwinOfFile: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@xyflow/react", () => ({ ReactFlow: (props: { nodes: { id: string; data: { label: ReactNode } }[]; edges: { id: string }[] }) => (
        <div>
            <div data-testid="flow">{[...props.nodes, ...props.edges].map((x) => x.id).join(" ")}</div>
            {props.nodes.map((n) => (
                <div key={n.id}>{n.data.label}</div>
            ))}
        </div>
    ), Background: () => null, Controls: () => null }));

import AssetGraphContainer from "./AssetGraphContainer";

// the name form of the side panel: writes the name and sends it
const giveName = (form: string, name: string, submit: string) => {
    const box = screen.getByRole("form", { name: form });
    const input = box.querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: submit }));
};

// the page opens in its graph
const openTree = () => {
    const page = render(<AssetGraphContainer />);
    fireEvent.click(screen.getByRole("button", { name: "Tree" }));
    return page;
};

// the tree starts with its nodes closed
const expandAll = async () => {
    await screen.findByText("Taxi company");
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
};

const graph = {
    groupId: "7",
    nodes: [
        { nodeUid: "nd_company01", kind: "asset", name: "Taxi company", props: {}, parentUid: null, position: 0, digitalTwinIds: ["1"] },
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

describe("Group admin → Assets management", () => {
    beforeEach(() => {
        get.mockReset().mockResolvedValue({ data: graph });
        post.mockReset();
        patch.mockReset();
        del.mockReset();
        role = "Admin";
    });

    it("opens in the graph", async () => {
        render(<AssetGraphContainer />);
        expect((await screen.findByTestId("flow")).textContent).toContain("nd_company01");
        expect(screen.getByRole("button", { name: "Graph" })).toHaveAttribute("aria-pressed", "true");
        expect(screen.queryByRole("treeitem")).not.toBeInTheDocument();
    });

    it("copies the whole name of a topic, for MQTT and for NATS", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
        const topic = { nodeUid: "nd_topic0001", kind: "topic", name: "Speed", props: {}, parentUid: "nd_device001", position: 0, topicUid: "v5dmx6", topicType: "dev2pdb", topicRef: "dev2pdb_1" };
        get.mockResolvedValue({ data: { ...graph, nodes: [...graph.nodes, topic] } });
        openTree();
        await expandAll();
        fireEvent.click(screen.getByText("Speed"));
        fireEvent.click(screen.getByRole("button", { name: "Copy the MQTT topic" }));
        await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("dev2pdb/Group_g7/Topic_v5dmx6"));
        fireEvent.click(screen.getByRole("button", { name: "Copy the NATS subject" }));
        await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("dev2pdb.Group_g7.Topic_v5dmx6"));
    });

    it("shows the tree of the group and the details of a node", async () => {
        openTree();
        await expandAll();
        expect(await screen.findByText("Taxi 0123")).toBeInTheDocument();
        expect(get).toHaveBeenCalledWith(expect.stringMatching(/\/admin_api\/asset_graph\/7$/), expect.anything());
        expect(screen.getByText("subasset")).toBeInTheDocument();
        fireEvent.click(screen.getByText("North"));
        expect(screen.getByRole("button", { name: /Rename/ })).toBeInTheDocument();
        expect(screen.getByText(/1 assets|2 assets/)).toBeInTheDocument();
    });

    it("starts closed, opens by hand and shows a node just made", async () => {
        const west = { nodeUid: "nd_west00001", kind: "folder", name: "West", props: {}, parentUid: "nd_north0001", position: 1 };
        post.mockResolvedValue({ data: { nodeUid: west.nodeUid, graph: { ...graph, nodes: [...graph.nodes, west] } } });
        openTree();
        const company = (await screen.findByText("Taxi company")).closest('[role="treeitem"]') as HTMLElement;
        expect(screen.getAllByRole("treeitem")).toHaveLength(1);
        expect(company).toHaveAttribute("aria-expanded", "false");
        fireEvent.doubleClick(company);
        expect(screen.getByText("North")).toBeInTheDocument();
        expect(screen.queryByText("Taxi 0123")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Make or do in North" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /New folder/ }));
        giveName("New folder in North", "West", "Create");
        await waitFor(() => expect(screen.getAllByText("West").length).toBeGreaterThan(1));
        expect(screen.getByText("Taxi 0123")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
        expect(screen.getAllByRole("treeitem")).toHaveLength(1);
        fireEvent.change(screen.getByLabelText("Search the graph"), { target: { value: "0123" } });
        expect(screen.getAllByRole("treeitem")).toHaveLength(3);
    });

    it("opens and closes a branch with Shift + click on its arrow, and with its menu", async () => {
        const other = [
            { nodeUid: "nd_other0001", kind: "asset", name: "Other company", props: {}, parentUid: null, position: 1 },
            { nodeUid: "nd_south0001", kind: "folder", name: "South", props: {}, parentUid: "nd_other0001", position: 0 },
        ];
        get.mockResolvedValue({ data: { ...graph, nodes: [...graph.nodes, ...other] } });
        openTree();
        const arrow = () => screen.getAllByText("Taxi company")[0].closest('[role="treeitem"]')!.querySelector(".toggle")!;
        await screen.findByText("Taxi company");
        fireEvent.click(arrow(), { shiftKey: true });
        expect(screen.getByText("Taxi 0123")).toBeInTheDocument();
        // only that branch
        expect(screen.queryByText("South")).not.toBeInTheDocument();
        fireEvent.click(arrow(), { shiftKey: true });
        expect(screen.getAllByRole("treeitem")).toHaveLength(2);
        // all of it was closed: a click opens one level
        fireEvent.click(arrow());
        expect(screen.getByText("North")).toBeInTheDocument();
        expect(screen.queryByText("Taxi 0123")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Make or do in Taxi company" }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Expand all below" }));
        expect(screen.getByText("Taxi 0123")).toBeInTheDocument();
        fireEvent.contextMenu(screen.getAllByText("Taxi company")[0]);
        expect(screen.getByRole("menuitem", { name: "Expand all below" })).toBeDisabled();
        fireEvent.click(screen.getByRole("menuitem", { name: "Collapse all below" }));
        expect(screen.getAllByRole("treeitem")).toHaveLength(2);
    });

    describe("with places", () => {
        beforeEach(() => {
            tables.assets = [{ id: "41", floorId: "10", spaceId: "100", nature: "physical", context: "asset", geolocationMode: "static" }];
            tables.buildings = [{ id: "1", kind: "building", name: "Building C1" }];
            tables.floors = [{ id: "10", buildingId: "1", floorNumber: 0, name: null }];
            tables.spaces = [{ id: "100", floorId: "10", name: "Space 29" }];
            const nodes = [
                { nodeUid: "nd_folder001", kind: "folder", name: "Labs", props: {}, parentUid: null, position: 0 },
                { nodeUid: "nd_table0001", kind: "asset", name: "Shaking table", props: {}, parentUid: "nd_folder001", position: 0, assetId: "41", nature: "physical" },
                { nodeUid: "nd_other0001", kind: "folder", name: "Workshop", props: {}, parentUid: null, position: 1 },
            ];
            get.mockResolvedValue({ data: { groupId: "7", nodes, edges: [] } });
        });
        afterEach(() => {
            tables.assets = [];
            tables.buildings = tables.floors = tables.spaces = [];
        });
        const names = () => screen.getAllByRole("treeitem").map((r) => r.querySelector(".name")?.textContent);

        it("draws the site, floor and space of an asset in its folder; they are only opened and closed", async () => {
            openTree();
            await screen.findByText("Labs");
            fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
            expect(names()).toEqual(["Labs", "Building C1", "Floor 0", "Space 29", "Shaking table", "Workshop"]);
            // nothing can be made or deleted in a place
            fireEvent.contextMenu(screen.getByText("Space 29"));
            expect(screen.getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Expand all below", "Collapse all below"]);
            fireEvent.click(screen.getByText("Floor 0"));
            expect(names()).toEqual(["Labs", "Building C1", "Floor 0", "Workshop"]);
            fireEvent.click(screen.getByText("Floor 0"));
            fireEvent.click(screen.getByText("Shaking table"));
            const side = screen.getByLabelText("Details of the node");
            expect(side).toHaveTextContent("Building C1 · Floor 0 · Space 29");
            expect(side).toHaveTextContent("Labs");
            fireEvent.click(screen.getByLabelText("Places"));
            expect(names()).toEqual(["Labs", "Shaking table", "Workshop"]);
        });

        it("moves an asset to another folder and shows it in its place there; a place takes nothing", async () => {
            openTree();
            await screen.findByText("Labs");
            fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
            const row = (name: string) => screen.getByText(name).closest('[role="treeitem"]') as HTMLElement;
            const dataTransfer = { effectAllowed: "" };
            fireEvent.dragStart(row("Shaking table"), { dataTransfer });
            fireEvent.drop(row("Space 29"), { dataTransfer });
            expect(screen.getByRole("alert")).toHaveTextContent(/changed in its form/);
            expect(post).not.toHaveBeenCalled();
            const { nodes } = (await get.mock.results[0].value).data;
            const moved = { data: { groupId: "7", edges: [], nodes: nodes.map((n: { kind: string }) => (n.kind === "asset" ? { ...n, parentUid: "nd_other0001" } : n)) } };
            post.mockResolvedValue(moved);
            // (the graph is read again at each render: the mocked session is another one)
            get.mockResolvedValue(moved);
            fireEvent.dragStart(row("Shaking table"), { dataTransfer });
            fireEvent.drop(row("Workshop"), { dataTransfer });
            await waitFor(() => expect(names()).toEqual(["Labs", "Workshop", "Building C1", "Floor 0", "Space 29", "Shaking table"]));
        });

        it("moves all the assets of a place dragged onto a folder", async () => {
            const { data } = await get();
            const two = { ...data, nodes: [...data.nodes, { ...data.nodes[1], nodeUid: "nd_table0002", name: "Press", position: 1 }] };
            get.mockResolvedValue({ data: two });
            post.mockResolvedValue({ data: two });
            openTree();
            await screen.findByText("Labs");
            fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
            const row = (name: string) => screen.getByText(name).closest('[role="treeitem"]') as HTMLElement;
            const dataTransfer = { effectAllowed: "" };
            expect(row("Building C1")).toHaveAttribute("draggable", "true");
            // where they are already: nothing
            fireEvent.dragStart(row("Building C1"), { dataTransfer });
            fireEvent.drop(row("Labs"), { dataTransfer });
            expect(post).not.toHaveBeenCalled();
            fireEvent.dragStart(row("Building C1"), { dataTransfer });
            fireEvent.drop(row("Workshop"), { dataTransfer });
            await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
            expect(post.mock.calls.map((call) => call[1])).toEqual([
                { nodeUid: "nd_table0001", parentNodeUid: "nd_other0001" },
                { nodeUid: "nd_table0002", parentNodeUid: "nd_other0001" },
            ]);
        });
    });

    it("does the same with Shift in the graph view", async () => {
        openTree();
        await screen.findByText("Taxi company");
        fireEvent.click(screen.getByRole("button", { name: "Graph" }));
        fireEvent.click(await screen.findByRole("button", { name: "Open Taxi company" }), { shiftKey: true });
        expect(screen.getByTestId("flow").textContent).toContain("nd_taxi00001");
        fireEvent.click(screen.getByRole("button", { name: "Close Taxi company" }), { shiftKey: true });
        expect(screen.getByTestId("flow").textContent).toBe("nd_company01");
    });

    it("gives who is not an administrator a menu that only opens and closes", async () => {
        role = "Viewer";
        openTree();
        const company = (await screen.findByText("Taxi company")).closest('[role="treeitem"]')!;
        fireEvent.contextMenu(company);
        expect(screen.getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Expand all below", "Collapse all below"]);
        fireEvent.click(screen.getByRole("menuitem", { name: "Expand all below" }));
        // nothing to open in a node that holds nothing
        fireEvent.contextMenu(screen.getByText("Taxi 0123"));
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });

    it("creates a folder in the node chosen and shows the graph it answers", async () => {
        post.mockResolvedValue({
            data: {
                nodeUid: "nd_south0001",
                graph: { ...graph, nodes: [...graph.nodes, { nodeUid: "nd_south0001", kind: "folder", name: "South", props: {}, parentUid: "nd_company01", position: 1 }] },
            },
        });
        openTree();
        fireEvent.click(await screen.findByText("Taxi company"));
        fireEvent.click(screen.getByRole("button", { name: /^New folder/ }));
        giveName("New folder in Taxi company", "South", "Create");
        await waitFor(() => expect(screen.getAllByText("South").length).toBeGreaterThan(0));
        expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/folder$/), { parentNodeUid: "nd_company01", name: "South" }, expect.anything());
    });

    it("creates a folder of the group, at the top", async () => {
        post.mockResolvedValue({ data: { nodeUid: "nd_course01", graph } });
        openTree();
        fireEvent.click(await screen.findByRole("button", { name: /New group folder/ }));
        giveName("New folder of the group", "Structures II", "Create");
        await waitFor(() =>
            expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/folder$/), { parentNodeUid: null, name: "Structures II" }, expect.anything()),
        );
    });

    it("gives a device a password and shows it once; disables it", async () => {
        post.mockResolvedValue({ data: { username: "dev_dv1", password: "s3cret-pass" } });
        patch.mockResolvedValue({ data: graph });
        openTree();
        await expandAll();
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
        expect(screen.getByRole("form", { name: "Disable Taxi company · device?" })).toHaveTextContent(/will not be able to connect/);
        fireEvent.click(screen.getByRole("button", { name: "Disable" }));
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
        openTree();
        await expandAll();
        fireEvent.click(await screen.findByText("Load"));
        const select = screen.getByLabelText("Asset the sensor measures") as HTMLSelectElement;
        expect(select.value).toBe("nd_company01");
        expect([...select.options].map((o) => o.text)).toEqual(["Taxi company (its own asset)", "Taxi 0123 (subasset)"]);
        fireEvent.change(select, { target: { value: "nd_taxi00001" } });
        await waitFor(() =>
            expect(put).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/measures\/nd_sensor001$/), { assetNodeUid: "nd_taxi00001" }, expect.anything()),
        );
    });

    it("searches and filters the graph view too, and draws measures only for another asset", async () => {
        const sensor = (uid: string, name: string) => ({ nodeUid: uid, kind: "sensor", name, props: {}, parentUid: "nd_topic0001", position: 0 });
        get.mockResolvedValue({
            data: {
                ...graph,
                nodes: [
                    ...graph.nodes,
                    { nodeUid: "nd_topic0001", kind: "topic", name: "dev2pdb_1", props: {}, parentUid: "nd_device001", position: 0, topicType: "dev2pdb" },
                    { nodeUid: "nd_sim", kind: "topic", name: "sim2dtm", props: {}, parentUid: "nd_company01", position: 2, topicType: "sim2dtm" },
                    sensor("nd_own", "Load"),
                    sensor("nd_other", "Speed"),
                ],
                edges: [
                    { parentUid: "nd_company01", childUid: "nd_own", relation: "measures", position: 0 },
                    { parentUid: "nd_taxi00001", childUid: "nd_other", relation: "measures", position: 0 },
                ],
            },
        });
        openTree();
        await expandAll();
        await screen.findByText("Load");
        fireEvent.click(screen.getByRole("button", { name: "Graph" }));
        const drawn = () => screen.getByTestId("flow").textContent!.split(" ");
        expect(drawn()).toContain("measures-nd_taxi00001-nd_other");
        expect(drawn()).not.toContain("measures-nd_company01-nd_own");
        // the topics of the digital twin are in a node of their own
        expect(drawn()).toContain("nd_sim");
        fireEvent.click(screen.getByRole("button", { name: "Close Digital twin topics" }));
        expect(drawn()).not.toContain("nd_sim");
        fireEvent.click(screen.getByRole("button", { name: "Close North" }));
        expect(drawn()).toContain("nd_north0001");
        expect(drawn()).not.toContain("nd_taxi00001");
        fireEvent.click(screen.getByRole("button", { name: "Open North" }));
        fireEvent.click(screen.getByLabelText("Topics"));
        expect(drawn()).not.toContain("nd_topic0001");
        fireEvent.change(screen.getByLabelText("Search the graph"), { target: { value: "0123" } });
        expect(drawn().filter((id) => !id.includes("-"))).toEqual(["nd_company01", "nd_north0001", "nd_taxi00001"]);
    });

    it("shows one root alone, and all of them when what is chosen is out of it", async () => {
        const bus = { nodeUid: "nd_bus000001", kind: "asset", name: "Bus 1", props: {}, parentUid: null, position: 1 };
        get.mockResolvedValue({ data: { ...graph, nodes: [...graph.nodes, bus] } });
        const south = { nodeUid: "nd_south0001", kind: "folder", name: "South", props: {}, parentUid: null, position: 2 };
        post.mockResolvedValue({ data: { nodeUid: south.nodeUid, graph: { ...graph, nodes: [...graph.nodes, bus, south] } } });
        openTree();
        await expandAll();
        await screen.findByText("Taxi 0123");
        const roots = screen.getByLabelText("Root asset or folder") as HTMLSelectElement;
        expect([...roots.options].map((o) => o.text)).toEqual(["All root assets and folders", "Bus 1", "Taxi company"]);
        fireEvent.change(roots, { target: { value: "nd_bus000001" } });
        expect(screen.queryByText("Taxi 0123")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /New group folder/ }));
        giveName("New folder of the group", "South", "Create");
        expect(await screen.findByText("Taxi 0123")).toBeInTheDocument();
        expect(roots.value).toBe("");
    });

    it("downloads a root asset with all it has", async () => {
        const withIds = { ...graph, nodes: graph.nodes.map((n) => (n.nodeUid === "nd_company01" ? { ...n, assetId: "42" } : n)) };
        get.mockResolvedValue({ data: withIds });
        openTree();
        await expandAll();
        fireEvent.click(screen.getByText("Taxi 0123"));
        expect(screen.queryByText("Download (.zip)")).toBeNull();
        fireEvent.click(screen.getByText("Taxi company"));
        fireEvent.click(screen.getByText("Download (.zip)"));
        expect(downloadAsset).toHaveBeenCalledWith("7", { id: "42", name: "Taxi company" }, expect.anything());
    });

    it("creates a device under an asset", async () => {
        post.mockResolvedValue({ data: { nodeUid: "nd_device002", graph } });
        openTree();
        await expandAll();
        fireEvent.click(await screen.findByText("Taxi 0123"));
        fireEvent.click(screen.getByRole("button", { name: /New device/ }));
        giveName("New device of Taxi 0123", "Tablet", "Create");
        await waitFor(() =>
            expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/device$/), { assetNodeUid: "nd_taxi00001", name: "Tablet" }, expect.anything()),
        );
    });

    it("offers in the menu of a row what can be made there", async () => {
        post.mockResolvedValue({ data: { nodeUid: "nd_device002", graph } });
        openTree();
        await screen.findByText("Taxi company");
        fireEvent.click(screen.getByRole("button", { name: "Make or do in Taxi company" }));
        const menu = screen.getByRole("menu", { name: "Taxi company" });
        const items = [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent?.trim());
        expect(items).toEqual(["New folder", "New subasset", "New device", "New topic", "Expand all below", "Collapse all below", "Edit…", "Open the digital twin", "Delete…"]);
        fireEvent.click(screen.getByRole("menuitem", { name: /New device/ }));
        giveName("New device of Taxi company", "Taxi company · Radio", "Create");
        await waitFor(() =>
            expect(post).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/device$/), { assetNodeUid: "nd_company01", name: "Taxi company · Radio" }, expect.anything()),
        );
    });

    it("chooses several nodes and says what deleting them takes", async () => {
        del.mockResolvedValue({ data: graph });
        openTree();
        await expandAll();
        fireEvent.click(await screen.findByText("North"));
        fireEvent.click(screen.getByText("Taxi company · device"), { ctrlKey: true });
        expect(screen.getByText("2 nodes chosen")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /Delete…/ }));
        const form = screen.getByRole("form", { name: "Delete 2 nodes?" });
        expect(form).toHaveTextContent("North: what it holds (Taxi 0123) goes to Taxi company");
        expect(form).toHaveTextContent("Taxi company · device: its credentials stop working");
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        await waitFor(() => expect(del).toHaveBeenCalledTimes(2));
        expect(del).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/node\/nd_north0001\?liftChildren=true$/), expect.anything());
        expect(del).toHaveBeenCalledWith(expect.stringMatching(/asset_graph\/7\/device\/nd_device001$/), expect.anything());
    });

    it("creates a subasset of an asset in the panel, without topic files", async () => {
        post.mockResolvedValue({ data: { message: "A new asset has been created", assetId: "9", nodeUid: "nd_taxi00002", digitalTwinId: null } });
        openTree();
        await screen.findByText("Taxi company");
        fireEvent.click(screen.getByRole("button", { name: "Make or do in Taxi company" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /New subasset/ }));
        const form = screen.getByRole("form", { name: "New subasset of Taxi company" });
        expect(form).toHaveTextContent(/without a digital twin of its own/);
        expect(screen.queryByText(/Topic references/)).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Nature")).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Taxi 0124" } });
        fireEvent.click(screen.getByRole("button", { name: "Create" }));
        expect(screen.queryByRole("alert")).toBeNull();
        await waitFor(() =>
            expect(post).toHaveBeenCalledWith(
                expect.stringMatching(/admin_api\/asset\/7$/),
                expect.objectContaining({ description: "Taxi 0124", parentNodeUid: "nd_company01", longitude: 0, latitude: 0 }),
                expect.anything(),
            ),
        );
        expect(post.mock.calls[0][1]).not.toHaveProperty("topicsRef");
    });

    it("creates a custom asset with an icon of the library or of a file", async () => {
        post.mockResolvedValue({ data: { message: "A new asset has been created", assetId: "9", nodeUid: "nd_crane0001", digitalTwinId: "4" } });
        openTree();
        await screen.findByText("Taxi company");
        fireEvent.click(screen.getByRole("button", { name: "New" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /New asset/ }));
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Crane" } });
        fireEvent.change(screen.getByLabelText("Geolocation type"), { target: { value: "dynamic" } });
        fireEvent.change(screen.getByLabelText("Search an icon"), { target: { value: "forklift" } });
        fireEvent.click(screen.getByRole("button", { name: "Forklift" }));
        // a file that is not an SVG is refused and the icon stays
        const upload = (name: string, text: string) =>
            fireEvent.change(screen.getByLabelText("SVG file of the icon"), { target: { files: [Object.assign(new File([text], name), { text: async () => text })] } });
        upload("photo.svg", "not an svg");
        expect(await screen.findByRole("alert")).toHaveTextContent("It is not an SVG file");
        fireEvent.click(screen.getByRole("button", { name: "Create" }));
        await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
        const body = post.mock.calls[0][1];
        expect(body).toMatchObject({ geolocationMode: "dynamic", iconSvgFileName: "Forklift", description: "Crane" });
        expect(body.iconSvgString).toMatch(/^<svg [^>]*viewBox="0 0 24 24"><path d=/);
    });

    it("creates a custom sensor with its icon and measurements", async () => {
        post.mockResolvedValue({ data: { message: "A new sensor has been created" } });
        const topic = { nodeUid: "nd_topic0001", kind: "topic", name: "Speed topic", props: {}, parentUid: "nd_device001", position: 0, topicUid: "tp1", topicType: "dev2pdb", topicRef: "dev2pdb_1" };
        get.mockResolvedValue({ data: { ...graph, nodes: [...graph.nodes.map((n) => (n.nodeUid === "nd_company01" ? { ...n, assetId: "42" } : n)), topic] } });
        openTree();
        await expandAll();
        await screen.findByText("Taxi company");
        fireEvent.click(await screen.findByRole("button", { name: "Make or do in Speed topic" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /sensor/i }));
        // a source proposes its icon and measurements
        fireEvent.change(screen.getByLabelText("Source"), { target: { value: "Geolocation" } });
        expect((screen.getByLabelText("Measurements") as HTMLTextAreaElement).value).toContain("longitude");
        expect(screen.getByRole("button", { name: "Geolocation" })).toHaveAttribute("aria-pressed", "true");
        fireEvent.change(screen.getByLabelText("Source"), { target: { value: "" } });
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Oil pressure" } });
        fireEvent.click(screen.getByRole("button", { name: "Compress" }));
        const load = (text: string) =>
            fireEvent.change(screen.getByLabelText("JSON file of the measurements"), {
                target: { files: [Object.assign(new File([text], "m.json"), { text: async () => text })] },
            });
        load("{ wrong");
        expect(await screen.findByRole("alert")).toHaveTextContent("m.json: It is not valid JSON");
        load('{"p":{"type":"number","label":"Pressure","units":"bar"}}');
        await waitFor(() => expect((screen.getByLabelText("Measurements") as HTMLTextAreaElement).value).toContain("bar"));
        fireEvent.click(screen.getByRole("button", { name: "Create" }));
        await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
        expect(post.mock.calls[0][1]).not.toHaveProperty("sensorType");
        expect(post.mock.calls[0][1]).toMatchObject({ iconSvgFileName: "Compress", description: "Oil pressure" });
        expect(JSON.stringify(post.mock.calls[0][1].measurements)).toContain("bar");
    });

    it("asks before a move takes away a digital twin with work in it", async () => {
        post.mockRejectedValueOnce({ response: { data: { message: "has a digital twin", twins: ["Taxi 0123"] } } }).mockResolvedValueOnce({ data: graph });
        openTree();
        await expandAll();
        await screen.findByText("Taxi 0123");
        const row = screen.getByText("Taxi 0123").closest('[role="treeitem"]') as HTMLElement;
        const target = screen.getByText("Taxi company").closest('[role="treeitem"]') as HTMLElement;
        fireEvent.dragStart(row, { dataTransfer: { effectAllowed: "" } });
        fireEvent.dragOver(target);
        fireEvent.drop(target);
        const form = await screen.findByRole("form", { name: "Make Taxi 0123 a subasset?" });
        expect(form).toHaveTextContent("Taxi 0123");
        fireEvent.click(screen.getByRole("button", { name: "Delete them and move" }));
        await waitFor(() =>
            expect(post).toHaveBeenLastCalledWith(
                expect.stringMatching(/asset_graph\/7\/move$/),
                { nodeUid: "nd_taxi00001", parentNodeUid: "nd_company01", dropTwins: true },
                expect.anything(),
            ),
        );
    });

    it("asks before deleting a folder that changes what some roles see", async () => {
        del.mockRejectedValueOnce({ response: { data: { message: "other levels", roles: ["North team"] } } }).mockResolvedValueOnce({ data: graph });
        openTree();
        await expandAll();
        fireEvent.click(await screen.findByText("North"));
        fireEvent.click(screen.getByRole("button", { name: /Delete…/ }));
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        const form = await screen.findByRole("form", { name: "Delete North and change who sees what it holds?" });
        expect(form).toHaveTextContent("North team");
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        await waitFor(() => expect(del).toHaveBeenLastCalledWith(expect.stringMatching(/node\/nd_north0001\?liftChildren=true&changeRoles=true$/), expect.anything()));
    });

    it("asks before a move that changes what some roles see", async () => {
        post.mockRejectedValueOnce({ response: { data: { message: "other levels", roles: ["North team"] } } }).mockResolvedValueOnce({ data: graph });
        openTree();
        await expandAll();
        await screen.findByText("Taxi 0123");
        const row = screen.getByText("Taxi 0123").closest('[role="treeitem"]') as HTMLElement;
        const target = screen.getByText("Taxi company").closest('[role="treeitem"]') as HTMLElement;
        fireEvent.dragStart(row, { dataTransfer: { effectAllowed: "" } });
        fireEvent.dragOver(target);
        fireEvent.drop(target);
        const form = await screen.findByRole("form", { name: "Move Taxi 0123 and change who sees it?" });
        expect(form).toHaveTextContent("North team");
        fireEvent.click(screen.getByRole("button", { name: "Move" }));
        await waitFor(() =>
            expect(post).toHaveBeenLastCalledWith(
                expect.stringMatching(/asset_graph\/7\/move$/),
                { nodeUid: "nd_taxi00001", parentNodeUid: "nd_company01", changeRoles: true },
                expect.anything(),
            ),
        );
        await waitFor(() => expect(screen.queryByRole("form", { name: /^Move Taxi/ })).toBeNull());
    });

    it("opens the digital twin of an asset in the viewer", async () => {
        const withIds = { ...graph, nodes: graph.nodes.map((n) => (n.nodeUid === "nd_company01" ? { ...n, assetId: "42" } : n)) };
        get.mockResolvedValue({ data: withIds });
        openTree();
        fireEvent.click(await screen.findByText("Taxi company"));
        fireEvent.click(screen.getByRole("button", { name: /Open the digital twin/ }));
        expect(requestOpenTwin).toHaveBeenCalledWith("42", "1");
        expect(navigate).toHaveBeenCalledWith("/platform_assistant");
    });

    it("creates a topic of a device in the panel; the server gives its reference", async () => {
        post.mockResolvedValue({ data: { message: "The topic dev2pdb_1 has been created", nodeUid: "nd_topic0001", topicRef: "dev2pdb_1", graph } });
        openTree();
        await expandAll();
        await screen.findByText("Taxi company · device");
        fireEvent.click(screen.getByRole("button", { name: "Make or do in Taxi company · device" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /New topic/ }));
        screen.getByRole("form", { name: "New topic in Taxi company · device" });
        const types = [...(screen.getByLabelText("Type") as HTMLSelectElement).options].map((o) => o.value);
        expect(types).toContain("dev2pdb");
        expect(types).not.toContain("dtm2pdb");
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Battery" } });
        fireEvent.click(screen.getByRole("button", { name: "Create" }));
        await waitFor(() =>
            expect(post).toHaveBeenCalledWith(
                expect.stringMatching(/asset_graph\/7\/topic$/),
                { parentNodeUid: "nd_device001", topicType: "dev2pdb", description: "Battery", natsAccessControl: "Pub & Sub" },
                expect.anything(),
            ),
        );
    });

    it("changes the hash of a topic only after asking", async () => {
        const topic = { nodeUid: "nd_topic0001", kind: "topic", name: "Speed topic", props: {}, parentUid: "nd_device001", position: 0, topicUid: "tp1", topicType: "dev2pdb", topicRef: "dev2pdb_1" };
        get.mockResolvedValue({ data: { ...graph, nodes: [...graph.nodes, topic] } });
        patch.mockResolvedValue({ data: { newTopicUid: "tp2" } });
        openTree();
        await expandAll();
        await screen.findByText("Speed topic");
        fireEvent.click(screen.getByRole("button", { name: "Make or do in Speed topic" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /Edit/ }));
        fireEvent.click(screen.getByRole("button", { name: "Change hash…" }));
        expect(patch).not.toHaveBeenCalled();
        expect(screen.getByRole("alert")).toHaveTextContent("must publish on the new hash");
        fireEvent.click(screen.getByRole("button", { name: "Change it" }));
        await waitFor(() => expect(patch).toHaveBeenCalledWith(expect.stringMatching(/\/topic\/7\/changeUid\/31$/), null, expect.anything()));
    });

    it.each([
        ["in the table of sensors", { sensorUid: "sn1" }, "55"],
        ["that the table of sensors does not have yet", { sensorUid: "sn9", sensorId: "99" }, "99"],
    ])("deletes a sensor %s, saying it takes its measurements", async (_where, ids, id) => {
        const withSpeed = {
            ...graph,
            nodes: [
                ...graph.nodes,
                { nodeUid: "nd_topic0001", kind: "topic", name: "Speed topic", props: {}, parentUid: "nd_device001", position: 0, topicUid: "tp1", topicType: "dev2pdb", topicRef: "dev2pdb_1" },
                { nodeUid: "nd_sensor001", kind: "sensor", name: "Speed sensor", props: {}, parentUid: "nd_topic0001", position: 0, ...ids, sensorRef: "sensor_1" },
            ],
        };
        get.mockResolvedValue({ data: withSpeed });
        del.mockResolvedValue({ data: {} });
        openTree();
        await expandAll();
        await screen.findByText("Speed sensor");
        fireEvent.click(screen.getByRole("button", { name: "Make or do in Speed sensor" }));
        fireEvent.click(screen.getByRole("menuitem", { name: /Delete/ }));
        const form = await screen.findByRole("form", { name: "Delete Speed sensor?" });
        expect(form).toHaveTextContent("the measurements it stored");
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        await waitFor(() => expect(del).toHaveBeenCalledWith(expect.stringContaining(`/sensor/7/id/${id}?confirmDataLoss=true`), expect.anything()));
    });

    it("lets a viewer look but not change", async () => {
        role = "Viewer";
        openTree();
        await expandAll();
        fireEvent.click(await screen.findByText("North"));
        expect(screen.queryByRole("button", { name: /Rename/ })).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Colour of the node")).not.toBeInTheDocument();
        expect(screen.getByText(/Only the group's administrators/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Make or do in/ })).not.toBeInTheDocument();
    });
});

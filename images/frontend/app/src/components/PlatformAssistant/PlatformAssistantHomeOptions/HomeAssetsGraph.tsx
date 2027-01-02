// Home → Assets graph (docs/grafo_assets.md §25): the assets of all the groups of the user in one graph (or tree), to
// find one and open its digital twin with a click. Folders, places (site, floor, space), assets and subassets, with the
// state of each one; nothing is changed here: that is Group admin → Assets management.
import { FC, KeyboardEvent, MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "react-toastify";
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Folder, ListTree, Network, RefreshCw } from "lucide-react";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { usePersistentState } from "../../../state";
import { useChangesStore } from "../../../state/platformChanges";
import { STATUS_ALERTING, STATUS_OK, STATUS_PENDING, defineImageColor, statusTag } from "../Geolocation/statusTools";
import useAssetStates, { AssetStates } from "../Geolocation/useAssetStates";
import { AssetGraph, GraphNode, NODE_KINDS, filteredGraph } from "../GroupAdminOptions/assetGraphModel";
import { placesOfAssets } from "../GroupAdminOptions/assetGraphPlaces";
import {
    GraphFlow,
    GraphViewKind,
    Legend,
    Main,
    Message,
    NodeIcon,
    Page,
    PlacesLegend,
    Row,
    Toolbar,
    kindText,
    useGraphView,
} from "../GroupAdminOptions/assetGraphView";
import { NodeMenu } from "../GroupAdminOptions/AssetGraphPanels";
import type { IAsset } from "../TableColumns/assetsColumns";
import type { IBuilding } from "../TableColumns/buildingsColumns";
import type { IFloor } from "../TableColumns/floorsColumns";
import type { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import type { ISpace } from "../TableColumns/spaces";
import { homeGraph, rootAssetOf, statusOfNodes } from "./homeAssetsModel";

const domainName = getDomainName();
const protocol = getProtocol();
const ALL_KINDS = new Set(NODE_KINDS);
const NONE: ReadonlySet<string> = new Set();
// (the amber of the folders in Assets management is here that of a pending state)
const FOLDER_COLOR = "#8fb8ff";
const isAsset = (n: GraphNode) => n.kind === "asset";

interface HomeAssetsGraphProps extends AssetStates {
    groups: IGroupManaged[];
    // all the assets of the user (roots and subassets)
    assets: IAsset[];
    sites: IBuilding[];
    floors: IFloor[];
    spaces: ISpace[];
    // opens the Viewer of the digital twin of an asset; false: it has none
    onOpen: (asset: IAsset) => boolean;
}

const HomeAssetsGraph: FC<HomeAssetsGraphProps> = ({ groups, assets, sites, floors, spaces, onOpen, ...states }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    // as it was left, when the digital twin opened from here is closed
    const [view, setView] = usePersistentState<GraphViewKind>("home.assetsGraphView", "graph");
    // all is open at first: only the nodes that the user closes are kept
    const [folded, setFolded] = usePersistentState<ReadonlySet<string>>("home.assetsGraphFolded", NONE);
    const [query, setQuery] = usePersistentState<string>("home.assetsGraphQuery", "");
    const [graphs, setGraphs] = usePersistentState<ReadonlyMap<Id, AssetGraph> | null>("home.assetsGraphs", null);
    const [failed, setFailed] = useState<string[]>([]);
    const [reloads, setReloads] = useState(0);
    const [menu, setMenu] = useState<{ x: number; y: number; uid: string } | null>(null);
    useAssetStates(states);
    // changed from another tab
    const changes = useChangesStore((s) => s.all);

    const groupsKey = groups.map((g) => g.id).join(",");
    // another asset, or one moved: the graphs are read again
    const assetsKey = useMemo(() => assets.map((a) => `${a.id}:${a.parentAssetId ?? ""}`).join(","), [assets]);
    useEffect(() => {
        let live = true;
        const http = getAxiosInstance(refreshToken, authDispatch);
        Promise.all(
            groups.map((g) =>
                http
                    .get(`${protocol}://${domainName}/admin_api/asset_graph/${g.id}`, axiosAuth(accessToken) as any)
                    .then((response) => (Array.isArray((response.data as AssetGraph)?.nodes) ? (response.data as AssetGraph) : null))
                    .catch(() => null),
            ),
        ).then((answers) => {
            if (!live) return;
            setGraphs(new Map(answers.flatMap((graph, k) => (graph ? [[groups[k].id, graph] as const] : []))));
            setFailed(groups.filter((_, k) => !answers[k]).map((g) => g.name));
        });
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groupsKey, assetsKey, reloads, changes, accessToken]);

    const places = useMemo(() => placesOfAssets({ assets, sites, floors, spaces }), [assets, sites, floors, spaces]);
    const whole = useMemo(() => (graphs ? homeGraph(groups, graphs, places) : null), [groups, graphs, places]);
    const opened = useMemo<ReadonlySet<string>>(
        () => new Set((whole?.nodes ?? []).map((n) => n.nodeUid).filter((uid) => !folded.has(uid))),
        [whole, folded],
    );
    const setOpened = (change: (now: ReadonlySet<string>) => ReadonlySet<string>) =>
        setFolded((before) => {
            const uids = (whole?.nodes ?? []).map((n) => n.nodeUid);
            const next = change(new Set(uids.filter((uid) => !before.has(uid))));
            const here = new Set(uids);
            // (those of a group that could not be read now stay as they were)
            return new Set([...[...before].filter((uid) => !here.has(uid)), ...uids.filter((uid) => !next.has(uid))]);
        });
    const shown = useMemo(() => (whole ? filteredGraph(whole, query, ALL_KINDS) : null), [whole, query]);
    const searching = query.trim() !== "";
    const status = useMemo(
        () => (whole ? statusOfNodes(whole, states.digitalTwinsState, states.sensorsState) : new Map<string, string>()),
        [whole, states.digitalTwinsState, states.sensorsState],
    );
    const icons = useMemo(() => new Map(assets.flatMap((a) => (a.iconSvgString ? [[`asset ${a.id}`, a.iconSvgString] as const] : []))), [assets]);
    const assetById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
    const nodeByUid = useMemo(() => new Map((whole?.nodes ?? []).map((n) => [n.nodeUid, n])), [whole]);

    // an asset, in the colour of its state; what holds assets, only when one of them is not well
    const look = useCallback(
        (n: GraphNode) => {
            const state = status.get(n.nodeUid) ?? "ok";
            const color = n.kind === "asset" || state !== "ok" ? defineImageColor(state) : n.group ? undefined : FOLDER_COLOR;
            const text = `${kindText(n)} · ${n.name}`;
            if (n.kind !== "asset") return { color, title: state === "ok" ? text : `${text} · ${statusTag(state).label}` };
            const of = n.isSubasset && whole ? rootAssetOf(whole, n.nodeUid) : undefined;
            return { color, title: `${text} · ${statusTag(state).label} · Click: opens the digital twin${of ? ` of ${of.name}` : ""}` };
        },
        [status, whole],
    );
    const gv = useGraphView({ whole, shown, view, searching, opened, setOpened, icons, look, counted: isAsset });
    const { closed, rows, held, toggle, allOpen, toggleAll, clickArrow, foldActions, flow } = gv;

    const click = (_e: unknown, uid: string) => {
        const node = nodeByUid.get(uid);
        if (!node || !whole) return;
        if (node.kind !== "asset") {
            if (!searching) toggle(uid);
            return;
        }
        const root = rootAssetOf(whole, uid);
        const asset = root && assetById.get(root.assetId ?? "");
        if (!asset || !onOpen(asset)) toast.info(`The digital twin of ${root?.name ?? node.name} is not ready yet: try again in a few minutes`);
    };
    const openMenu = (e: ReactMouseEvent, uid: string) => {
        if (!held.has(uid)) return;
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY, uid });
    };

    return (
        <Page style={{ height: "100%" }}>
            <Toolbar>
                <h1>Assets graph</h1>
                <input
                    type="search"
                    aria-label="Search the assets"
                    placeholder="Search an asset, a folder or a place"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    style={{ width: 280 }}
                />
                <button type="button" aria-pressed={view === "graph"} onClick={() => setView("graph")}>
                    <Network size={14} /> Graph
                </button>
                <button type="button" aria-pressed={view === "tree"} onClick={() => setView("tree")}>
                    <ListTree size={14} /> Tree
                </button>
                <button type="button" onClick={toggleAll} disabled={searching || held.size === 0} title="Open or close all the nodes shown">
                    {allOpen ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />} {allOpen && held.size > 0 ? "Collapse all" : "Expand all"}
                </button>
                <button type="button" onClick={() => setReloads((n) => n + 1)}>
                    <RefreshCw size={14} /> Refresh
                </button>
            </Toolbar>
            {failed.length > 0 && <Message $error>The assets of these groups could not be read: {failed.join(", ")}</Message>}
            <Main aria-label={view === "tree" ? "Tree of the assets" : "Graph of the assets"}>
                {!whole ? (
                    <Message style={{ padding: 12 }}>Loading…</Message>
                ) : whole.nodes.length === 0 ? (
                    <Message style={{ padding: 12 }}>There are no assets yet.</Message>
                ) : view === "graph" ? (
                    <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}>
                        <GraphFlow view={gv} onNodeClick={click} onNodeContextMenu={openMenu} />
                        {flow.nodes.length === 0 && <Message style={{ position: "absolute", top: 0, left: 0, padding: 12 }}>Nothing matches.</Message>}
                        <Legend role="note" aria-label="Legend of the graph">
                            <span>
                                <Folder size={14} color={FOLDER_COLOR} /> Folder
                            </span>
                            <PlacesLegend />
                            {(
                                [
                                    ["OK", STATUS_OK],
                                    ["Pending", STATUS_PENDING],
                                    ["Alerting", STATUS_ALERTING],
                                ] as const
                            ).map(([label, color]) => (
                                <span key={label}>
                                    <i style={{ height: 8, borderRadius: 2, border: `1px solid ${color}` }} /> Asset · {label}
                                </span>
                            ))}
                            <span>Click on an asset: its digital twin</span>
                        </Legend>
                    </div>
                ) : (
                    <div role="tree">
                        {rows.length === 0 && <Message style={{ padding: 12 }}>Nothing matches.</Message>}
                        {rows.map(({ node, depth, hasChildren }) => {
                            const open = !closed.has(node.nodeUid);
                            const own = look(node);
                            const state = status.get(node.nodeUid) ?? "ok";
                            return (
                                <Row
                                    key={node.nodeUid}
                                    role="treeitem"
                                    tabIndex={0}
                                    aria-expanded={hasChildren ? open : undefined}
                                    title={own.title}
                                    $depth={depth}
                                    $selected={false}
                                    $target={false}
                                    onClick={(e) => click(e, node.nodeUid)}
                                    onKeyDown={(e: KeyboardEvent) => {
                                        if (e.key === "Enter") click(e, node.nodeUid);
                                        else if (hasChildren && !searching && ((e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open))) toggle(node.nodeUid);
                                    }}
                                    onContextMenu={(e) => openMenu(e, node.nodeUid)}
                                >
                                    <span
                                        className="toggle"
                                        title={hasChildren ? `${open ? "Close" : "Open"} · Shift+click: with everything below` : undefined}
                                        onMouseDown={(e) => e.shiftKey && e.preventDefault()}
                                        onClick={(e) => (hasChildren ? clickArrow(e, node.nodeUid) : e.stopPropagation())}
                                    >
                                        {hasChildren ? open ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}
                                    </span>
                                    <NodeIcon node={node} icons={icons} size={14} color={own.color} />
                                    <span className="name">{node.name}</span>
                                    {node.isSubasset && <span className="tag">subasset</span>}
                                    {state !== "ok" && (
                                        <span className="tag" style={{ color: defineImageColor(state) }}>
                                            {statusTag(state).label}
                                        </span>
                                    )}
                                    {!open && hasChildren && <span className="tag">{held.get(node.nodeUid)}</span>}
                                </Row>
                            );
                        })}
                    </div>
                )}
            </Main>
            {menu && (
                <NodeMenu
                    x={menu.x}
                    y={menu.y}
                    title={nodeByUid.get(menu.uid)?.name ?? ""}
                    options={[]}
                    canMake={() => false}
                    onAdd={() => undefined}
                    actions={foldActions([menu.uid])}
                    onClose={() => setMenu(null)}
                />
            )}
        </Page>
    );
};

export default HomeAssetsGraph;

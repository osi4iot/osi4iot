// What the two pages of the asset graph share (docs/grafo_assets.md): Group admin → Assets management
// (AssetGraphContainer.tsx) and Home → Assets graph (HomeAssetsGraph.tsx): the look of the nodes, the opening and
// closing of what each one holds and the drawing of the graph.
import { FC, MouseEvent as ReactMouseEvent, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import styled from "styled-components";
import {
    BookOpen,
    Building2,
    ChevronDown,
    ChevronRight,
    DoorOpen,
    Folder,
    LandPlot,
    Layers,
    MapPinOff,
    Package,
    Radio,
    Rss,
    Thermometer,
    Users,
    Waypoints,
} from "lucide-react";
import { Background, Controls, ReactFlow, type Edge, type Node, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import SvgComponent from "../../Tools/SvgComponent";
import type { MenuAction } from "./AssetGraphPanels";
import {
    AssetGraph,
    GraphNode,
    KIND_COLORS,
    KIND_LABELS,
    NodeKind,
    PLACE_COLORS,
    graphLayout,
    heldCounts,
    isConceptualNode,
    isDrawnNode,
    isPlaceNode,
    isTwinTopics,
    measuresAnother,
    nodeColor,
    openGraph,
    treeOf,
    treeRows,
} from "./assetGraphModel";

export const KIND_ICONS: Record<NodeKind, FC<{ size?: number; color?: string }>> = {
    folder: Folder,
    asset: Package,
    device: Radio,
    topic: Rss,
    sensor: Thermometer,
};

export const LEGEND_KINDS = ["folder", "asset", "subasset", "device", "topic", "sensor"] as const;

export const KindIcon: FC<{ kind: (typeof LEGEND_KINDS)[number] }> = ({ kind }) => {
    const Icon = KIND_ICONS[kind === "subasset" ? "asset" : kind];
    return <Icon size={14} color={KIND_COLORS[kind]} />;
};

export const TWIN_TOPICS_HELP = "The topics the pipeline and the viewer of the digital twin use (sim2dtm, dtm2sim, dtm2pdb…), apart from those of the devices";

// the icon of a node: that of its asset or sensor when it has one, or that of its kind
export const PLACE_ICONS = { site: Building2, land: LandPlot, floor: Layers, space: DoorOpen, none: MapPinOff };

export const PlaceIcon: FC<{ place?: GraphNode["place"]; size?: number; color?: string }> = ({ place = "none", size = 14, color = PLACE_COLORS[place] }) => {
    const Icon = PLACE_ICONS[place];
    return <Icon size={size} color={color} />;
};

// the places in the legend of the graph
export const PlacesLegend: FC = () => (
    <>
        {(["site", "floor", "space"] as const).map((place) => (
            <span key={place}>
                <PlaceIcon place={place} /> {PLACE_TEXTS[place]}
            </span>
        ))}
    </>
);

const PLACE_TEXTS = { site: "Site", land: "Site (a land)", floor: "Floor", space: "Space", none: "Physical assets that are in no site" };

export const NodeIcon: FC<{ node: GraphNode; icons: ReadonlyMap<string, string>; size: number; color?: string }> = ({ node, icons, size, color: given }) => {
    const color = given ?? nodeColor(node);
    if (isPlaceNode(node)) return <PlaceIcon place={node.place} size={size} color={color} />;
    if (node.group === "group") return <Users size={size} color={color} />;
    const own = node.kind === "asset" ? icons.get(`asset ${node.assetId}`) : node.kind === "sensor" ? icons.get(`sensor ${node.sensorUid}`) : undefined;
    if (own) return <SvgComponent svgString={own} imgWidth={String(size)} imgHeight={String(size)} backgroundColor={c.raised} fillColor={color} />;
    const Icon = isTwinTopics(node) ? Waypoints : isConceptualNode(node) ? BookOpen : KIND_ICONS[node.kind];
    return <Icon size={size} color={color} />;
};

export const kindText = (n: GraphNode): string => {
    if (isPlaceNode(n)) return PLACE_TEXTS[n.place ?? "none"];
    if (n.group === "group") return "Group";
    if (isConceptualNode(n)) return n.isSubasset ? "Conceptual subasset" : "Conceptual asset";
    return n.kind === "asset" && n.isSubasset ? "Subasset" : KIND_LABELS[n.kind];
};

// the size of a node of the graph view (GRAPH_DX and GRAPH_DY leave room between them)
const NODE_WIDTH = 200;
const NODE_HEIGHT = 44;

// the frame of the nodes chosen: no kind has it
export const SELECTED_COLOR = "#ffffff";

export const FlowLabel = styled.div`
    display: flex;
    align-items: center;
    gap: 8px;
    height: 100%;
    text-align: left;

    svg {
        flex: none;
    }
    button {
        flex: none;
        display: inline-flex;
        align-items: center;
        gap: 2px;
        margin-left: auto;
        padding: 2px 4px;
        font-size: 11px;
    }
    .name {
        overflow: hidden;
        overflow-wrap: anywhere;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
    }
`;

export const Legend = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    padding: 8px 12px;
    font-size: 12px;
    color: ${c.textMuted};
    border-top: 1px solid ${c.border};

    span {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    i {
        width: 14px;
    }
`;

export const Page = styled.div`
    width: 100%;
    box-sizing: border-box;
    padding: 12px 16px 16px;
    color: ${c.text};
    font-size: 13px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
    flex: 1;

    h1 {
        font-size: 18px;
        font-weight: 600;
        margin: 0;
        margin-right: auto;
    }
    button,
    select,
    textarea,
    input {
        font-size: 13px;
        color: ${c.text};
        background: ${c.field};
        border: 1px solid ${c.border};
        border-radius: 6px;
        padding: 5px 9px;
        ${focusRing}
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        background: ${c.raised};
    }
    button:hover:not(:disabled) {
        background: ${c.hover};
    }
    /* the button that makes or saves, in blue; that of what deletes keeps its red */
    button[type="submit"]:not(.danger) {
        color: white;
        background: ${c.accentStrong};
        border-color: ${c.accentStrong};
    }
    button[type="submit"]:not(.danger):hover:not(:disabled) {
        background: ${c.accentHover};
    }
    button:disabled,
    button[type="submit"]:not(.danger):disabled {
        color: ${c.textDisabled};
        background: ${c.raised};
        border-color: ${c.border};
        cursor: default;
    }
`;

export const Toolbar = styled.div`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
`;

export const Body = styled.div`
    display: flex;
    gap: 12px;
    flex: 1;
    min-height: 420px;
`;

// the tree or the graph and, over them, the map where an asset is placed (AssetLocator)
export const Left = styled.div`
    flex: 1;
    min-width: 0;
    position: relative;
    display: flex;
`;

export const Main = styled.div`
    flex: 1;
    min-width: 0;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.surfaceSolid};
    overflow: auto;
    position: relative;
`;


export const Row = styled.div<{ $depth: number; $selected: boolean; $target: boolean }>`
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px 3px ${(p) => 8 + p.$depth * 20}px;
    cursor: pointer;
    background: ${(p) => (p.$target ? c.accentSoft : p.$selected ? c.selected : "transparent")};
    outline: ${(p) => (p.$target ? `1px dashed ${c.accent}` : "none")};
    &:hover {
        background: ${(p) => (p.$selected ? c.selected : c.hover)};
    }
    .toggle {
        width: 16px;
        display: inline-flex;
        color: ${c.textMuted};
    }
    .name {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .tag {
        color: ${c.textMuted};
        font-size: 11px;
    }
    .more {
        margin-left: auto;
        padding: 0 4px;
        border: none;
        background: transparent;
        opacity: 0;
    }
    &:hover .more,
    &:focus-within .more,
    .more[aria-expanded="true"],
    .more:focus-visible {
        opacity: 1;
    }
`;

export const Message = styled.p<{ $error?: boolean }>`
    margin: 0;
    color: ${(p) => (p.$error ? c.danger : c.textMuted)};
`;


export type GraphViewKind = "tree" | "graph";
type SetOpened = (change: (now: ReadonlySet<string>) => ReadonlySet<string>) => void;

export interface GraphViewInput {
    // all the nodes, and those of them shown (a search, a filter)
    whole: AssetGraph | null;
    shown: AssetGraph | null;
    // the graph of admin_api, for what each sensor measures (without it, not drawn)
    graph?: AssetGraph | null;
    view: GraphViewKind;
    searching: boolean;
    opened: ReadonlySet<string>;
    setOpened: SetOpened;
    icons: ReadonlyMap<string, string>;
    // the nodes chosen
    marked?: ReadonlySet<string>;
    // what the number of a closed node counts (without it, all it holds)
    counted?: (n: GraphNode) => boolean;
    // another colour or text for a node (stable between renders)
    look?: (n: GraphNode) => { color?: string; title?: string } | undefined;
}

const FIT_MARGIN = 24;
// below it the names are not read
const FIT_MIN_ZOOM = 0.5;

// Where the graph is seen whole and centred; one too large to be read so, from its first nodes (left and top)
export const fittedViewport = (places: { x: number; y: number }[], width: number, height: number) => {
    const xs = places.map((p) => p.x);
    const ys = places.map((p) => p.y);
    const [left, top] = [Math.min(...xs), Math.min(...ys)];
    const [w, h] = [Math.max(...xs) + NODE_WIDTH - left, Math.max(...ys) + NODE_HEIGHT - top];
    const zoom = Math.max(FIT_MIN_ZOOM, Math.min(1, (width - 2 * FIT_MARGIN) / w, (height - 2 * FIT_MARGIN) / h));
    const start = (room: number, size: number, from: number) => Math.max(FIT_MARGIN, (room - size * zoom) / 2) - from * zoom;
    return { x: start(width, w, left), y: start(height, h, top), zoom };
};

const fitFlow = (instance: ReactFlowInstance | null, box: HTMLDivElement | null, nodes: Node[], duration = 0) => {
    if (!instance || !box || nodes.length === 0) return;
    void instance.setViewport(fittedViewport(nodes.map((n) => n.position), box.clientWidth, box.clientHeight), { duration });
};

// The nodes opened and closed, the rows of the tree and what React Flow draws
export const useGraphView = ({ whole, shown, graph = null, view, searching, opened, setOpened, icons, marked, look, counted }: GraphViewInput) => {
    // a search opens what it finds
    const closed = useMemo(
        () => new Set(searching ? [] : (whole?.nodes ?? []).filter((n) => !opened.has(n.nodeUid)).map((n) => n.nodeUid)),
        [whole, opened, searching],
    );
    const rows = useMemo(() => (shown ? treeRows(shown, closed) : []), [shown, closed]);
    const held = useMemo(() => (shown ? heldCounts(shown, counted) : new Map<string, number>()), [shown, counted]);

    // opening or closing a node: in the graph view it stays where it is on the screen
    const anchor = useRef<{ uid: string; y: number } | null>(null);
    const toggle = (uid: string) => {
        const y = flow.nodes.find((n) => n.id === uid)?.position.y;
        anchor.current = y === undefined ? null : { uid, y };
        setOpened((now) => {
            const next = new Set(now);
            if (!next.delete(uid)) next.add(uid);
            return next;
        });
    };
    const openNodes = (uids: string[]) => setOpened((now) => (uids.every((u) => now.has(u)) ? now : new Set([...now, ...uids])));
    // all those shown, at once: the graph view fits again
    const fitNext = useRef(false);
    const allOpen = [...held.keys()].every((uid) => !closed.has(uid));
    const toggleAll = () => {
        fitNext.current = view === "graph";
        if (allOpen) setOpened((now) => new Set([...now].filter((uid) => !held.has(uid))));
        else openNodes([...held.keys()]);
    };

    // a node with everything below it, of what is shown: Shift + click on its arrow, and its menu
    const foldable = (uids: string[]): string[] =>
        shown ? [...new Set(uids.flatMap((uid) => treeOf(shown, uid).nodes.map((n) => n.nodeUid)))].filter((uid) => held.has(uid)) : [];
    const foldBelow = (uids: string[], open: boolean) => {
        const y = flow.nodes.find((n) => n.id === uids[0])?.position.y;
        anchor.current = y === undefined ? null : { uid: uids[0], y };
        const below = foldable(uids);
        if (open) openNodes(below);
        else setOpened((now) => new Set([...now].filter((uid) => !below.includes(uid))));
    };
    // the arrow of a node: it opens or closes it; with Shift, with everything below (a search already opens it all)
    const clickArrow = (e: ReactMouseEvent, uid: string) => {
        e.stopPropagation();
        if (!e.shiftKey) toggle(uid);
        else if (!searching) foldBelow([uid], closed.has(uid));
    };
    const foldActions = (uids: string[]): MenuAction[] => {
        const below = foldable(uids);
        if (below.length === 0) return [];
        const searched = searching ? "A search opens all it finds" : undefined;
        return [
            { label: "Expand all below", run: () => foldBelow(uids, true), disabled: searched ?? (below.every((u) => !closed.has(u)) ? "It is all open" : undefined) },
            { label: "Collapse all below", run: () => foldBelow(uids, false), disabled: searched ?? (below.every((u) => closed.has(u)) ? "It is all closed" : undefined) },
        ];
    };

    const arrowRef = useRef<(e: ReactMouseEvent, uid: string) => void>(() => undefined);
    const flow = useMemo(() => {
        if (!shown || view !== "graph") return { nodes: [] as Node[], edges: [] as Edge[] };
        const drawn = openGraph(shown, closed);
        const places = graphLayout(drawn);
        const nodes: Node[] = drawn.nodes.map((n) => {
            const own = look?.(n);
            const color = own?.color ?? nodeColor(n);
            const isSelected = !!marked?.has(n.nodeUid);
            const holds = held.get(n.nodeUid) ?? 0;
            const open = !closed.has(n.nodeUid);
            return {
                id: n.nodeUid,
                position: places.get(n.nodeUid) ?? { x: 0, y: 0 },
                data: {
                    label: (
                        <FlowLabel title={own?.title ?? (isTwinTopics(n) ? TWIN_TOPICS_HELP : `${kindText(n)} · ${n.name}`)}>
                            <NodeIcon node={n} icons={icons} size={18} color={own?.color} />
                            <span className="name">{n.name}</span>
                            {holds > 0 && (
                                <button
                                    type="button"
                                    className="nodrag nopan"
                                    aria-expanded={open}
                                    aria-label={`${open ? "Close" : "Open"} ${n.name}`}
                                    title={`${open ? "Close" : "Open"}: it holds ${holds} · Shift+click: with everything below`}
                                    onClick={(e) => arrowRef.current(e, n.nodeUid)}
                                >
                                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                    {!open && holds}
                                </button>
                            )}
                        </FlowLabel>
                    ),
                },
                selected: isSelected,
                style: {
                    width: NODE_WIDTH,
                    height: NODE_HEIGHT,
                    padding: "0 8px",
                    fontSize: 12,
                    background: isSelected ? c.field : c.raised,
                    color: c.text,
                    border: `1px ${isDrawnNode(n) ? "dashed" : "solid"} ${color}`,
                    boxShadow: isSelected ? `0 0 0 3px ${SELECTED_COLOR}` : "none",
                },
                sourcePosition: "right" as never,
                targetPosition: "left" as never,
            };
        });
        const edges: Edge[] = drawn.edges
            .filter((e) => e.relation === "contains" || (!!graph && measuresAnother(graph, e.childUid) !== null))
            .map((e) => ({
                id: `${e.relation}-${e.parentUid}-${e.childUid}`,
                source: e.relation === "measures" ? e.childUid : e.parentUid,
                target: e.relation === "measures" ? e.parentUid : e.childUid,
                animated: e.relation === "measures",
                style: e.relation === "measures" ? { stroke: c.accentText, strokeDasharray: "4 3" } : { stroke: c.textMuted },
            }));
        return { nodes, edges };
    }, [graph, shown, closed, held, icons, view, marked, look]);

    // other nodes are shown (a search, a filter, another group): the graph fits in its place again
    const shownKey = useMemo(
        () =>
            view === "graph" && shown
                ? shown.nodes
                      .map((n) => n.nodeUid)
                      .sort()
                      .join(" ")
                : "",
        [shown, view],
    );
    const flowRef = useRef<ReactFlowInstance | null>(null);
    const boxRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        arrowRef.current = clickArrow;
    });
    useLayoutEffect(() => {
        const at = anchor.current;
        const instance = flowRef.current;
        anchor.current = null;
        const y = at ? flow.nodes.find((n) => n.id === at.uid)?.position.y : undefined;
        if (!at || !instance || y === undefined || y === at.y) return;
        const v = instance.getViewport();
        void instance.setViewport({ ...v, y: v.y + (at.y - y) * v.zoom });
    }, [flow]);
    const fittedKey = useRef("");
    useEffect(() => {
        // the first time, or back from the tree: here, or when React Flow is ready (onInit)
        if (!shownKey || !fittedKey.current) {
            fittedKey.current = shownKey;
            fitFlow(flowRef.current, boxRef.current, flow.nodes);
            return;
        }
        const before = new Set(fittedKey.current.split(" "));
        const now = new Set(shownKey.split(" "));
        fittedKey.current = shownKey;
        // only one node came in or went (one made or deleted): the view stays
        const changes = [...now].filter((id) => !before.has(id)).length + [...before].filter((id) => !now.has(id)).length;
        const asked = fitNext.current;
        fitNext.current = false;
        if (changes <= 1 && !asked) return;
        fitFlow(flowRef.current, boxRef.current, flow.nodes, 200);
    }, [shownKey, flow]);

    return { closed, rows, held, toggle, openNodes, allOpen, toggleAll, clickArrow, foldActions, flow, flowRef, boxRef };
};

export type GraphView = ReturnType<typeof useGraphView>;

export const GraphFlow: FC<{
    view: GraphView;
    onNodeClick: (e: ReactMouseEvent, uid: string) => void;
    onNodeContextMenu?: (e: ReactMouseEvent, uid: string) => void;
}> = ({ view: { flow, flowRef, boxRef }, onNodeClick, onNodeContextMenu }) => (
    <ReactFlow
        style={{ flex: 1, minHeight: 0 }}
        nodes={flow.nodes}
        edges={flow.edges}
        ref={boxRef}
        minZoom={0.1}
        nodesDraggable={false}
        nodesConnectable={false}
        // Shift is for choosing nodes and for the arrows, not for a selection box
        selectionKeyCode={null}
        onNodeClick={(e, node) => onNodeClick(e as unknown as ReactMouseEvent, node.id)}
        onNodeContextMenu={(e, node) => onNodeContextMenu?.(e as unknown as ReactMouseEvent, node.id)}
        onInit={(instance) => {
            flowRef.current = instance;
            fitFlow(instance, boxRef.current, flow.nodes);
        }}
        colorMode="dark"
    >
        <Background />
        <Controls showInteractive={false} />
    </ReactFlow>
);

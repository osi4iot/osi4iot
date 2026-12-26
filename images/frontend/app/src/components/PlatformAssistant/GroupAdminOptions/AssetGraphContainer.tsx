// Group admin → Asset graph (docs/grafo_assets.md): the folders, assets, subassets, devices, topics and sensors of a
// group as a tree (and as a graph), searched and filtered by kind, with the details of the node chosen. Its
// administrators create, rename, move and delete folders and make assets subassets by dragging them (admin_api
// asset_graph, graphRules.ts); its editors change the colour of a node; the viewers look. It is read again when
// anyone changes the graph (NATS assetgraph.Group_<uid>). Stage G4a (§22): the whole width of the page, the forms in
// the side panel, the + button of each row and the menu of the right button with what can be made in a node, and
// several nodes chosen at once (Ctrl, Shift) to move or delete them.
import { DragEvent, FC, MouseEvent as ReactMouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { AxiosError } from "axios";
import {
    Ban,
    BookOpen,
    ChevronDown,
    ChevronRight,
    ChevronsDownUp,
    ChevronsUpDown,
    Copy,
    ExternalLink,
    Folder,
    MoreHorizontal,
    FolderPlus,
    KeyRound,
    ListTree,
    Network,
    Package,
    Pencil,
    Plus,
    Radio,
    RefreshCw,
    Settings,
    Table2,
    Rss,
    Thermometer,
    Trash2,
    Waypoints,
} from "lucide-react";
import { Background, Controls, ReactFlow, type Edge, type Node, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { reloadTable, useTable } from "../../../state";
import { toast } from "react-toastify";
import { useNatsConnection } from "../DigitalTwin3DViewer/Utils/customHooks";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import {
    AssetGraph,
    GraphNode,
    KIND_LABELS,
    NODE_KINDS,
    NatureFilter,
    NodeKind,
    colorOf,
    isConceptualNode,
    isControlRoomNode,
    withNature,
    countsOf,
    dropProblem,
    filteredGraph,
    withTwinTopics,
    isTwinTopics,
    rootsOf,
    treeOf,
    openGraph,
    heldCounts,
    ancestors,
    KIND_COLORS,
    nodeColor,
    measuresAnother,
    graphLayout,
    measuresOf,
    isDeviceTopic,
    measuresCandidates,
    treeRows,
    addOptions,
    AddKind,
    assetOfNode,
} from "./assetGraphModel";
import { Confirmation, ConfirmPanel, MenuAction, NameForm, NameFormProps, NodeMenu } from "./AssetGraphPanels";
import GraphAssetForm, { AssetFormMode } from "./GraphAssetForm";
import GraphTwinSettings from "./GraphTwinSettings";
import { GraphSensorForm, GraphTopicForm, SensorFormMode, TopicFormMode } from "./GraphTopicSensorForms";
import GraphSensorMeasurements from "./GraphSensorMeasurements";
import SvgComponent from "../../Tools/SvgComponent";
import { requestOpenTwin } from "./openTwinRequest";
import { useNavigate } from "react-router";

// the form of the side panel: a name to give, a change to confirm, an asset, the settings of a digital twin
type PanelForm =
    | ({ type: "name" } & NameFormProps)
    | { type: "confirm"; confirmation: Confirmation; onDone: () => void }
    | { type: "asset"; mode: AssetFormMode }
    | { type: "twin"; digitalTwinId: number }
    | { type: "topic"; mode: TopicFormMode }
    | { type: "sensor"; mode: SensorFormMode }
    | { type: "measurements"; sensorUid: string };

// what is made from the + button
const MAKES: ReadonlySet<AddKind> = new Set<AddKind>(["folder", "device", "asset", "subasset", "topic", "sensor"]);

const domainName = getDomainName();
const protocol = getProtocol();
const api = (groupId: number) => `${protocol}://${domainName}/admin_api/asset_graph/${groupId}`;

const KIND_ICONS: Record<NodeKind, FC<{ size?: number; color?: string }>> = {
    folder: Folder,
    asset: Package,
    device: Radio,
    topic: Rss,
    sensor: Thermometer,
};

const LEGEND_KINDS = ["folder", "asset", "subasset", "device", "topic", "sensor"] as const;

const KindIcon: FC<{ kind: (typeof LEGEND_KINDS)[number] }> = ({ kind }) => {
    const Icon = KIND_ICONS[kind === "subasset" ? "asset" : kind];
    return <Icon size={14} color={KIND_COLORS[kind]} />;
};

const TWIN_TOPICS_HELP = "The topics the pipeline and the viewer of the digital twin use (sim2dtm, dtm2sim, dtm2pdb…), apart from those of the devices";

// the icon of a node: that of its asset or sensor when it has one, or that of its kind
const NodeIcon: FC<{ node: GraphNode; icons: ReadonlyMap<string, string>; size: number }> = ({ node, icons, size }) => {
    const color = nodeColor(node);
    const own = node.kind === "asset" ? icons.get(`asset ${node.assetId}`) : node.kind === "sensor" ? icons.get(`sensor ${node.sensorUid}`) : undefined;
    if (own) return <SvgComponent svgString={own} imgWidth={String(size)} imgHeight={String(size)} backgroundColor={c.raised} fillColor={color} />;
    const Icon = isTwinTopics(node) ? Waypoints : isConceptualNode(node) ? BookOpen : KIND_ICONS[node.kind];
    return <Icon size={size} color={color} />;
};

const kindText = (n: GraphNode): string => {
    if (isConceptualNode(n)) return n.isSubasset ? "Conceptual subasset" : "Conceptual asset";
    return n.kind === "asset" && n.isSubasset ? "Subasset" : KIND_LABELS[n.kind];
};

// the size of a node of the graph view (GRAPH_DX and GRAPH_DY leave room between them)
const NODE_WIDTH = 200;
const NODE_HEIGHT = 44;

// the frame of the nodes chosen: no kind has it
const SELECTED_COLOR = "#ffffff";

const FlowLabel = styled.div`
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

const Legend = styled.div`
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

const Page = styled.div`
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
    button:disabled {
        color: ${c.textDisabled};
        cursor: default;
    }
`;

const Toolbar = styled.div`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
`;

const Body = styled.div`
    display: flex;
    gap: 12px;
    flex: 1;
    min-height: 420px;
`;

// the tree or the graph and, over them, the map where an asset is placed (AssetLocator)
const Left = styled.div`
    flex: 1;
    min-width: 0;
    position: relative;
    display: flex;
`;

const Main = styled.div`
    flex: 1;
    min-width: 0;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.surfaceSolid};
    overflow: auto;
    position: relative;
`;

const Side = styled.aside<{ $wide?: boolean }>`
    flex: 0 0 ${(p) => (p.$wide ? "min(760px, 55%)" : "clamp(340px, 30%, 620px)")};
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.surfaceSolid};
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow: auto;

    h2 {
        font-size: 15px;
        margin: 0;
        word-break: break-word;
    }
    dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 4px 10px;
        margin: 0;
    }
    dt {
        color: ${c.textMuted};
    }
    dd {
        margin: 0;
        word-break: break-word;
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }
`;

const Row = styled.div<{ $depth: number; $selected: boolean; $target: boolean }>`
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

const Top = styled.div<{ $target: boolean }>`
    padding: 6px 10px;
    color: ${c.textMuted};
    font-size: 12px;
    border-bottom: 1px solid ${c.divider};
    background: ${(p) => (p.$target ? c.accentSoft : "transparent")};
`;

const Message = styled.p<{ $error?: boolean }>`
    margin: 0;
    color: ${(p) => (p.$error ? c.danger : c.textMuted)};
`;

const Counts = styled.span`
    color: ${c.textMuted};
    font-size: 12px;
`;

const AssetGraphContainer: FC = () => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const groupsManaged = useTable("groupsManaged");
    const sensorsTable = useTable("sensors");
    const assetsTable = useTable("assets");
    const { natsClient } = useNatsConnection();
    const [groupId, setGroupId] = useState<number | null>(null);
    const group = groupsManaged.find((g) => g.id === groupId) ?? null;
    const role = group?.roleInGroup ?? "Admin";
    const isAdmin = role === "Admin";
    const isEditor = isAdmin || role === "Editor";
    const [graph, setGraph] = useState<AssetGraph | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [reloads, setReloads] = useState(0);
    const [view, setView] = useState<"tree" | "graph">("tree");
    const [query, setQuery] = useState("");
    const [kinds, setKinds] = useState<ReadonlySet<NodeKind>>(new Set(NODE_KINDS));
    // the root asset or folder shown alone (null: all of them)
    const [rootUid, setRootUid] = useState<string | null>(null);
    const [nature, setNature] = useState<NatureFilter>("all");
    // the nodes opened: all start closed, only the roots are seen
    const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
    const [selectedUid, setSelectedUid] = useState<string | null>(null);
    const [dragUid, setDragUid] = useState<string | null>(null);
    // the password of a device, shown once after it is made
    const [credentials, setCredentials] = useState<{ device: string; username: string; password: string } | null>(null);
    const [targetUid, setTargetUid] = useState<string | null | undefined>(undefined);
    // the nodes chosen besides the selected one (Ctrl, Shift), the form of the side panel and the menu of a node
    const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
    const [panel, setPanel] = useState<PanelForm | null>(null);
    const [mapArea, setMapArea] = useState<HTMLElement | null>(null);
    const [menu, setMenu] = useState<{ x: number; y: number; uid: string | null } | null>(null);
    const navigate = useNavigate();

    useEffect(() => {
        if (groupId === null && groupsManaged.length > 0) setGroupId(groupsManaged[0].id);
    }, [groupId, groupsManaged]);

    const http = useCallback(() => getAxiosInstance(refreshToken, authDispatch), [refreshToken, authDispatch]);
    const reason = (e: unknown): string => {
        const data = (e as AxiosError<{ message?: string }>)?.response?.data;
        return data?.message || (e as Error)?.message || "The asset graph could not be changed";
    };

    useEffect(() => {
        if (groupId === null) return;
        let live = true;
        http()
            .get(api(groupId), axiosAuth(accessToken) as any)
            .then((response) => {
                if (!live) return;
                setGraph(response.data as AssetGraph);
                setError(null);
            })
            .catch((e: unknown) => {
                if (live) setError(reason(e));
            });
        return () => {
            live = false;
        };
    }, [groupId, reloads, accessToken, http]);

    // anyone changed the graph of the group: read it again
    const groupUid = group?.groupUid ?? "";
    useEffect(() => {
        if (!natsClient || !groupUid) return;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const sub = natsClient.subscribe(`assetgraph.Group_${groupUid}`);
        (async () => {
            for await (const _msg of sub) {
                if (timer === null) {
                    timer = setTimeout(() => {
                        timer = null;
                        setReloads((n) => n + 1);
                    }, 1000);
                }
            }
        })().catch(() => undefined);
        return () => {
            if (timer !== null) clearTimeout(timer);
            sub.unsubscribe();
        };
    }, [natsClient, groupUid]);

    // a write: the answer is the graph as it is now; what went wrong is returned (the forms of the panel say it)
    const send = async (fn: () => Promise<{ data: unknown }>, done?: (data: any) => void): Promise<string | null> => {
        setNotice(null);
        try {
            const { data } = await fn();
            const next = (data as { graph?: AssetGraph }).graph ?? (data as AssetGraph);
            if (next && Array.isArray(next.nodes)) setGraph(next);
            done?.(data);
            return null;
        } catch (e) {
            return reason(e);
        }
    };
    // a write from a button: what went wrong goes to the notice
    const write = async (fn: () => Promise<{ data: unknown }>, done?: (data: any) => void) => {
        const problem = await send(fn, done);
        if (problem) setNotice(problem);
    };
    const select = (uid: string | null) => {
        setSelectedUid(uid);
        setChosen(new Set());
        setPanel(null);
    };

    // what the tree and the graph show: the topics of each digital twin in a node, and of that the natures, the root,
    // the kinds and the text chosen
    const whole = useMemo(() => (graph ? withTwinTopics(graph) : null), [graph]);
    const byNature = useMemo(() => (whole ? withNature(whole, nature) : null), [whole, nature]);
    const roots = useMemo(() => (byNature ? rootsOf(byNature) : []), [byNature]);
    const root = roots.find((n) => n.nodeUid === rootUid) ?? null;
    const shown = useMemo(() => (byNature ? filteredGraph(treeOf(byNature, root?.nodeUid ?? null), query, kinds) : null), [byNature, root, query, kinds]);
    const searching = query.trim() !== "";
    // a search opens what it finds
    const closed = useMemo(
        () => new Set(searching ? [] : (whole?.nodes ?? []).filter((n) => !opened.has(n.nodeUid)).map((n) => n.nodeUid)),
        [whole, opened, searching],
    );
    const rows = useMemo(() => (shown ? treeRows(shown, closed) : []), [shown, closed]);
    const held = useMemo(() => (shown ? heldCounts(shown) : new Map<string, number>()), [shown]);
    const selected = graph?.nodes.find((n) => n.nodeUid === selectedUid) ?? null;
    const byUid = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.nodeUid, n])), [graph]);
    const counts = graph ? countsOf(treeOf(graph, root?.nodeUid ?? null)) : null;

    // the icons of the assets and the sensors
    const icons = useMemo(() => {
        const out = new Map<string, string>();
        for (const a of assetsTable) if (a.iconSvgString) out.set(`asset ${a.id}`, a.iconSvgString);
        for (const s of sensorsTable) if (s.iconSvgString) out.set(`sensor ${s.sensorUid}`, s.iconSvgString);
        return out;
    }, [assetsTable, sensorsTable]);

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

    // the node chosen is seen: one just made in a closed node opens it, one out of the root shown shows them all
    const revealed = useRef<string | null>(null);
    useEffect(() => {
        if (selectedUid === revealed.current) return;
        if (selectedUid === null) {
            revealed.current = null;
            return;
        }
        if (!whole?.nodes.some((n) => n.nodeUid === selectedUid)) return;
        revealed.current = selectedUid;
        const above = ancestors(whole, selectedUid);
        if (rootUid && !above.some((n) => n.nodeUid === rootUid)) setRootUid(null);
        openNodes(above.slice(1).map((n) => n.nodeUid));
    }, [selectedUid, whole, rootUid]);

    // a folder in a node, or (parent null) a folder of the group, at the top: it classifies root assets
    const newFolder = (parent: GraphNode | null) => {
        if (!groupId) return;
        setPanel({
            type: "name",
            title: parent ? `New folder in ${parent.name}` : "New folder of the group",
            help: parent ? undefined : "At the top: it classifies root assets (a course and its blocks, the zones of a company).",
            label: "Name",
            submit: "Create",
            onSubmit: (name) =>
                send(
                    () => http().post(`${api(groupId)}/folder`, { parentNodeUid: parent?.nodeUid ?? null, name }, axiosAuth(accessToken) as any),
                    (data) => select((data as { nodeUid?: string }).nodeUid ?? parent?.nodeUid ?? null),
                ),
        });
    };
    const rename = (node: GraphNode) => {
        if (!groupId || node.kind !== "folder") return;
        setPanel({
            type: "name",
            title: `Rename the folder ${node.name}`,
            label: "Name",
            initial: node.name,
            submit: "Rename",
            onSubmit: (name) => send(() => http().patch(`${api(groupId)}/node/${node.nodeUid}`, { name }, axiosAuth(accessToken) as any), () => setPanel(null)),
        });
    };
    // deleting nodes: what each one takes with it, said before
    const deletion = (nodes: GraphNode[]): { ok: GraphNode[]; refused: string[]; takes: string[] } => {
        const ok: GraphNode[] = [];
        const refused: string[] = [];
        const takes: string[] = [];
        for (const n of nodes) {
            const kids = graph?.nodes.filter((k) => k.parentUid === n.nodeUid) ?? [];
            if (n.kind === "folder") {
                ok.push(n);
                const up = n.parentUid ? (byUid.get(n.parentUid)?.name ?? "the folder above") : "the top of the group";
                if (kids.length) takes.push(`${n.name}: what it holds (${kids.map((k) => k.name).join(", ")}) goes to ${up}`);
                else takes.push(`${n.name}: empty`);
            } else if (n.kind === "device") {
                if (kids.length) refused.push(`${n.name}: it has topics; move them to another device first`);
                else {
                    ok.push(n);
                    takes.push(`${n.name}: its credentials stop working`);
                }
            } else if (n.kind === "asset" && !isControlRoomNode(n)) {
                ok.push(n);
                const subs = graph?.nodes.filter((k) => k.kind === "asset" && k.isSubasset && assetOfNode(graph, k.nodeUid)?.nodeUid === n.nodeUid) ?? [];
                const parts = [
                    (n.digitalTwinIds?.length ?? 0) > 0 ? "its digital twin with its files" : "",
                    "its devices, topics and sensors, and the measurements they stored",
                    subs.length ? `its subassets (${subs.map((k) => k.name).join(", ")}) become root assets, each with its own digital twin` : "",
                ].filter(Boolean);
                takes.push(`${n.name}: ${parts.join("; ")}`);
            } else if (n.kind === "asset") refused.push(`${n.name}: a control room is deleted from its group`);
            else if (n.kind === "topic") {
                ok.push(n);
                const sensors = kids.filter((k) => k.kind === "sensor");
                takes.push(
                    `${n.name}: ${sensors.length ? `its sensors (${sensors.map((k) => k.name).join(", ")}) and the measurements they stored` : "the messages it stored"}; the pipelines that use ${n.topicRef ?? "it"} stop receiving it`,
                );
            } else if (n.kind === "sensor") {
                ok.push(n);
                takes.push(`${n.name}: the measurements it stored`);
            }
        }
        return { ok, refused, takes };
    };
    const askDelete = (nodes: GraphNode[]) => {
        if (!groupId) return;
        const { ok, refused, takes } = deletion(nodes);
        if (ok.length === 0) {
            setNotice(refused.join(" · ") || "Nothing to delete");
            return;
        }
        setPanel({
            type: "confirm",
            confirmation: {
                title: ok.length === 1 ? `Delete ${ok[0].name}?` : `Delete ${ok.length} nodes?`,
                text: refused.length ? `These stay: ${refused.join(" · ")}` : "This is what it takes:",
                takes,
                action: "Delete",
                danger: true,
                run: async () => {
                    for (const n of ok) {
                        if (n.kind === "asset") {
                            // the asset's own route; the confirmation of this panel covers the measurements it loses
                            try {
                                await http().delete(
                                    `${protocol}://${domainName}/admin_api/asset/${groupId}/id/${n.assetId}?confirmDataLoss=true`,
                                    axiosAuth(accessToken) as any,
                                );
                                ["assets", "digitalTwins", "sensors", "topics", "assetTopics"].forEach((t) => reloadTable(t as never));
                                setReloads((k) => k + 1);
                            } catch (e) {
                                return `${n.name}: ${reason(e)}`;
                            }
                            continue;
                        }
                        if (n.kind === "sensor") {
                            const sensorId = sensorsTable.find((x) => x.sensorUid === n.sensorUid)?.id;
                            if (!sensorId) return `${n.name}: the sensor is not loaded yet`;
                            const problem = await send(() =>
                                http().delete(
                                    `${protocol}://${domainName}/admin_api/sensor/${groupId}/id/${sensorId}?confirmDataLoss=true`,
                                    axiosAuth(accessToken) as any,
                                ),
                            );
                            if (problem) return `${n.name}: ${problem}`;
                            reloadTable("sensors");
                            continue;
                        }
                        if (n.kind === "topic") {
                            const problem = await send(() => http().delete(`${api(groupId)}/topic/${n.nodeUid}`, axiosAuth(accessToken) as any));
                            if (problem) return `${n.name}: ${problem}`;
                            ["topics", "sensors", "assetTopics"].forEach((t) => reloadTable(t as never));
                            continue;
                        }
                        const empty = !graph?.nodes.some((k) => k.parentUid === n.nodeUid);
                        const url =
                            n.kind === "device"
                                ? `${api(groupId)}/device/${n.nodeUid}`
                                : `${api(groupId)}/node/${n.nodeUid}${empty ? "" : "?liftChildren=true"}`;
                        const problem = await send(() => http().delete(url, axiosAuth(accessToken) as any));
                        if (problem) return `${n.name}: ${problem}`;
                    }
                    return null;
                },
            },
            onDone: () => select(ok.length === 1 ? ok[0].parentUid : null),
        });
    };
    // the asset a sensor measures (stage G2d)
    const setMeasures = (assetNodeUid: string) => {
        if (!groupId || !selected || selected.kind !== "sensor") return;
        void write(() => http().put(`${api(groupId)}/measures/${selected.nodeUid}`, { assetNodeUid }, axiosAuth(accessToken) as any));
    };

    // Save as template (stage G3b): a template of the organization with this asset's look, topics, sensors and devices
    const saveAsTemplate = () => {
        if (!groupId || !selected || selected.kind !== "asset" || !selected.assetId) return;
        const asset = selected;
        setPanel({
            type: "name",
            title: `Save ${asset.name} as a template`,
            help: "A template of the organization with its look, topics, sensors, devices, folders, subassets and digital twin.",
            label: "Name of the template",
            initial: asset.name.slice(0, 40),
            maxLength: 40,
            submit: "Save",
            allowInitial: true,
            onSubmit: async (type) => {
                try {
                    const { data } = await http().post(
                        `${protocol}://${domainName}/admin_api/asset_type_from_asset/${groupId}/${asset.assetId}`,
                        { type },
                        axiosAuth(accessToken) as any,
                    );
                    toast.success((data as { message?: string }).message ?? "Template saved");
                    reloadTable("assetTypes");
                    setPanel(null);
                    return null;
                } catch (e) {
                    return reason(e);
                }
            },
        });
    };

    // the devices (stage G2b): a new one under an asset, rename, disable, a new password, delete one without topics
    const deviceUrl = (n: GraphNode) => `${api(groupId as number)}/device/${n.nodeUid}`;
    const deviceActions: DeviceActions = {
        create: (asset?: GraphNode) => {
            const parent = asset ?? selected;
            if (!groupId || !parent || parent.kind !== "asset") return;
            setPanel({
                type: "name",
                title: `New device of ${parent.name}`,
                help: "It connects with its own credentials (Give a password) and publishes in the topics under it.",
                label: "Name",
                initial: `${parent.name} · `,
                maxLength: 180,
                submit: "Create",
                onSubmit: (name) =>
                    send(
                        () => http().post(`${api(groupId)}/device`, { assetNodeUid: parent.nodeUid, name }, axiosAuth(accessToken) as any),
                        (data) => select((data as { nodeUid?: string }).nodeUid ?? parent.nodeUid),
                    ),
            });
        },
        rename: () => {
            if (!groupId || !selected || selected.kind !== "device") return;
            const device = selected;
            setPanel({
                type: "name",
                title: `Rename the device ${device.name}`,
                label: "Name",
                initial: device.name,
                maxLength: 180,
                submit: "Rename",
                onSubmit: (name) => send(() => http().patch(deviceUrl(device), { name }, axiosAuth(accessToken) as any), () => setPanel(null)),
            });
        },
        toggleDisabled: () => {
            if (!groupId || !selected || selected.kind !== "device") return;
            const device = selected;
            const isDisabled = !device.deviceDisabled;
            const run = () => send(() => http().patch(deviceUrl(device), { isDisabled }, axiosAuth(accessToken) as any));
            if (!isDisabled) {
                void write(() => http().patch(deviceUrl(device), { isDisabled }, axiosAuth(accessToken) as any));
                return;
            }
            setPanel({
                type: "confirm",
                confirmation: {
                    title: `Disable ${device.name}?`,
                    text: "It will not be able to connect (a connection it has open goes on until it reconnects).",
                    action: "Disable",
                    danger: true,
                    run,
                },
                onDone: () => setPanel(null),
            });
        },
        password: () => {
            if (!groupId || !selected || selected.kind !== "device") return;
            const device = selected;
            const give = async (): Promise<string | null> => {
                try {
                    const { data } = await http().post(`${deviceUrl(device)}/password`, {}, axiosAuth(accessToken) as any);
                    const { username, password } = data as { username: string; password: string };
                    setCredentials({ device: device.name, username, password });
                    setReloads((n) => n + 1);
                    return null;
                } catch (e) {
                    return reason(e);
                }
            };
            if (!device.deviceHasCredentials) {
                void give().then((problem) => problem && setNotice(problem));
                return;
            }
            setPanel({
                type: "confirm",
                confirmation: {
                    title: `A new password for ${device.name}?`,
                    text: "The one it has stops working.",
                    action: "New password",
                    danger: true,
                    run: give,
                },
                onDone: () => setPanel(null),
            });
        },
        remove: () => {
            if (selected?.kind === "device") askDelete([selected]);
        },
    };

    const setColor = (color: string | null) => {
        if (!groupId || !selected) return;
        const props = { ...selected.props };
        if (color) props.color = color;
        else delete props.color;
        void write(() => http().patch(`${api(groupId)}/node/${selected.nodeUid}/props`, { props }, axiosAuth(accessToken) as any));
    };
    const reorder = (step: -1 | 1) => {
        if (!groupId || !selected || !graph) return;
        const siblings = graph.nodes.filter((n) => n.parentUid === selected.parentUid).sort((a, b) => a.position - b.position);
        const at = siblings.findIndex((n) => n.nodeUid === selected.nodeUid);
        const to = at + step;
        if (to < 0 || to >= siblings.length) return;
        void write(() =>
            http().post(`${api(groupId)}/move`, { nodeUid: selected.nodeUid, parentNodeUid: selected.parentUid, position: to }, axiosAuth(accessToken) as any),
        );
    };

    // a move; a root asset made a subasset loses its digital twin: one with work in it is confirmed first (stage G4b)
    const moveNode = async (node: GraphNode, parentUid: string | null, position?: number, dropTwins = false): Promise<string | null> => {
        if (!groupId) return null;
        try {
            const { data } = await http().post(
                `${api(groupId)}/move`,
                { nodeUid: node.nodeUid, parentNodeUid: parentUid, ...(position !== undefined ? { position } : {}), ...(dropTwins ? { dropTwins } : {}) },
                axiosAuth(accessToken) as any,
            );
            if (data && Array.isArray((data as AssetGraph).nodes)) setGraph(data as AssetGraph);
            // where it went is seen
            if (parentUid) openNodes([parentUid]);
            const warnings = (data as { warnings?: string[] }).warnings;
            if (warnings?.length) setNotice(warnings.join(" · "));
            reloadTable("digitalTwins");
            return null;
        } catch (e) {
            const data = (e as AxiosError<{ message?: string; twins?: string[] }>)?.response?.data;
            if (data?.twins?.length) {
                setPanel({
                    type: "confirm",
                    confirmation: {
                        title: `Make ${node.name} a subasset?`,
                        text: "A subasset has no digital twin of its own: these go, with their pipelines, viewers and files.",
                        takes: data.twins,
                        action: "Delete them and move",
                        danger: true,
                        run: () => moveNode(node, parentUid, position, true),
                    },
                    onDone: () => setPanel(null),
                });
                return null;
            }
            return reason(e);
        }
    };

    // dragging a node onto another (or onto the top: a root asset)
    const problem = dragUid && graph && targetUid !== undefined ? dropProblem(graph, dragUid, targetUid) : null;
    const onDragOver = (e: DragEvent, uid: string | null) => {
        if (!dragUid || !graph) return;
        if (dropProblem(graph, dragUid, uid) === null) e.preventDefault();
        setTargetUid(uid);
    };
    const onDrop = (e: DragEvent, uid: string | null) => {
        e.preventDefault();
        const nodeUid = dragUid;
        setDragUid(null);
        setTargetUid(undefined);
        if (!groupId || !graph || !nodeUid) return;
        const node = byUid.get(nodeUid);
        if (!node || node.parentUid === uid) return;
        const why = dropProblem(graph, nodeUid, uid);
        if (why) {
            setNotice(why);
            return;
        }
        // several chosen: each one that may go there, in order
        if (chosen.has(nodeUid) || (several && chosenNodes.some((n) => n.nodeUid === nodeUid))) {
            const moving = chosenNodes.filter((n) => n.parentUid !== uid && dropProblem(graph, n.nodeUid, uid) === null);
            void (async () => {
                const problems: string[] = [];
                for (const n of moving) {
                    const problem = await moveNode(n, uid);
                    if (problem) problems.push(`${n.name}: ${problem}`);
                }
                const left = chosenNodes.length - moving.length;
                if (problems.length || left) setNotice([...problems, ...(left ? [`${left} of the nodes chosen cannot go there`] : [])].join(" · "));
            })();
            return;
        }
        void moveNode(node, uid).then((problem) => problem && setNotice(problem));
    };
    const draggable = (n: GraphNode) => isAdmin && (n.kind === "folder" || n.kind === "asset" || isDeviceTopic(n));

    // the nodes chosen: the selected one and those added with Ctrl or Shift
    const chosenNodes = useMemo(() => {
        const uids = new Set(chosen);
        if (selectedUid) uids.add(selectedUid);
        return [...uids].map((u) => byUid.get(u)).filter((n): n is GraphNode => !!n);
    }, [chosen, selectedUid, byUid]);
    const clickRow = (e: ReactMouseEvent, uid: string) => {
        if (!byUid.has(uid)) {
            // the node of the topics of a digital twin: it only opens and closes
            toggle(uid);
            return;
        }
        if (e.ctrlKey || e.metaKey) {
            setPanel(null);
            setChosen((now) => {
                const next = new Set(now);
                if (selectedUid && selectedUid !== uid) next.add(selectedUid);
                if (next.has(uid)) next.delete(uid);
                else next.add(uid);
                return next;
            });
            setSelectedUid(null);
            return;
        }
        if (e.shiftKey && (selectedUid || chosen.size)) {
            setPanel(null);
            const anchor = selectedUid ?? [...chosen][chosen.size - 1];
            const order = rows.map((r) => r.node.nodeUid).filter((u) => byUid.has(u));
            const a = order.indexOf(anchor);
            const b = order.indexOf(uid);
            if (a >= 0 && b >= 0) {
                setChosen(new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1)));
                setSelectedUid(null);
                return;
            }
        }
        select(uid);
    };
    const several = chosenNodes.length > 1;
    const menuNode = menu?.uid ? (whole?.nodes.find((n) => n.nodeUid === menu.uid) ?? null) : null;

    // the menu of a node (the … button, the right button) or of the top (uid null). Who is not an administrator, and the
    // node of the topics of a digital twin, have only what opens and closes the nodes
    const openMenu = (e: ReactMouseEvent, uid: string | null) => {
        if (!graph || (!isAdmin && !uid)) return;
        e.preventDefault();
        e.stopPropagation();
        if (uid && (!isAdmin || !byUid.has(uid)) && !held.has(uid)) return;
        if (uid && byUid.has(uid) && !chosen.has(uid)) {
            setSelectedUid(uid);
            setChosen(new Set());
            setPanel(null);
        }
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const atButton = e.type === "click";
        setMenu({ x: atButton ? r.right - 170 : e.clientX, y: atButton ? r.bottom + 2 : e.clientY, uid });
    };
    const add = (kind: AddKind, parent: GraphNode | null) => {
        if (!groupId || !graph) return;
        if (kind === "folder") newFolder(parent);
        else if (kind === "device" && parent?.kind === "asset") deviceActions.create(parent);
        else if (kind === "asset" || kind === "subasset") {
            const rootAsset = parent === null ? null : parent.kind === "asset" ? parent : (assetOfNode(graph, parent.nodeUid) ?? null);
            setChosen(new Set());
            setPanel({ type: "asset", mode: { type: "create", groupId, parent, rootAsset } });
        } else if (kind === "topic" && (parent?.kind === "device" || parent?.kind === "asset")) {
            setPanel({ type: "topic", mode: { type: "create", groupId, parent } });
        } else if (kind === "sensor" && parent?.kind === "topic") {
            setPanel({ type: "sensor", mode: { type: "create", groupId, topic: parent } });
        }
    };
    const editAsset = (node: GraphNode) => groupId && setPanel({ type: "asset", mode: { type: "edit", groupId, node } });
    // the form of a node: asset, topic or sensor (stage G4c)
    const editNode = (node: GraphNode) => {
        if (!groupId) return;
        if (node.kind === "asset") editAsset(node);
        else if (node.kind === "topic") setPanel({ type: "topic", mode: { type: "edit", groupId, node } });
        else if (node.kind === "sensor") setPanel({ type: "sensor", mode: { type: "edit", groupId, node } });
    };
    const openTwin = (node: GraphNode) => {
        const twinId = node.digitalTwinIds?.[0];
        if (!twinId || !node.assetId) return;
        requestOpenTwin(Number(node.assetId), twinId);
        navigate("/platform_assistant");
    };
    const twinSettings = (node: GraphNode) => {
        const twinId = node.digitalTwinIds?.[0];
        if (twinId) setPanel({ type: "twin", digitalTwinId: twinId });
    };
    const menuActions = (node: GraphNode | null): MenuAction[] => {
        if (!node) return [];
        const many = several && chosen.has(node.nodeUid);
        const folds = foldActions(many ? chosenNodes.map((n) => n.nodeUid) : [node.nodeUid]);
        if (!isAdmin || !byUid.has(node.nodeUid)) return folds;
        if (many) {
            return [...folds, { label: `Delete the ${chosenNodes.length} nodes chosen…`, run: () => askDelete(chosenNodes) }];
        }
        const out: MenuAction[] = [...folds];
        if (node.kind === "folder") out.push({ label: "Rename…", run: () => rename(node) });
        if ((node.kind === "asset" && !isControlRoomNode(node)) || node.kind === "topic" || node.kind === "sensor") {
            out.push({ label: "Edit…", run: () => editNode(node) });
        }
        if (node.kind === "sensor") out.push({ label: "Measurements", run: () => setPanel({ type: "measurements", sensorUid: node.sensorUid ?? "" }) });
        if (node.kind === "asset" && (node.digitalTwinIds?.length ?? 0) > 0) out.push({ label: "Open the digital twin", run: () => openTwin(node) });
        const { ok, refused } = deletion([node]);
        out.push({ label: "Delete…", run: () => askDelete([node]), disabled: ok.length ? undefined : refused[0] });
        return out;
    };

    const arrowRef = useRef<(e: ReactMouseEvent, uid: string) => void>(() => undefined);
    const flow = useMemo(() => {
        if (!graph || !shown || view !== "graph") return { nodes: [] as Node[], edges: [] as Edge[] };
        const drawn = openGraph(shown, closed);
        const places = graphLayout(drawn);
        const nodes: Node[] = drawn.nodes.map((n) => {
            const color = nodeColor(n);
            const isSelected = n.nodeUid === selectedUid || chosen.has(n.nodeUid);
            const holds = held.get(n.nodeUid) ?? 0;
            const open = !closed.has(n.nodeUid);
            return {
                id: n.nodeUid,
                position: places.get(n.nodeUid) ?? { x: 0, y: 0 },
                data: {
                    label: (
                        <FlowLabel title={isTwinTopics(n) ? TWIN_TOPICS_HELP : `${kindText(n)} · ${n.name}`}>
                            <NodeIcon node={n} icons={icons} size={18} />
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
                    border: `1px ${isTwinTopics(n) ? "dashed" : "solid"} ${color}`,
                    boxShadow: isSelected ? `0 0 0 3px ${SELECTED_COLOR}` : "none",
                },
                sourcePosition: "right" as never,
                targetPosition: "left" as never,
            };
        });
        const edges: Edge[] = drawn.edges
            .filter((e) => e.relation === "contains" || measuresAnother(graph, e.childUid) !== null)
            .map((e) => ({
                id: `${e.relation}-${e.parentUid}-${e.childUid}`,
                source: e.relation === "measures" ? e.childUid : e.parentUid,
                target: e.relation === "measures" ? e.parentUid : e.childUid,
                animated: e.relation === "measures",
                style: e.relation === "measures" ? { stroke: c.accentText, strokeDasharray: "4 3" } : { stroke: c.textMuted },
            }));
        return { nodes, edges };
    }, [graph, shown, closed, held, icons, view, selectedUid, chosen]);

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
        // the first time, or back from the tree, the graph fits by itself
        if (!shownKey || !fittedKey.current) {
            fittedKey.current = shownKey;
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
        // by its places: the fitView of React Flow waits for a change of the nodes that does not come here
        const xs = flow.nodes.map((n) => n.position.x);
        const ys = flow.nodes.map((n) => n.position.y);
        if (xs.length === 0) return;
        const [left, top] = [Math.min(...xs), Math.min(...ys)];
        const [w, h] = [Math.max(...xs) + NODE_WIDTH - left, Math.max(...ys) + NODE_HEIGHT - top];
        // a few nodes are not drawn huge
        const [width, height] = [Math.max(w, 900), Math.max(h, 500)];
        void flowRef.current?.fitBounds({ x: left - (width - w) / 2, y: top - (height - h) / 2, width, height }, { padding: 0.1, duration: 200 });
    }, [shownKey, flow]);

    const kindsShown = (kind: NodeKind, on: boolean) =>
        setKinds((k) => {
            const next = new Set(k);
            if (on) next.add(kind);
            else next.delete(kind);
            return next;
        });

    return (
        <Page>
            <Toolbar>
                <h1>Asset graph</h1>
                <select aria-label="Group" value={groupId ?? ""}
                    onChange={(e) => {
                        setGroupId(Number(e.target.value));
                        setRootUid(null);
                    }}
                >
                    {groupsManaged.map((g) => (
                        <option key={g.id} value={g.id}>
                            {g.acronym ? `${g.acronym} · ${g.name}` : g.name}
                        </option>
                    ))}
                </select>
                <button type="button" aria-pressed={view === "tree"} onClick={() => setView("tree")}>
                    <ListTree size={14} /> Tree
                </button>
                <button type="button" aria-pressed={view === "graph"} onClick={() => setView("graph")}>
                    <Network size={14} /> Graph
                </button>
                <button type="button" onClick={toggleAll} disabled={searching || held.size === 0} title="Open or close all the nodes shown">
                    {allOpen ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />} {allOpen && held.size > 0 ? "Collapse all" : "Expand all"}
                </button>
                <button type="button" onClick={() => setReloads((n) => n + 1)}>
                    <RefreshCw size={14} /> Refresh
                </button>
                {isAdmin && (
                    <>
                        <button type="button" onClick={() => newFolder(null)} title="A folder of the group, at the top: it classifies root assets (a course and its blocks, the zones of a company)">
                            <FolderPlus size={14} /> New group folder
                        </button>
                        <button type="button" aria-haspopup="menu" onClick={(e) => openMenu(e, null)} title="What can be made at the top of the group">
                            <Plus size={14} /> New
                        </button>
                    </>
                )}
            </Toolbar>
            <Toolbar>
                <select aria-label="Root asset or folder" value={root?.nodeUid ?? ""} onChange={(e) => {
                        setRootUid(e.target.value || null);
                        // the one shown alone, with what it holds
                        if (e.target.value) openNodes([e.target.value]);
                    }}
                    style={{ maxWidth: 280 }}>
                    <option value="">All root assets and folders</option>
                    {roots.map((n) => (
                        <option key={n.nodeUid} value={n.nodeUid}>
                            {n.name}
                            {n.kind === "folder" ? " (folder)" : ""}
                        </option>
                    ))}
                </select>
                <input type="search" aria-label="Search the graph" placeholder="Search by name or uid" value={query} onChange={(e) => setQuery(e.target.value)} />
                <select aria-label="Nature of the assets" value={nature} onChange={(e) => setNature(e.target.value as NatureFilter)}>
                    <option value="all">Physical and conceptual</option>
                    <option value="physical">Physical</option>
                    <option value="conceptual">Conceptual</option>
                </select>
                {NODE_KINDS.map((kind) => (
                    <label key={kind} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <input type="checkbox" checked={kinds.has(kind)} onChange={(e) => kindsShown(kind, e.target.checked)} />
                        <KindIcon kind={kind} />
                        {KIND_LABELS[kind]}s
                    </label>
                ))}
                {counts && (
                    <Counts>
                        {counts.asset} assets ({counts.subassets} subassets{counts.conceptual > 0 ? `, ${counts.conceptual} conceptual` : ""}), {counts.folder} folders, {counts.device} devices, {counts.topic} topics,{" "}
                        {counts.sensor} sensors
                    </Counts>
                )}
            </Toolbar>
            {error && <Message $error>{error}</Message>}
            {notice && (
                <Message $error role="alert">
                    {notice}
                </Message>
            )}
            <Body>
                <Left>
                    <Main aria-label={view === "tree" ? "Tree of the asset graph" : "Graph of the assets"} onContextMenu={(e) => openMenu(e, null)}>
                        {!graph ? (
                            <Message style={{ padding: 12 }}>{groupsManaged.length === 0 ? "You are in no group." : "Loading…"}</Message>
                        ) : view === "graph" ? (
                            <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}>
                                <ReactFlow
                                    style={{ flex: 1, minHeight: 0 }}
                                    nodes={flow.nodes}
                                    edges={flow.edges}
                                    fitView
                                    fitViewOptions={{ maxZoom: 1 }}
                                    nodesDraggable={false}
                                    nodesConnectable={false}
                                    // Shift is for choosing nodes and for the arrows, not for a selection box
                                    selectionKeyCode={null}
                                    onNodeClick={(e, node) => clickRow(e as unknown as ReactMouseEvent, node.id)}
                                    onNodeContextMenu={(e, node) => openMenu(e as unknown as ReactMouseEvent, node.id)}
                                    onInit={(instance) => {
                                        flowRef.current = instance;
                                    }}
                                    colorMode="dark"
                                >
                                    <Background />
                                    <Controls showInteractive={false} />
                                </ReactFlow>
                                {flow.nodes.length === 0 && <Message style={{ position: "absolute", top: 0, left: 0, padding: 12 }}>Nothing matches.</Message>}
                                <Legend role="note" aria-label="Legend of the graph">
                                    {LEGEND_KINDS.map((kind) => (
                                        <span key={kind}>
                                            <KindIcon kind={kind} /> {kind === "subasset" ? "Subasset" : KIND_LABELS[kind]}
                                        </span>
                                    ))}
                                    <span>
                                        <i style={{ borderTop: `1px solid ${c.textMuted}` }} /> contains
                                    </span>
                                    <span>
                                        <i style={{ borderTop: `2px dashed ${c.accentText}` }} /> measures another asset
                                    </span>
                                    <span>
                                        <i style={{ height: 8, borderRadius: 2, boxShadow: `0 0 0 2px ${SELECTED_COLOR}` }} /> selected
                                    </span>
                                </Legend>
                            </div>
                        ) : (
                            <div role="tree">
                                {isAdmin && dragUid && (
                                    <Top $target={targetUid === null} onDragOver={(e) => onDragOver(e, null)} onDrop={(e) => onDrop(e, null)}>
                                        Drop here to put it at the top: a root asset, or a folder of the group
                                    </Top>
                                )}
                                {rows.length === 0 && <Message style={{ padding: 12 }}>Nothing matches.</Message>}
                                {rows.map(({ node, depth, hasChildren }) => {
                                    const open = !closed.has(node.nodeUid);
                                    return (
                                        <Row
                                            key={node.nodeUid}
                                            role="treeitem"
                                            aria-selected={node.nodeUid === selectedUid || chosen.has(node.nodeUid)}
                                            aria-expanded={hasChildren ? open : undefined}
                                            $depth={depth}
                                            $selected={node.nodeUid === selectedUid || chosen.has(node.nodeUid)}
                                            $target={!!dragUid && targetUid === node.nodeUid && problem === null}
                                            draggable={draggable(node)}
                                            onDragStart={(e) => {
                                                e.dataTransfer.effectAllowed = "move";
                                                setDragUid(node.nodeUid);
                                            }}
                                            onDragEnd={() => {
                                                setDragUid(null);
                                                setTargetUid(undefined);
                                            }}
                                            onDragOver={(e) => onDragOver(e, node.nodeUid)}
                                            onDrop={(e) => onDrop(e, node.nodeUid)}
                                            onClick={(e) => clickRow(e, node.nodeUid)}
                                            onDoubleClick={() => hasChildren && !isTwinTopics(node) && toggle(node.nodeUid)}
                                            onContextMenu={(e) => openMenu(e, node.nodeUid)}
                                            title={dragUid && targetUid === node.nodeUid && problem ? problem : isTwinTopics(node) ? TWIN_TOPICS_HELP : undefined}
                                        >
                                            <span
                                                className="toggle"
                                                title={hasChildren ? `${open ? "Close" : "Open"} · Shift+click: with everything below` : undefined}
                                                // (Shift + click would select the text of the rows)
                                                onMouseDown={(e) => e.shiftKey && e.preventDefault()}
                                                onClick={(e) => (hasChildren ? clickArrow(e, node.nodeUid) : e.stopPropagation())}
                                            >
                                                {hasChildren ? open ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}
                                            </span>
                                            <NodeIcon node={node} icons={icons} size={14} />
                                            <span className="name">{node.name}</span>
                                            {isTwinTopics(node) && <span className="tag">{held.get(node.nodeUid)}</span>}
                                            {node.kind === "asset" && node.isSubasset && <span className="tag">subasset</span>}
                                            {isConceptualNode(node) && <span className="tag">conceptual</span>}
                                            {node.kind === "topic" && node.topicType && <span className="tag">{node.topicType}</span>}
                                            {node.kind === "sensor" && node.sensorType && <span className="tag">{node.sensorType}</span>}
                                            {node.kind === "folder" && node.parentUid === null && <span className="tag">group</span>}
                                            {node.kind === "asset" && (node.digitalTwinIds?.length ?? 0) > 0 && <span className="tag">digital twin</span>}
                                            {(isAdmin ? !isTwinTopics(node) : hasChildren) && (
                                                <button
                                                    type="button"
                                                    className="more"
                                                    aria-label={isAdmin ? `Make or do in ${node.name}` : `Open or close what is in ${node.name}`}
                                                    aria-haspopup="menu"
                                                    aria-expanded={menu?.uid === node.nodeUid}
                                                    onClick={(e) => openMenu(e, node.nodeUid)}
                                                >
                                                    <MoreHorizontal size={14} />
                                                </button>
                                            )}
                                        </Row>
                                    );
                                })}
                            </div>
                        )}
                    </Main>
                    <div ref={setMapArea} />
                </Left>
                <Side aria-label="Details of the node" $wide={panel?.type === "twin" || panel?.type === "measurements"}>
                    {credentials && (
                        <Credentials role="dialog" aria-label="Credentials of the device">
                            <strong>{credentials.device}</strong>
                            <p>It connects by NATS or MQTT with this username and password. The password is shown only now: keep it.</p>
                            {(["username", "password"] as const).map((k) => (
                                <div key={k} className="secret">
                                    <span>{k === "username" ? "Username" : "Password"}</span>
                                    <code>{credentials[k]}</code>
                                    <button type="button" aria-label={`Copy the ${k}`} onClick={() => void navigator.clipboard?.writeText(credentials[k])}>
                                        <Copy size={12} />
                                    </button>
                                </div>
                            ))}
                            <button type="button" onClick={() => setCredentials(null)}>
                                Done
                            </button>
                        </Credentials>
                    )}
                    {panel?.type === "asset" ? (
                        <GraphAssetForm
                            key={JSON.stringify(panel.mode.type === "create" ? [panel.mode.parent?.nodeUid, panel.mode.rootAsset?.nodeUid] : panel.mode.node.nodeUid)}
                            mode={panel.mode}
                            mapArea={mapArea}
                            onCancel={() => setPanel(null)}
                            onDone={(nodeUid) => {
                                setReloads((n) => n + 1);
                                if (nodeUid) select(nodeUid);
                                else setPanel(null);
                            }}
                        />
                    ) : panel?.type === "topic" ? (
                        <GraphTopicForm
                            key={panel.mode.type === "create" ? `t+${panel.mode.parent.nodeUid}` : panel.mode.node.nodeUid}
                            mode={panel.mode}
                            onCancel={() => setPanel(null)}
                            onDone={(nodeUid) => {
                                setReloads((n) => n + 1);
                                if (nodeUid) select(nodeUid);
                                else setPanel(null);
                            }}
                        />
                    ) : panel?.type === "sensor" && graph ? (
                        <GraphSensorForm
                            key={panel.mode.type === "create" ? `s+${panel.mode.topic.nodeUid}` : panel.mode.node.nodeUid}
                            mode={panel.mode}
                            graph={graph}
                            onCancel={() => setPanel(null)}
                            onDone={(nodeUid) => {
                                const topicUid = panel.mode.type === "create" ? panel.mode.topic.nodeUid : null;
                                setReloads((n) => n + 1);
                                select(nodeUid ?? topicUid);
                            }}
                        />
                    ) : panel?.type === "measurements" && groupId ? (
                        <GraphSensorMeasurements sensorUid={panel.sensorUid} groupId={groupId} onClose={() => setPanel(null)} />
                    ) : panel?.type === "twin" ? (
                        <GraphTwinSettings digitalTwinId={panel.digitalTwinId} onClose={() => setPanel(null)} />
                    ) : panel?.type === "name" ? (
                        <NameForm key={panel.title} {...panel} onCancel={() => setPanel(null)} />
                    ) : panel?.type === "confirm" ? (
                        <ConfirmPanel key={panel.confirmation.title} confirmation={panel.confirmation} onDone={panel.onDone} onCancel={() => setPanel(null)} />
                    ) : several ? (
                        <>
                            <h2>{chosenNodes.length} nodes chosen</h2>
                            <ul style={{ margin: 0, paddingLeft: 18, maxHeight: 260, overflow: "auto" }}>
                                {chosenNodes.map((n) => (
                                    <li key={n.nodeUid}>
                                        {n.name} <span style={{ color: c.textMuted }}>({KIND_LABELS[n.kind].toLowerCase()})</span>
                                    </li>
                                ))}
                            </ul>
                            {isAdmin && (
                                <>
                                    <Message>Drag one of them to move all those that may go there.</Message>
                                    <div className="actions">
                                        <button type="button" onClick={() => askDelete(chosenNodes)} disabled={deletion(chosenNodes).ok.length === 0}>
                                            <Trash2 size={14} /> Delete…
                                        </button>
                                        <button type="button" onClick={() => setChosen(new Set())}>
                                            Clear the choice
                                        </button>
                                    </div>
                                </>
                            )}
                        </>
                    ) : !selected || !graph ? (
                        <Message>
                            Choose a node to see it.
                            {isAdmin &&
                                " Make things with the … button of a row or the right button (New at the top). Drag an asset onto another to make it its subasset, or onto a folder to put it there; a device topic onto another device of its asset. Ctrl or Shift choose several. Folders at the top are the group's: they classify root assets."}
                        </Message>
                    ) : (
                        <NodeDetails
                            node={selected}
                            graph={graph}
                            parent={selected.parentUid ? (byUid.get(selected.parentUid) ?? null) : null}
                            isAdmin={isAdmin}
                            isEditor={isEditor}
                            onNewFolder={() => newFolder(selected)}
                            onRename={() => rename(selected)}
                            onDelete={() => askDelete([selected])}
                            onColor={setColor}
                            onReorder={reorder}
                            onSelect={setSelectedUid}
                            device={deviceActions}
                            onMeasures={setMeasures}
                            onSaveTemplate={saveAsTemplate}
                            onEditAsset={() => editNode(selected)}
                            onMeasurements={() => setPanel({ type: "measurements", sensorUid: selected.sensorUid ?? "" })}
                            onOpenTwin={() => openTwin(selected)}
                            onTwinSettings={() => twinSettings(selected)}
                        />
                    )}
                </Side>
            </Body>
            {menu && graph && (
                <NodeMenu
                    x={menu.x}
                    y={menu.y}
                    title={menu.uid ? (menuNode?.name ?? "") : "The top of the group"}
                    options={!isAdmin || (menu.uid && (!byUid.has(menu.uid) || (several && chosen.has(menu.uid)))) ? [] : addOptions(graph, menu.uid ? (byUid.get(menu.uid) ?? null) : null)}
                    canMake={(kind) => MAKES.has(kind)}
                    onAdd={(kind) => add(kind, menu.uid ? (byUid.get(menu.uid) ?? null) : null)}
                    actions={menuActions(menuNode)}
                    onClose={() => setMenu(null)}
                />
            )}
        </Page>
    );
};

interface DeviceActions {
    create: (asset?: GraphNode) => void;
    rename: () => void;
    toggleDisabled: () => void;
    password: () => void;
    remove: () => void;
}

const Credentials = styled.div`
    border: 1px solid ${c.accent};
    border-radius: 6px;
    padding: 10px;
    margin-bottom: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 13px;
    p {
        margin: 0;
        color: ${c.textMuted};
    }
    .secret {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .secret span {
        width: 70px;
        color: ${c.textMuted};
    }
    .secret code {
        flex: 1;
        word-break: break-all;
        user-select: all;
    }
`;

const NodeDetails: FC<{
    node: GraphNode;
    graph: AssetGraph;
    parent: GraphNode | null;
    isAdmin: boolean;
    isEditor: boolean;
    onNewFolder: () => void;
    onRename: () => void;
    onDelete: () => void;
    onColor: (color: string | null) => void;
    onReorder: (step: -1 | 1) => void;
    onSelect: (uid: string) => void;
    device: DeviceActions;
    onMeasures: (assetNodeUid: string) => void;
    onSaveTemplate: () => void;
    onEditAsset: () => void;
    onMeasurements: () => void;
    onOpenTwin: () => void;
    onTwinSettings: () => void;
}> = ({
    node,
    graph,
    parent,
    isAdmin,
    isEditor,
    onNewFolder,
    onRename,
    onDelete,
    onColor,
    onReorder,
    onSelect,
    device,
    onMeasures,
    onSaveTemplate,
    onEditAsset,
    onMeasurements,
    onOpenTwin,
    onTwinSettings,
}) => {
    const color = colorOf(node);
    const measures = measuresOf(graph, node.nodeUid);
    const another = node.kind === "sensor" ? measuresAnother(graph, node.nodeUid) : null;
    const ownAsset = node.kind === "sensor" ? assetOfNode(graph, node.nodeUid) : undefined;
    const children = graph.nodes.filter((n) => n.parentUid === node.nodeUid).length;
    const canHoldFolders = node.kind === "folder" || (node.kind === "asset" && !isControlRoomNode(node));
    return (
        <>
            <h2>{node.name}</h2>
            <dl>
                <dt>Kind</dt>
                <dd>
                    {node.kind === "asset" && node.isSubasset
                        ? "Subasset"
                        : isControlRoomNode(node)
                          ? "Control room"
                          : node.kind === "folder" && node.parentUid === null
                            ? "Folder of the group"
                            : KIND_LABELS[node.kind]}
                </dd>
                {node.kind === "asset" && !isControlRoomNode(node) && (
                    <>
                        <dt>Nature</dt>
                        <dd>{isConceptualNode(node) ? "Conceptual (without position)" : "Physical"}</dd>
                    </>
                )}
                {parent && (
                    <>
                        <dt>In</dt>
                        <dd>
                            <a href="#" onClick={(e) => (e.preventDefault(), onSelect(parent.nodeUid))} style={{ color: c.accentText }}>
                                {parent.name}
                            </a>
                        </dd>
                    </>
                )}
                {(node.assetUid || node.deviceUid || node.topicUid || node.sensorUid) && (
                    <>
                        <dt>Uid</dt>
                        <dd>{node.assetUid || node.deviceUid || node.topicUid || node.sensorUid}</dd>
                    </>
                )}
                {node.kind === "device" && (
                    <>
                        <dt>Connects as</dt>
                        <dd>
                            <code>dev_{node.deviceUid}</code>
                        </dd>
                        <dt>Password</dt>
                        <dd>{node.deviceHasCredentials ? "Given" : "None yet: it cannot connect"}</dd>
                        {node.deviceDisabled && (
                            <>
                                <dt>State</dt>
                                <dd>Disabled</dd>
                            </>
                        )}
                    </>
                )}
                {node.kind === "topic" && (
                    <>
                        <dt>Topic</dt>
                        <dd>
                            {node.topicType}
                            {node.topicRef ? ` · ${node.topicRef}` : ""}
                        </dd>
                    </>
                )}
                {node.kind === "sensor" && (
                    <>
                        <dt>Sensor</dt>
                        <dd>
                            {node.sensorRef}
                            {node.sensorType ? ` · ${node.sensorType}` : ""}
                        </dd>
                    </>
                )}
                {node.assetType && (
                    <>
                        <dt>Type</dt>
                        <dd>{node.assetType}</dd>
                    </>
                )}
                {node.kind === "asset" && !isConceptualNode(node) && Number.isFinite(node.longitude) && Number.isFinite(node.latitude) && (
                    <>
                        <dt>{node.isSubasset ? "Base" : "Position"}</dt>
                        <dd>
                            {node.latitude?.toFixed(5)}, {node.longitude?.toFixed(5)}
                        </dd>
                    </>
                )}
                {node.kind === "asset" && (
                    <>
                        <dt>Digital twin</dt>
                        <dd>{(node.digitalTwinIds?.length ?? 0) > 0 ? "Yes" : node.isSubasset ? "No (that of its root asset)" : "No"}</dd>
                    </>
                )}
                <dt>Holds</dt>
                <dd>{children}</dd>
                {measures.sensors.length > 0 && (
                    <>
                        <dt>Measured by</dt>
                        <dd>{measures.sensors.map((s) => s.name).join(", ")}</dd>
                    </>
                )}
                {node.kind === "sensor" && isAdmin ? (
                    <>
                        <dt>{another ? "Measures another asset" : "Measures"}</dt>
                        <dd>
                            <select
                                aria-label="Asset the sensor measures"
                                value={measures.assets[0]?.nodeUid ?? ""}
                                onChange={(e) => e.target.value && onMeasures(e.target.value)}
                            >
                                {measures.assets.length === 0 && <option value="">—</option>}
                                {measuresCandidates(graph, node.nodeUid).map((a) => (
                                    <option key={a.nodeUid} value={a.nodeUid}>
                                        {a.name}
                                        {a.nodeUid === ownAsset?.nodeUid ? " (its own asset)" : a.isSubasset ? " (subasset)" : ""}
                                    </option>
                                ))}
                            </select>
                        </dd>
                    </>
                ) : (
                    measures.assets.length > 0 && (
                        <>
                            <dt>{another ? "Measures another asset" : "Measures"}</dt>
                            <dd>{measures.assets.map((a) => a.name).join(", ")}</dd>
                        </>
                    )
                )}
            </dl>
            {isEditor && (
                <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    Colour
                    <input type="color" aria-label="Colour of the node" value={nodeColor(node)} onChange={(e) => onColor(e.target.value)} />
                    {color && (
                        <button type="button" onClick={() => onColor(null)}>
                            None
                        </button>
                    )}
                </label>
            )}
            {node.kind === "asset" && (node.digitalTwinIds?.length ?? 0) > 0 && (
                <div className="actions">
                    <button type="button" onClick={onOpenTwin}>
                        <ExternalLink size={14} /> Open the digital twin
                    </button>
                    {isEditor && (
                        <button type="button" onClick={onTwinSettings}>
                            <Settings size={14} /> Its settings
                        </button>
                    )}
                </div>
            )}
            {node.kind === "sensor" && (
                <div className="actions">
                    <button type="button" onClick={onMeasurements}>
                        <Table2 size={14} /> Measurements
                    </button>
                </div>
            )}
            {isEditor && !isAdmin && (node.kind === "topic" || node.kind === "sensor") && (
                <div className="actions">
                    <button type="button" onClick={onEditAsset}>
                        <Pencil size={14} /> Edit
                    </button>
                </div>
            )}
            {isAdmin && (
                <div className="actions">
                    {((node.kind === "asset" && !isControlRoomNode(node)) || node.kind === "topic" || node.kind === "sensor") && (
                        <button type="button" onClick={onEditAsset}>
                            <Pencil size={14} /> Edit
                        </button>
                    )}
                    {(node.kind === "topic" || node.kind === "sensor") && (
                        <button type="button" onClick={onDelete}>
                            <Trash2 size={14} /> Delete…
                        </button>
                    )}
                    {canHoldFolders && (
                        <button type="button" onClick={onNewFolder}>
                            <FolderPlus size={14} /> New folder
                        </button>
                    )}
                    {node.kind === "asset" && !isControlRoomNode(node) && (
                        <>
                            <button type="button" onClick={() => device.create()}>
                                <Plus size={14} /> New device
                            </button>
                            <button type="button" onClick={onSaveTemplate} title="A template of the organization with its look, topics, sensors and devices">
                                <Copy size={14} /> Save as template
                            </button>
                            <button type="button" onClick={onDelete}>
                                <Trash2 size={14} /> Delete…
                            </button>
                        </>
                    )}
                    {node.kind === "device" && (
                        <>
                            <button type="button" onClick={device.password}>
                                <KeyRound size={14} /> {node.deviceHasCredentials ? "New password" : "Give a password"}
                            </button>
                            <button type="button" onClick={device.rename}>
                                <Pencil size={14} /> Rename
                            </button>
                            <button type="button" onClick={device.toggleDisabled}>
                                <Ban size={14} /> {node.deviceDisabled ? "Enable" : "Disable"}
                            </button>
                            <button
                                type="button"
                                onClick={device.remove}
                                disabled={children > 0}
                                title={children > 0 ? "It has topics: move them to another device of its asset first" : undefined}
                            >
                                <Trash2 size={14} /> Delete…
                            </button>
                        </>
                    )}
                    {node.kind === "folder" && (
                        <>
                            <button type="button" onClick={onRename}>
                                <Pencil size={14} /> Rename
                            </button>
                            <button type="button" onClick={onDelete}>
                                <Trash2 size={14} /> Delete…
                            </button>
                        </>
                    )}
                    {(node.kind === "folder" || node.kind === "asset") && node.parentUid !== null && (
                        <>
                            <button type="button" aria-label="Move up" onClick={() => onReorder(-1)}>
                                ↑
                            </button>
                            <button type="button" aria-label="Move down" onClick={() => onReorder(1)}>
                                ↓
                            </button>
                        </>
                    )}
                </div>
            )}
            {!isAdmin && <Message>Only the group's administrators change the folders, the subassets and the devices.</Message>}
        </>
    );
};

export default AssetGraphContainer;

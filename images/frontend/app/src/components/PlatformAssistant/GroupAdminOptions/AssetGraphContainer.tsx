// Group admin → Asset graph (docs/grafo_assets.md): the folders, assets, subassets, devices, topics and sensors of a
// group as a tree (and as a graph), searched and filtered by kind, with the details of the node chosen. Its
// administrators create, rename, move and delete folders and make assets subassets by dragging them (admin_api
// asset_graph, graphRules.ts); its editors change the colour of a node; the viewers look. It is read again when
// anyone changes the graph (NATS assetgraph.Group_<uid>).
import { DragEvent, FC, useCallback, useEffect, useMemo, useState } from "react";
import styled from "styled-components";
import { AxiosError } from "axios";
import {
    Ban,
    BookOpen,
    ChevronDown,
    ChevronRight,
    Copy,
    Folder,
    FolderPlus,
    KeyRound,
    ListTree,
    Network,
    Package,
    Pencil,
    Plus,
    Radio,
    RefreshCw,
    Rss,
    Thermometer,
    Trash2,
} from "lucide-react";
import { Background, Controls, ReactFlow, type Edge, type Node } from "@xyflow/react";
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
    filteredRows,
    graphLayout,
    measuresOf,
    isDeviceTopic,
    measuresCandidates,
    treeRows,
} from "./assetGraphModel";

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

const Page = styled.div`
    width: 100%;
    max-width: 1400px;
    box-sizing: border-box;
    padding: 16px 20px 24px;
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

const Main = styled.div`
    flex: 1;
    min-width: 0;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.surfaceSolid};
    overflow: auto;
    position: relative;
`;

const Side = styled.aside`
    flex: 0 0 300px;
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
    const [nature, setNature] = useState<NatureFilter>("all");
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
    const [selectedUid, setSelectedUid] = useState<string | null>(null);
    const [dragUid, setDragUid] = useState<string | null>(null);
    // the password of a device, shown once after it is made
    const [credentials, setCredentials] = useState<{ device: string; username: string; password: string } | null>(null);
    const [targetUid, setTargetUid] = useState<string | null | undefined>(undefined);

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

    // a write: the answer is the graph as it is now
    const write = async (fn: () => Promise<{ data: unknown }>, done?: (data: any) => void) => {
        setNotice(null);
        try {
            const { data } = await fn();
            const next = (data as { graph?: AssetGraph }).graph ?? (data as AssetGraph);
            if (next && Array.isArray(next.nodes)) setGraph(next);
            done?.(data);
        } catch (e) {
            setNotice(reason(e));
        }
    };

    // the graph with the natures chosen (Physical / Conceptual): what the tree and the graph show
    const shown = useMemo(() => (graph ? withNature(graph, nature) : null), [graph, nature]);
    const rows = useMemo(() => {
        if (!shown) return [];
        const filtering = query.trim() !== "" || kinds.size !== NODE_KINDS.length;
        return filtering ? filteredRows(shown, query, kinds) : treeRows(shown, collapsed);
    }, [shown, query, kinds, collapsed]);
    const selected = graph?.nodes.find((n) => n.nodeUid === selectedUid) ?? null;
    const byUid = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.nodeUid, n])), [graph]);
    const counts = graph ? countsOf(graph) : null;

    // a folder in the node chosen, or (parent null) a folder of the group, at the top: it classifies root assets
    const newFolder = (parent: GraphNode | null) => {
        if (!groupId) return;
        const name = window.prompt(parent ? `Name of the new folder in ${parent.name}` : "Name of the new folder of the group (at the top)")?.trim();
        if (!name) return;
        void write(
            () => http().post(`${api(groupId)}/folder`, { parentNodeUid: parent?.nodeUid ?? null, name }, axiosAuth(accessToken) as any),
            (data) => setSelectedUid((data as { nodeUid?: string }).nodeUid ?? parent?.nodeUid ?? null),
        );
    };
    const rename = () => {
        if (!groupId || !selected || selected.kind !== "folder") return;
        const name = window.prompt("New name of the folder", selected.name)?.trim();
        if (!name || name === selected.name) return;
        void write(() => http().patch(`${api(groupId)}/node/${selected.nodeUid}`, { name }, axiosAuth(accessToken) as any));
    };
    const remove = () => {
        if (!groupId || !selected || selected.kind !== "folder") return;
        const empty = !graph?.nodes.some((n) => n.parentUid === selected.nodeUid);
        if (!window.confirm(empty ? `Delete the folder ${selected.name}?` : `Delete the folder ${selected.name}? What it holds goes to the folder above.`)) return;
        void write(
            () => http().delete(`${api(groupId)}/node/${selected.nodeUid}${empty ? "" : "?liftChildren=true"}`, axiosAuth(accessToken) as any),
            () => setSelectedUid(selected.parentUid),
        );
    };
    // the asset a sensor measures (stage G2d)
    const setMeasures = (assetNodeUid: string) => {
        if (!groupId || !selected || selected.kind !== "sensor") return;
        void write(() => http().put(`${api(groupId)}/measures/${selected.nodeUid}`, { assetNodeUid }, axiosAuth(accessToken) as any));
    };

    // Save as template (stage G3b): a template of the organization with this asset's look, topics, sensors and devices
    const saveAsTemplate = () => {
        if (!groupId || !selected || selected.kind !== "asset" || !selected.assetId) return;
        const type = window.prompt(`Name of the new asset template of the organization, made from ${selected.name}`, selected.name)?.trim();
        if (!type) return;
        setNotice(null);
        http()
            .post(`${protocol}://${domainName}/admin_api/asset_type_from_asset/${groupId}/${selected.assetId}`, { type }, axiosAuth(accessToken) as any)
            .then(({ data }) => {
                toast.success((data as { message?: string }).message ?? "Template saved");
                reloadTable("assetTypes");
            })
            .catch((e) => setNotice(reason(e)));
    };

    // the devices (stage G2b): a new one under an asset, rename, disable, a new password, delete one without topics
    const deviceUrl = (n: GraphNode) => `${api(groupId as number)}/device/${n.nodeUid}`;
    const deviceActions: DeviceActions = {
        create: () => {
            if (!groupId || !selected || selected.kind !== "asset") return;
            const name = window.prompt(`Name of the new device of ${selected.name}`)?.trim();
            if (!name) return;
            void write(
                () => http().post(`${api(groupId)}/device`, { assetNodeUid: selected.nodeUid, name }, axiosAuth(accessToken) as any),
                (data) => setSelectedUid((data as { nodeUid?: string }).nodeUid ?? selected.nodeUid),
            );
        },
        rename: () => {
            if (!groupId || !selected || selected.kind !== "device") return;
            const name = window.prompt("New name of the device", selected.name)?.trim();
            if (!name || name === selected.name) return;
            void write(() => http().patch(deviceUrl(selected), { name }, axiosAuth(accessToken) as any));
        },
        toggleDisabled: () => {
            if (!groupId || !selected || selected.kind !== "device") return;
            const isDisabled = !selected.deviceDisabled;
            if (isDisabled && !window.confirm(`Disable ${selected.name}? It will not be able to connect.`)) return;
            void write(() => http().patch(deviceUrl(selected), { isDisabled }, axiosAuth(accessToken) as any));
        },
        password: () => {
            if (!groupId || !selected || selected.kind !== "device") return;
            if (selected.deviceHasCredentials && !window.confirm(`A new password for ${selected.name}? The one it has stops working.`)) return;
            const device = selected;
            setNotice(null);
            http()
                .post(`${deviceUrl(device)}/password`, {}, axiosAuth(accessToken) as any)
                .then(({ data }) => {
                    const { username, password } = data as { username: string; password: string };
                    setCredentials({ device: device.name, username, password });
                    setReloads((n) => n + 1);
                })
                .catch((e: unknown) => setNotice(reason(e)));
        },
        remove: () => {
            if (!groupId || !selected || selected.kind !== "device") return;
            if (!window.confirm(`Delete the device ${selected.name}?`)) return;
            void write(
                () => http().delete(deviceUrl(selected), axiosAuth(accessToken) as any),
                () => setSelectedUid(selected.parentUid),
            );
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
        void write(() => http().post(`${api(groupId)}/move`, { nodeUid, parentNodeUid: uid }, axiosAuth(accessToken) as any));
    };
    const draggable = (n: GraphNode) => isAdmin && (n.kind === "folder" || n.kind === "asset" || isDeviceTopic(n));

    const flow = useMemo(() => {
        if (!shown || view !== "graph") return { nodes: [] as Node[], edges: [] as Edge[] };
        const places = graphLayout(shown);
        const nodes: Node[] = shown.nodes.map((n) => ({
            id: n.nodeUid,
            position: places.get(n.nodeUid) ?? { x: 0, y: 0 },
            data: { label: `${isConceptualNode(n) ? "Conceptual asset" : KIND_LABELS[n.kind]} · ${n.name}` },
            selected: n.nodeUid === selectedUid,
            style: {
                width: 200,
                fontSize: 12,
                background: c.raised,
                color: c.text,
                border: `1px solid ${colorOf(n) ?? (n.kind === "asset" ? c.accent : c.border)}`,
            },
            sourcePosition: "right" as never,
            targetPosition: "left" as never,
        }));
        const edges: Edge[] = shown.edges.map((e) => ({
            id: `${e.relation}-${e.parentUid}-${e.childUid}`,
            source: e.relation === "measures" ? e.childUid : e.parentUid,
            target: e.relation === "measures" ? e.parentUid : e.childUid,
            animated: e.relation === "measures",
            label: e.relation === "measures" ? "measures" : undefined,
            style: e.relation === "measures" ? { stroke: c.accentText, strokeDasharray: "4 3" } : { stroke: c.textMuted },
        }));
        return { nodes, edges };
    }, [shown, view, selectedUid]);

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
                <select aria-label="Group" value={groupId ?? ""} onChange={(e) => setGroupId(Number(e.target.value))}>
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
                <button type="button" onClick={() => setReloads((n) => n + 1)}>
                    <RefreshCw size={14} /> Refresh
                </button>
                {isAdmin && (
                    <button type="button" onClick={() => newFolder(null)} title="A folder of the group, at the top: it classifies root assets (a course and its blocks, the zones of a company)">
                        <FolderPlus size={14} /> New group folder
                    </button>
                )}
            </Toolbar>
            <Toolbar>
                <input type="search" aria-label="Search the graph" placeholder="Search by name or uid" value={query} onChange={(e) => setQuery(e.target.value)} />
                <select aria-label="Nature of the assets" value={nature} onChange={(e) => setNature(e.target.value as NatureFilter)}>
                    <option value="all">Physical and conceptual</option>
                    <option value="physical">Physical</option>
                    <option value="conceptual">Conceptual</option>
                </select>
                {NODE_KINDS.map((kind) => (
                    <label key={kind} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <input type="checkbox" checked={kinds.has(kind)} onChange={(e) => kindsShown(kind, e.target.checked)} />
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
                <Main aria-label={view === "tree" ? "Tree of the asset graph" : "Graph of the assets"}>
                    {!graph ? (
                        <Message style={{ padding: 12 }}>{groupsManaged.length === 0 ? "You are in no group." : "Loading…"}</Message>
                    ) : view === "graph" ? (
                        <div style={{ position: "absolute", inset: 0 }}>
                            <ReactFlow
                                nodes={flow.nodes}
                                edges={flow.edges}
                                fitView
                                nodesDraggable={false}
                                nodesConnectable={false}
                                onNodeClick={(_e, node) => setSelectedUid(node.id)}
                                colorMode="dark"
                            >
                                <Background />
                                <Controls showInteractive={false} />
                            </ReactFlow>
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
                                const Icon = isConceptualNode(node) ? BookOpen : KIND_ICONS[node.kind];
                                const open = !collapsed.has(node.nodeUid);
                                return (
                                    <Row
                                        key={node.nodeUid}
                                        role="treeitem"
                                        aria-selected={node.nodeUid === selectedUid}
                                        aria-expanded={hasChildren ? open : undefined}
                                        $depth={depth}
                                        $selected={node.nodeUid === selectedUid}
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
                                        onClick={() => setSelectedUid(node.nodeUid)}
                                        title={dragUid && targetUid === node.nodeUid && problem ? problem : undefined}
                                    >
                                        <span
                                            className="toggle"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                if (!hasChildren) return;
                                                setCollapsed((s) => {
                                                    const next = new Set(s);
                                                    if (open) next.add(node.nodeUid);
                                                    else next.delete(node.nodeUid);
                                                    return next;
                                                });
                                            }}
                                        >
                                            {hasChildren ? open ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}
                                        </span>
                                        <Icon size={14} color={colorOf(node) ?? (node.kind === "asset" ? c.accentText : c.textMuted)} />
                                        <span className="name">{node.name}</span>
                                        {node.kind === "asset" && node.isSubasset && <span className="tag">subasset</span>}
                                        {isConceptualNode(node) && <span className="tag">conceptual</span>}
                                        {node.kind === "topic" && node.topicType && <span className="tag">{node.topicType}</span>}
                                        {node.kind === "sensor" && node.sensorType && <span className="tag">{node.sensorType}</span>}
                                        {node.kind === "folder" && node.parentUid === null && <span className="tag">group</span>}
                                        {node.kind === "asset" && (node.digitalTwinIds?.length ?? 0) > 0 && <span className="tag">digital twin</span>}
                                    </Row>
                                );
                            })}
                        </div>
                    )}
                </Main>
                <Side aria-label="Details of the node">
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
                    {!selected || !graph ? (
                        <Message>
                            Choose a node to see it.
                            {isAdmin &&
                                " Drag an asset onto another to make it its subasset, or onto a folder to put it there; a device topic onto another device of its asset. Folders at the top are the group's: they classify root assets."}
                        </Message>
                    ) : (
                        <NodeDetails
                            node={selected}
                            graph={graph}
                            parent={selected.parentUid ? (byUid.get(selected.parentUid) ?? null) : null}
                            isAdmin={isAdmin}
                            isEditor={isEditor}
                            onNewFolder={() => newFolder(selected)}
                            onRename={rename}
                            onDelete={remove}
                            onColor={setColor}
                            onReorder={reorder}
                            onSelect={setSelectedUid}
                            device={deviceActions}
                            onMeasures={setMeasures}
                            onSaveTemplate={saveAsTemplate}
                        />
                    )}
                </Side>
            </Body>
        </Page>
    );
};

interface DeviceActions {
    create: () => void;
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
}> = ({ node, graph, parent, isAdmin, isEditor, onNewFolder, onRename, onDelete, onColor, onReorder, onSelect, device, onMeasures, onSaveTemplate }) => {
    const color = colorOf(node);
    const measures = measuresOf(graph, node.nodeUid);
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
                        <dt>Measures</dt>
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
                                        {a.isSubasset ? " (subasset)" : ""}
                                    </option>
                                ))}
                            </select>
                        </dd>
                    </>
                ) : (
                    measures.assets.length > 0 && (
                        <>
                            <dt>Measures</dt>
                            <dd>{measures.assets.map((a) => a.name).join(", ")}</dd>
                        </>
                    )
                )}
            </dl>
            {isEditor && (
                <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    Colour
                    <input type="color" aria-label="Colour of the node" value={color ?? "#3d82f0"} onChange={(e) => onColor(e.target.value)} />
                    {color && (
                        <button type="button" onClick={() => onColor(null)}>
                            None
                        </button>
                    )}
                </label>
            )}
            {isAdmin && (
                <div className="actions">
                    {canHoldFolders && (
                        <button type="button" onClick={onNewFolder}>
                            <FolderPlus size={14} /> New folder
                        </button>
                    )}
                    {node.kind === "asset" && !isControlRoomNode(node) && (
                        <>
                            <button type="button" onClick={device.create}>
                                <Plus size={14} /> New device
                            </button>
                            <button type="button" onClick={onSaveTemplate} title="A template of the organization with its look, topics, sensors and devices">
                                <Copy size={14} /> Save as template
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
                            {children === 0 && (
                                <button type="button" onClick={device.remove}>
                                    <Trash2 size={14} /> Delete
                                </button>
                            )}
                        </>
                    )}
                    {node.kind === "folder" && (
                        <>
                            <button type="button" onClick={onRename}>
                                <Pencil size={14} /> Rename
                            </button>
                            <button type="button" onClick={onDelete}>
                                <Trash2 size={14} /> Delete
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

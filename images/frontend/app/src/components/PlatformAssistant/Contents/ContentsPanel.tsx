// The Contents view beside the map of the home page (docs/grafo_assets.md §18.6): the conceptual assets (the frames of
// contents, such as the topics of a course) have no position, so they are not on the map but here, where the asset
// graph of their group puts them (its folders: the course and its blocks). A button opens the digital twin of each
// root asset; its subassets are only seen. Hidden when the user has no conceptual assets.
import { FC, useEffect, useMemo, useState } from "react";
import styled from "styled-components";
import { BookOpen, ChevronDown, ChevronRight, Folder, X } from "lucide-react";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { usePersistentState } from "../../../state";
import { IAsset, isConceptualAsset } from "../TableColumns/assetsColumns";
import { IDigitalTwin } from "../TableColumns/digitalTwinsColumns";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { AssetGraph } from "../GroupAdminOptions/assetGraphModel";
import { buildContents, contentsRows } from "./contentsModel";

const domainName = getDomainName();
const protocol = getProtocol();

// (at the bottom, over the attribution of the map: the selectors of the map are at the top)
const Toggle = styled.button`
    position: absolute;
    bottom: 30px;
    right: 12px;
    z-index: 1001;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 12px;
    background: rgba(23, 25, 28, 0.92);
    border: 1px solid #2f343a;
    border-radius: 17px;
    color: #c7cbd1;
    font: 400 13px Roboto, "Helvetica Neue", Arial, sans-serif;
    cursor: pointer;

    &:hover {
        border-color: #4a515a;
    }

    &:focus-visible {
        outline: 2px solid #3d82f0;
        outline-offset: 2px;
    }
`;

const Panel = styled.section`
    position: absolute;
    top: 60px;
    right: 12px;
    bottom: 12px;
    z-index: 1001;
    width: min(340px, calc(100% - 100px));
    display: flex;
    flex-direction: column;
    background: rgba(23, 25, 28, 0.95);
    backdrop-filter: blur(6px);
    border: 1px solid #2f343a;
    border-radius: 12px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    color: #c7cbd1;
    font: 400 13px Roboto, "Helvetica Neue", Arial, sans-serif;

    header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 12px 6px;
    }
    header h2 {
        flex: 1;
        margin: 0;
        font-size: 14px;
        font-weight: 500;
    }
    header button {
        background: none;
        border: none;
        color: #9aa1aa;
        cursor: pointer;
    }
    input {
        margin: 0 12px 8px;
        padding: 6px 8px;
        background: #202226;
        border: 1px solid #2f343a;
        border-radius: 6px;
        color: #e0e3e7;
    }
    .rows {
        flex: 1;
        overflow-y: auto;
        padding: 0 6px 10px;
    }
    .empty {
        padding: 8px 12px;
        color: #9aa1aa;
    }
`;

const Row = styled.div<{ $depth: number }>`
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 28px;
    padding-left: ${(p) => 4 + p.$depth * 16}px;
    border-radius: 6px;

    &:hover {
        background: #262a2f;
    }
    .toggle {
        width: 16px;
        display: inline-flex;
        cursor: pointer;
    }
    .name {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .group {
        font-weight: 500;
        color: #e0e3e7;
    }
    button.open {
        padding: 2px 8px;
        background: #3d82f0;
        border: none;
        border-radius: 4px;
        color: white;
        font-size: 12px;
        cursor: pointer;
        white-space: nowrap;
    }
`;

interface ContentsPanelProps {
    groups: IGroupManaged[];
    // all the assets of the user (roots and subassets)
    assets: IAsset[];
    digitalTwins: IDigitalTwin[];
    onOpen: (asset: IAsset, digitalTwin: IDigitalTwin) => void;
}

const ContentsPanel: FC<ContentsPanelProps> = ({ groups, assets, digitalTwins, onOpen }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const [open, setOpen] = usePersistentState<boolean>("home.contentsOpen", false);
    const [expanded, setExpanded] = usePersistentState<string[]>("home.contentsExpanded", []);
    const [query, setQuery] = useState("");
    const [graphs, setGraphs] = useState<ReadonlyMap<number, AssetGraph>>(new Map());

    const conceptual = useMemo(() => assets.filter(isConceptualAsset), [assets]);
    // the groups with conceptual assets, and a key that changes when those assets do
    const groupIds = useMemo(() => [...new Set(conceptual.map((a) => a.groupId))].sort((a, b) => a - b), [conceptual]);
    const assetsKey = useMemo(() => conceptual.map((a) => `${a.id}:${a.parentAssetId ?? ""}`).join(","), [conceptual]);

    // the graph of each of those groups, when the panel is open (its folders: the course and its blocks)
    useEffect(() => {
        if (!open || groupIds.length === 0) return;
        let live = true;
        const http = getAxiosInstance(refreshToken, authDispatch);
        Promise.all(
            groupIds.map((id) =>
                http
                    .get(`${protocol}://${domainName}/admin_api/asset_graph/${id}`, axiosAuth(accessToken) as any)
                    .then((response) => [id, response.data as AssetGraph] as const)
                    .catch(() => null),
            ),
        ).then((answers) => {
            if (!live) return;
            const next = new Map<number, AssetGraph>();
            for (const answer of answers) if (answer && Array.isArray(answer[1]?.nodes)) next.set(answer[0], answer[1]);
            setGraphs(next);
        });
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, groupIds.join(","), assetsKey, accessToken]);

    const tree = useMemo(
        () =>
            buildContents(
                groups.filter((g) => groupIds.includes(g.id)).map((g) => ({ id: g.id, name: g.name })),
                graphs,
                conceptual,
            ),
        [groups, groupIds, graphs, conceptual],
    );
    const expandedSet = useMemo(() => new Set(expanded), [expanded]);
    const rows = useMemo(() => contentsRows(tree, expandedSet, query), [tree, expandedSet, query]);
    const assetById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

    if (conceptual.length === 0) return null;
    if (!open) {
        return (
            <Toggle type="button" onClick={() => setOpen(true)} title="The conceptual assets (contents without position)">
                <BookOpen size={15} aria-hidden="true" /> Contents
            </Toggle>
        );
    }

    const toggle = (key: string) =>
        setExpanded((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));

    return (
        <Panel aria-label="Contents">
            <header>
                <BookOpen size={15} aria-hidden="true" />
                <h2>Contents</h2>
                <button type="button" aria-label="Close the contents" onClick={() => setOpen(false)}>
                    <X size={16} />
                </button>
            </header>
            <input type="search" aria-label="Search the contents" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
            <div className="rows" role="tree">
                {rows.length === 0 && <div className="empty">Nothing matches.</div>}
                {rows.map(({ node, depth, open: isOpen }) => {
                    const asset = node.assetId !== undefined ? assetById.get(node.assetId) : undefined;
                    const twins = asset && !node.isSubasset ? digitalTwins.filter((dt) => dt.assetId === asset.id) : [];
                    const hasChildren = node.children.length > 0;
                    return (
                        <Row key={node.key} $depth={depth} role="treeitem" aria-expanded={hasChildren ? isOpen : undefined}>
                            <span className="toggle" onClick={() => hasChildren && !query && toggle(node.key)}>
                                {hasChildren ? isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}
                            </span>
                            {node.kind === "folder" && <Folder size={14} color="#9aa1aa" aria-hidden="true" />}
                            {node.kind === "asset" && <BookOpen size={14} color="#6ea8ff" aria-hidden="true" />}
                            <span className={node.kind === "group" ? "name group" : "name"} title={node.name}>
                                {node.name}
                            </span>
                            {asset &&
                                twins.map((dt) => (
                                    <button
                                        key={dt.id}
                                        type="button"
                                        className="open"
                                        title={`Open the digital twin ${dt.description}`}
                                        onClick={() => onOpen(asset, dt)}
                                    >
                                        {twins.length > 1 ? dt.description : "Open"}
                                    </button>
                                ))}
                        </Row>
                    );
                })}
            </div>
        </Panel>
    );
};

export default ContentsPanel;

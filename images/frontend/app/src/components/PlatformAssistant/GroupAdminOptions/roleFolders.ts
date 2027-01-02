// The folders of the asset graph that a role may see or edit (docs/roles_por_carpetas.md): those above the root assets, as
// a tree. Each one has the level that the role gives it or that of the nearest folder above; the ones at the top, that of the
// rest of the group. Pure functions.
import { AssetGraph, childrenIndex } from "./assetGraphModel";
import type { FolderLevel, RoleFolder } from "./groupRolesApi";

export interface FolderRow {
    nodeUid: string;
    name: string;
    depth: number;
    own: FolderLevel | null; // (null: that of above)
    inherited: FolderLevel;
    level: FolderLevel;
    assets: number; // the root assets in it, without those of its folders
}

export const folderRows = (graph: AssetGraph, folders: RoleFolder[], restOfGroup: FolderLevel): FolderRow[] => {
    const children = childrenIndex(graph);
    const levels = new Map(folders.map((f) => [f.nodeUid, f.level]));
    const rows: FolderRow[] = [];
    const walk = (parent: string | null, depth: number, inherited: FolderLevel) => {
        for (const node of children.get(parent) ?? []) {
            if (node.kind !== "folder") continue; // (a folder inside an asset goes with it)
            const own = levels.get(node.nodeUid) ?? null;
            const level = own ?? inherited;
            const assets = (children.get(node.nodeUid) ?? []).filter((n) => n.kind === "asset").length;
            rows.push({ nodeUid: node.nodeUid, name: node.name, depth, own, inherited, level, assets });
            walk(node.nodeUid, depth + 1, level);
        }
    };
    walk(null, 0, restOfGroup);
    return rows;
};

// null: it takes that of above
export const withFolder = (folders: RoleFolder[], nodeUid: string, level: FolderLevel | null): RoleFolder[] => [
    ...folders.filter((f) => f.nodeUid !== nodeUid),
    ...(level ? [{ nodeUid, level }] : []),
];

// How many root assets the role sees and edits, of all those of the group
export const assetCounts = (graph: AssetGraph, rows: FolderRow[], restOfGroup: FolderLevel): { all: number; see: number; edit: number } => {
    const loose = (childrenIndex(graph).get(null) ?? []).filter((n) => n.kind === "asset").length;
    const of = (wanted: FolderLevel) => rows.reduce((n, row) => n + (row.level === wanted ? row.assets : 0), restOfGroup === wanted ? loose : 0);
    const [see, edit] = [of("see"), of("edit")];
    return { all: see + edit + of("hidden"), see, edit };
};

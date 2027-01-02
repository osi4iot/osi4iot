// The pipeline of a digital twin as text: as admin_api stores it (pipelineFileData, JSON) and as a file (.yml).
// Both are { version: 2, tabs: [{ tabUid, name, class, enabled, nodes }] }; the list of nodes of earlier versions is read
// as one Operate tab. In what is stored the settings of a node are JSON text; in a file, an object.
import YAML from "yaml";

export type PipelineTabClass = "View" | "Operate";
export const MAIN_TAB_NAME = "Main";

export interface StoredTab {
    tabUid: string;
    name: string;
    class: PipelineTabClass;
    enabled: boolean;
    revision?: number;
    nodes: any[];
    // it was saved by somebody whose role is by folders: it only reaches the asset of its digital twin (admin_api says it)
    limited?: boolean;
    // the role of who looks does not see it (admin_api's pipelineForRole.ts): without name, and only with the nodes that the
    // pages need
    hidden?: boolean;
}

const tabsOf = (value: any): StoredTab[] | null => {
    const nodes = Array.isArray(value) ? value : value?.nodes;
    if (Array.isArray(nodes)) {
        return nodes.length > 0 ? [{ tabUid: "main", name: MAIN_TAB_NAME, class: "Operate", enabled: true, nodes }] : [];
    }
    if (!Array.isArray(value?.tabs)) return null;
    if (!value.tabs.every((tab: any) => tab && typeof tab.name === "string" && Array.isArray(tab.nodes))) return null;
    return value.tabs.map((tab: any, i: number) => ({
        tabUid: typeof tab.tabUid === "string" && tab.tabUid !== "" ? tab.tabUid : `tab${i + 1}`,
        name: tab.name,
        class: tab.class === "View" ? "View" : "Operate",
        enabled: tab.enabled !== false,
        ...(typeof tab.revision === "number" ? { revision: tab.revision } : {}),
        ...(tab.limited === true ? { limited: true } : {}),
        ...(tab.hidden === true ? { hidden: true } : {}),
        nodes: tab.nodes,
    }));
};

// The tabs of a stored pipeline (none if it cannot be read)
export const storedTabs = (pipelineFileData: string | null | undefined): StoredTab[] => {
    if (!pipelineFileData) return [];
    try {
        return tabsOf(JSON.parse(pipelineFileData)) ?? [];
    } catch {
        return [];
    }
};

// Those that the editor shows
export const seenTabs = (pipelineFileData: string | null | undefined): StoredTab[] => storedTabs(pipelineFileData).filter((tab) => !tab.hidden);

// The nodes of all the tabs of a stored pipeline that run
export const storedNodes = (pipelineFileData: string | null | undefined): any[] =>
    storedTabs(pipelineFileData)
        .filter((tab) => tab.enabled)
        .flatMap((tab) => tab.nodes);

// Whether some View tab listens to the simulator: a Viewer reaches no others
export const simulatorHasViewTab = (pipelineFileData: string | null | undefined): boolean =>
    storedTabs(pipelineFileData).some(
        (tab) =>
            tab.class === "View" &&
            tab.enabled &&
            tab.nodes.some((node) => node.type === "Listen" && settingsObject(node.settings)?.topic === "sim2dtm"),
    );

export const settingsObject = (settings: unknown): any => {
    if (typeof settings !== "string") return settings;
    try {
        return JSON.parse(settings);
    } catch {
        return settings; // kept as text
    }
};

export const withSettingsText = (node: any) => ({
    ...node,
    settings: typeof node.settings === "string" ? node.settings : JSON.stringify(node.settings ?? {}),
});

// A file with some tabs
export const pipelineFileText = (tabs: StoredTab[]): string =>
    YAML.stringify({
        version: 2,
        tabs: tabs.map(({ tabUid, name, class: tabClass, enabled, nodes }) => ({
            tabUid,
            name,
            class: tabClass,
            enabled,
            nodes: nodes.map((node) => ({ ...node, settings: settingsObject(node.settings) })),
        })),
    });

// The tabs of a file (with tabs or with a list of nodes), as they are stored; null if it is not a pipeline
export const tabsOfFile = (text: string): StoredTab[] | null => {
    let value: unknown;
    try {
        value = YAML.parse(text);
    } catch {
        return null;
    }
    const tabs = tabsOf(value);
    if (!tabs || !tabs.some((tab) => tab.nodes.length > 0)) return null;
    return tabs.map((tab) => ({ ...tab, nodes: tab.nodes.map((node) => withSettingsText({ ...node, wires: node.wires ?? [] })) }));
};

// Whether the text is a file with tabs (and not a list of nodes)
export const hasTabs = (text: string): boolean => {
    try {
        return Array.isArray((YAML.parse(text) as any)?.tabs);
    } catch {
        return false;
    }
};

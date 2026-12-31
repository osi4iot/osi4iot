// The state of the tabs of the pipeline in the viewer: what is stored, with what was changed and not deployed (kept while
// the viewer is open), and the undo history of each tab.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getViewerMemory, rememberViewer } from "../../../../state/viewerMemoryStore";
import { createNodesAndEdges } from "../Utils/customHooks";
import {
    EditorPipeline,
    activeTabOf,
    allNodesOf,
    emptyPipeline,
    isChanged,
    updateTab,
    withStored,
} from "./editorTabs";
import { StoredTab, storedTabs } from "./pipelineFile";
import type { EditHistory } from "./usePipelineEditing";

const LIVE_NODES = ["Inject", "Approval", "Alarm"]; // (those that talk to the pipeline from the editor)

export const usePipelineTabs = (digitalTwinSelected: any, natsClient: any, natsSubjectsData: any) => {
    const dtUid: string = digitalTwinSelected?.digitalTwinUid ?? "";
    // (with the twin it is of, so that the pipeline of one is never kept as that of another)
    const [state, setState] = useState<{ dtUid: string; pipeline: EditorPipeline }>(() => ({
        dtUid,
        pipeline: getViewerMemory(dtUid).pipeline ?? emptyPipeline(),
    }));
    const { pipeline } = state;
    const setPipeline = useCallback(
        (change: (p: EditorPipeline) => EditorPipeline) => setState((was) => ({ ...was, pipeline: change(was.pipeline) })),
        [],
    );
    const histories = useRef(new Map<string, EditHistory>());
    const shownTwin = useRef<string | null>(null);
    const live = useRef<{ natsClient: any; natsSubjectsData: any } | null>(null);

    const toEditor = useCallback(
        (tab: StoredTab) => createNodesAndEdges([], [], JSON.parse(JSON.stringify(tab.nodes)), natsClient, natsSubjectsData),
        [natsClient, natsSubjectsData],
    );

    // (after a deployment pipelineFileData is what was deployed: see customHooks.ts)
    useEffect(() => {
        if (!digitalTwinSelected) return;
        const isOther = shownTwin.current !== dtUid;
        const reconnected = live.current?.natsClient !== natsClient || live.current?.natsSubjectsData !== natsSubjectsData;
        shownTwin.current = dtUid;
        live.current = { natsClient, natsSubjectsData };
        if (isOther) histories.current.clear();
        const { pipeline: kept, pipelineTab: lastTab } = getViewerMemory(dtUid);
        setState((was) => {
            const next = withStored(
                isOther ? (kept ?? null) : was.pipeline,
                storedTabs(digitalTwinSelected.pipelineFileData),
                toEditor,
                isOther || reconnected,
            );
            const attach = (node: any) =>
                LIVE_NODES.includes(node.type) ? { ...node, data: { ...node.data, natsClient, natsSubjectsData } } : node;
            const tabs = next.tabs.map((tab) => (tab.changes > 0 ? { ...tab, nodes: tab.nodes.map(attach) } : tab));
            const active = isOther && next.tabs.some((tab) => tab.tabUid === lastTab) ? lastTab! : next.active;
            return { dtUid, pipeline: reconnected || isOther ? { ...next, tabs, active } : next };
        });
    }, [digitalTwinSelected, dtUid, natsClient, natsSubjectsData, toEditor]);

    const changed = isChanged(pipeline);
    useEffect(() => {
        rememberViewer(state.dtUid, { pipeline: isChanged(state.pipeline) ? state.pipeline : undefined, pipelineTab: state.pipeline.active });
    }, [state]);

    const active = activeTabOf(pipeline);
    const activeUid = active.tabUid;
    const allNodes = useMemo(() => allNodesOf(pipeline), [pipeline]);

    // of the tab that is shown now: what is left of the one that was shown before still changes its own tab
    const setNodes = useCallback(
        (updater: any) =>
            setPipeline((p) =>
                updateTab(p, activeUid, (tab) => ({ ...tab, nodes: typeof updater === "function" ? updater(tab.nodes) : updater })),
            ),
        [activeUid, setPipeline],
    );
    const setEdges = useCallback(
        (updater: any) =>
            setPipeline((p) =>
                updateTab(p, activeUid, (tab) => ({ ...tab, edges: typeof updater === "function" ? updater(tab.edges) : updater })),
            ),
        [activeUid, setPipeline],
    );
    const markChanged = useCallback(
        (isTabChanged: boolean) => {
            if (isTabChanged) setPipeline((p) => updateTab(p, activeUid, (tab) => ({ ...tab, changes: tab.changes + 1 })));
        },
        [activeUid, setPipeline],
    );

    const historyOf = (tabUid: string): EditHistory => {
        let history = histories.current.get(tabUid);
        if (!history) histories.current.set(tabUid, (history = { past: [], future: [] }));
        return history;
    };

    const show = useCallback((tabUid: string) => setPipeline((p) => (p.active === tabUid ? p : { ...p, active: tabUid })), [setPipeline]);

    return { pipeline, setPipeline, active, allNodes, changed, setNodes, setEdges, markChanged, show, toEditor, history: historyOf(activeUid) };
};

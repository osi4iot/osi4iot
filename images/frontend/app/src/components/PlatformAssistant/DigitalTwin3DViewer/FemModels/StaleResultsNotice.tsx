// A notice in the Viewer: the slide shows results of an earlier version of a FEM model of the digital twin.
import { FC, useState } from "react";
import styled from "styled-components";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import { listShownRuns, ShownRun } from "./femModelsApi";

const Notice = styled.div`
    position: fixed;
    left: 50%;
    bottom: 18px;
    transform: translateX(-50%);
    z-index: 950;
    max-width: min(620px, calc(100vw - 32px));
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 8px 7px 14px;
    border: 1px solid #f6bd16;
    border-radius: 10px;
    background: ${c.surfaceSolid};
    color: ${c.text};
    font: 400 12px Roboto, Arial, sans-serif;

    button {
        display: inline-flex;
        padding: 4px;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: ${c.textMuted};
        cursor: pointer;
        ${focusRing}
    }
    svg {
        width: 14px;
        height: 14px;
    }
`;

export const staleOf = (shown: ShownRun[], scope: string | null): ShownRun[] => shown.filter((s) => s.slide === scope && s.version < s.lastVersion);

interface StaleResultsNoticeProps {
    groupId: Id;
    digitalTwinId: Id;
    scope: string | null;
    // it changes with the FEM models of the slide
    files: string;
    auth: ApiAuth;
}

const StaleResultsNotice: FC<StaleResultsNoticeProps> = ({ groupId, digitalTwinId, scope, files, auth }) => {
    const shown = useQuery({
        queryKey: ["femModelShown", digitalTwinId, "viewer", files],
        queryFn: () => listShownRuns(groupId, digitalTwinId, auth),
        enabled: files !== "",
        retry: false,
        staleTime: 30_000,
    });
    const [closed, setClosed] = useState<string[]>([]);
    const keyOf = (s: ShownRun) => `${s.jobId} ${s.lastVersion}`;
    const stale = staleOf(shown.data ?? [], scope).filter((s) => !closed.includes(keyOf(s)));
    if (stale.length === 0) return null;
    return (
        <Notice role="status">
            <span>
                {stale.map((s) => (
                    <div key={`${s.fem} ${s.jobId}`}>
                        {s.fem}: results of version {s.version} of the FEM model {s.model}, which is at version {s.lastVersion}.
                    </div>
                ))}
            </span>
            <button type="button" aria-label="Close" onClick={() => setClosed([...closed, ...stale.map(keyOf)])}>
                <X aria-hidden="true" />
            </button>
        </Notice>
    );
};

export default StaleResultsNotice;

// The FEM model of the slide is a study that fem_runner is still calculating, or one whose job ended before all its points
// (status in its manifest.json, admin_api femJob/femJobEvents.ts): the panel says how far it went. While it calculates,
// each new set of points reaches the viewers as a new model, which loads by itself.
import { FC } from "react";
import styled from "styled-components";
import { Loader2, TriangleAlert } from "lucide-react";
import { panelColors as c } from "../AssistantPanel/controls";

export interface FemModelStatus {
    state: string;
    done: number;
    total: number;
}

const ENDED: Record<string, string> = { failed: "failed", cancelled: "was cancelled", timeout: "took too long" };

// what the notice says; null: nothing to say (complete results)
export const femStatusText = (status: unknown): string | null => {
    const s = status as Partial<FemModelStatus> | null | undefined;
    if (!s || typeof s !== "object" || typeof s.state !== "string" || !Number.isFinite(s.done) || !Number.isFinite(s.total)) return null;
    const points = `${s.done} of ${s.total} points`;
    if (s.state === "running") return `Calculating: ${points} shown`;
    return `The calculation ${ENDED[s.state] ?? "ended"}: ${points} shown`;
};

const Notice = styled.div<{ $below: boolean }>`
    position: absolute;
    top: ${(p) => (p.$below ? "52px" : "10px")};
    left: 50%;
    z-index: 5;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 30px;
    max-width: calc(100% - 20px);
    padding: 0 12px;
    border-radius: 15px;
    background-color: rgba(20, 24, 31, 0.8);
    color: ${c.text};
    font: 400 13px Roboto, "Helvetica Neue", Arial, sans-serif;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    svg {
        width: 14px;
        height: 14px;
        flex: none;
    }
    .spin {
        animation: fem-status-spin 1.2s linear infinite;
    }
    @keyframes fem-status-spin {
        to {
            transform: rotate(360deg);
        }
    }
`;

// below: another notice is in its place
const FemStatusNotice: FC<{ status: unknown; below?: boolean }> = ({ status, below = false }) => {
    const text = femStatusText(status);
    if (!text) return null;
    const running = (status as FemModelStatus).state === "running";
    return (
        <Notice role="status" aria-live="polite" $below={below}>
            {running ? <Loader2 className="spin" aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
            {text}
        </Notice>
    );
};

export default FemStatusNotice;

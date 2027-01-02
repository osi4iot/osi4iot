// "Change to View" of a tab that has what a View tab may not: which nodes, why, and the tab they are moved to.
import { FC, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { PrimaryButton, SecondaryButton } from "../AssistantPanel/controls";
import { scrollbarStyle } from "../../../Tools/FormTools";
import { EditorPipeline, MAX_TABS, viewProblems, withSources } from "./editorTabs";

export const Back = styled.div`
    position: fixed;
    inset: 0;
    z-index: 1300;
    display: grid;
    place-items: center;
    background: rgba(0, 0, 0, 0.55);
`;

export const Box = styled.div`
    width: min(560px, calc(100vw - 32px));
    max-height: calc(100vh - 80px);
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 18px 20px;
    box-sizing: border-box;
    background: #1b1e23;
    border: 1px solid #2c3137;
    border-radius: 12px;
    color: #d5d9de;
    font:
        400 13px/1.5 Roboto,
        "Helvetica Neue",
        Arial,
        sans-serif;

    h2 {
        margin: 0;
        font-size: 16px;
    }
    p {
        margin: 0;
    }
    ul {
        margin: 0;
        padding: 0 0 0 18px;
        overflow-y: auto;
        ${scrollbarStyle}
    }
    label {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    select {
        height: 30px;
        min-width: 180px;
        border: 1px solid #3a4149;
        border-radius: 6px;
        background: #16181c;
        color: inherit;
        font: inherit;
    }
    footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }
`;

interface Props {
    pipeline: EditorPipeline;
    tabUid: string;
    // toUid "": a new tab
    onMove: (toUid: string) => void;
    onClose: () => void;
}

const ViewTabDialog: FC<Props> = ({ pipeline, tabUid, onMove, onClose }) => {
    const tab = pipeline.tabs.find((t) => t.tabUid === tabUid);
    const others = pipeline.tabs.filter((t) => t.tabUid !== tabUid && t.class === "Operate");
    const canAdd = pipeline.tabs.length < MAX_TABS;
    const [to, setTo] = useState(canAdd ? "" : (others[0]?.tabUid ?? ""));
    const boxRef = useRef<HTMLDivElement>(null);
    useEffect(() => boxRef.current?.focus(), []);
    if (!tab) return null;
    const problems = viewProblems(pipeline, tabUid);
    const sources = withSources(tab, problems.map(({ node }) => node.id)).size - problems.length;
    return (
        <Back onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
            <Box
                ref={boxRef}
                role="dialog"
                aria-modal="true"
                aria-label="Change to View"
                tabIndex={-1}
                onKeyDown={(e) => e.key === "Escape" && onClose()}
            >
                <h2>“{tab.name}” cannot be a View tab as it is</h2>
                <p>A View tab shows and simulates: it does not change the state of the digital twin nor launch calculations. These nodes do not fit:</p>
                <ul>
                    {problems.map(({ node, why }) => (
                        <li key={node.id}>
                            <b>{node.data?.label ?? node.type}</b>: {why}
                        </li>
                    ))}
                </ul>
                <p>
                    They can be moved to an Operate tab
                    {sources > 0 ? `, with the ${sources} node${sources > 1 ? "s" : ""} that lead${sources > 1 ? "" : "s"} to them` : ""}. Link nodes
                    take their messages to what stays here.
                </p>
                <label>
                    Move them to
                    <select value={to} onChange={(e) => setTo(e.target.value)}>
                        {canAdd && <option value="">A new Operate tab</option>}
                        {others.map((t) => (
                            <option key={t.tabUid} value={t.tabUid}>
                                {t.name}
                            </option>
                        ))}
                    </select>
                </label>
                <footer>
                    <SecondaryButton type="button" onClick={onClose}>
                        Cancel
                    </SecondaryButton>
                    <PrimaryButton type="button" disabled={!canAdd && others.length === 0} onClick={() => onMove(to)}>
                        Move and change to View
                    </PrimaryButton>
                </footer>
            </Box>
        </Back>
    );
};

export default ViewTabDialog;

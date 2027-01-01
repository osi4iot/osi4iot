// What changes in a tab of the pipeline (tabProposal.ts), node by node: in the card of what an AI agent proposes, and in the
// dialog "Changes…" of the menu of a tab, against what is deployed.
import { FC, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import styled from "styled-components";
import { SecondaryButton } from "../AssistantPanel/controls";
import { scrollbarStyle } from "../../../Tools/FormTools";
import { type TabChange, lineDiff } from "./tabProposal";

const List = styled.ul`
    display: grid;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;

    summary,
    .alone {
        display: flex;
        align-items: baseline;
        gap: 8px;
        padding: 3px 0;
        overflow-wrap: anywhere;
    }
    summary {
        cursor: pointer;
    }
    summary::before {
        content: "▸";
        color: #8d949e;
    }
    details[open] > summary::before {
        content: "▾";
    }
    small {
        color: #8d949e;
        font-size: 12px;
    }
    h4 {
        margin: 6px 0 2px;
        color: #a7aeb8;
        font-size: 12px;
        font-weight: 500;
    }
    pre {
        max-height: 260px;
        margin: 0;
        padding: 6px 8px;
        overflow: auto;
        border-radius: 6px;
        background: #0f1114;
        font: 12px/1.45 "JetBrains Mono", Menlo, Consolas, monospace;
        ${scrollbarStyle}
    }
    pre span {
        display: block;
        min-width: max-content;
    }
    pre .add {
        color: #7bd6a0;
    }
    pre .del {
        color: #ffb3bb;
    }
`;

const Kind = styled.span<{ $color: string }>`
    flex: none;
    color: ${({ $color }) => $color};
    font-size: 12px;
`;
const KINDS = {
    new: { text: "New", color: "#7bd6a0" },
    changed: { text: "Changed", color: "#f2b84b" },
    removed: { text: "Removed", color: "#ffb3bb" },
    tab: { text: "Tab", color: "#8fc7e8" },
};

const TabChanges: FC<{ changes: TabChange[] }> = ({ changes }) => (
    <List aria-label="What changes">
        {changes.map(({ kind, name, type, fields }, i) => {
            const title = (
                <>
                    <Kind $color={KINDS[kind].color}>{KINDS[kind].text}</Kind>
                    <span>{name}</span>
                    {type && <small>{type}</small>}
                </>
            );
            return (
                <li key={i}>
                    {fields.length === 0 ? (
                        <div className="alone">{title}</div>
                    ) : (
                        <details>
                            <summary>{title}</summary>
                            {fields.map((field) => (
                                <div key={field.name}>
                                    <h4>{field.name}</h4>
                                    <pre>
                                        {lineDiff(field.before, field.after).map((line, j) => (
                                            <span key={j} className={line.mark === "+" ? "add" : line.mark === "-" ? "del" : undefined}>
                                                {`${line.mark} ${line.text}`}
                                            </span>
                                        ))}
                                    </pre>
                                </div>
                            ))}
                        </details>
                    )}
                </li>
            );
        })}
    </List>
);

const Back = styled.div`
    position: fixed;
    inset: 0;
    z-index: 2000;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgba(0, 0, 0, 0.55);
`;
const Box = styled.div`
    width: min(760px, 100%);
    max-height: calc(100vh - 64px);
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 18px 20px;
    box-sizing: border-box;
    background: #1b1e23;
    border: 1px solid #2c3137;
    border-radius: 12px;
    color: #d5d9de;
    font: 400 13px/1.5 Roboto, "Helvetica Neue", Arial, sans-serif;

    h2,
    p {
        margin: 0;
    }
    h2 {
        font-size: 16px;
    }
    .list {
        overflow-y: auto;
        ${scrollbarStyle}
    }
    footer {
        display: flex;
        justify-content: flex-end;
    }
`;

export const TabChangesDialog: FC<{ name: string; isNew: boolean; changes: TabChange[]; onClose: () => void }> = ({ name, isNew, changes, onClose }) => {
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => box.current?.focus(), []);
    return createPortal(
        <Back onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
            <Box ref={box} role="dialog" aria-modal="true" aria-label={`Changes of ${name}`} tabIndex={-1} onKeyDown={(e) => e.key === "Escape" && onClose()}>
                <h2>{`Changes of "${name}"`}</h2>
                <p>{changes.length === 0 ? "It does the same as what is deployed." : isNew ? "It was never deployed: all of it is new." : "Against what is deployed. Places in the canvas are not listed."}</p>
                <div className="list">
                    <TabChanges changes={changes} />
                </div>
                <footer>
                    <SecondaryButton type="button" onClick={onClose}>
                        Close
                    </SecondaryButton>
                </footer>
            </Box>
        </Back>,
        document.body,
    );
};

export default TabChanges;

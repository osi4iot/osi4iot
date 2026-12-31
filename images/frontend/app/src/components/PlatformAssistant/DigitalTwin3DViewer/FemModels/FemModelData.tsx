// All the data of a FEM model, only to be read: its mesh and its groups, and each of its data. What selects a part of the
// mesh is highlighted in the 3D view when it is clicked.
import { FC, ReactNode, createContext, useContext, useMemo, useState } from "react";
import styled from "styled-components";
import { ChevronDown, ChevronRight, CircleAlert, Crosshair, TriangleAlert } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import type { FemModelProblem, FemModelSummary, Measure } from "./femModelsApi";
import { Json, inlineText, isScalar, itemSummary, numberText, sectionsOf, unitOf } from "./modelData";
import type { ViewSelection } from "./modelView";

const Section = styled.section`
    border-bottom: 1px solid ${c.divider};
    padding: 4px 0;

    h3 {
        margin: 0;
    }
`;

const Heading = styled.button`
    width: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border: 0;
    background: transparent;
    color: ${c.text};
    font: 500 13px Roboto, Arial, sans-serif;
    text-align: left;
    cursor: pointer;
    ${focusRing}

    svg {
        width: 14px;
        height: 14px;
        flex: none;
        color: ${c.textMuted};
    }
    small {
        margin-left: auto;
        color: ${c.textMuted};
        font-weight: 400;
    }
`;

const Row = styled.div<{ $depth: number }>`
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 3px 10px 3px ${({ $depth }) => 28 + 14 * $depth}px;
    font-size: 12px;
    color: ${c.textSecondary};
    overflow-wrap: anywhere;

    > span:first-child {
        flex: none;
        max-width: 55%;
        color: ${c.textMuted};
    }
    > span:last-child {
        margin-left: auto;
        text-align: right;
        font-variant-numeric: tabular-nums;
    }
`;

const Node = styled.button<{ $depth: number; $on: boolean }>`
    width: 100%;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px 4px ${({ $depth }) => 10 + 14 * $depth}px;
    border: 0;
    background: ${({ $on }) => ($on ? c.accentSoft : "transparent")};
    color: ${({ $on }) => ($on ? c.text : c.textSecondary)};
    font: 400 12px Roboto, Arial, sans-serif;
    text-align: left;
    cursor: pointer;
    ${focusRing}

    &:hover {
        background: ${({ $on }) => ($on ? c.accentSoft : c.hover)};
    }
    svg {
        width: 13px;
        height: 13px;
        flex: none;
        color: ${c.textMuted};
    }
    b {
        flex: none;
        max-width: 45%;
        overflow-wrap: anywhere;
        font-weight: 500;
        color: ${c.text};
    }
    span {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: ${c.textMuted};
    }
    .target {
        margin-left: auto;
        color: ${({ $on }) => ($on ? c.accentText : c.textDisabled)};
    }
`;

const More = styled.button`
    margin: 4px 28px 8px;
    padding: 3px 10px;
    border: 1px solid ${c.border};
    border-radius: 6px;
    background: ${c.raised};
    color: ${c.textSecondary};
    font-size: 12px;
    cursor: pointer;
    ${focusRing}
`;

const Problem = styled.div<{ $error: boolean }>`
    display: flex;
    gap: 8px;
    padding: 5px 10px;
    font-size: 12px;
    color: ${c.textSecondary};
    overflow-wrap: anywhere;

    svg {
        width: 14px;
        height: 14px;
        flex: none;
        margin-top: 1px;
        color: ${({ $error }) => ($error ? c.danger : "#f6bd16")};
    }
    code {
        color: ${c.text};
    }
`;

interface Highlighting {
    selections: Record<string, ViewSelection>;
    highlighted: string | null;
    onHighlight: (path: string | null) => void;
}
const HighlightContext = createContext<Highlighting>({ selections: {}, highlighted: null, onHighlight: () => undefined });

const PAGE = 50;

// one that opens, and that highlights its part of the mesh
const Item: FC<{ path: string; name: string; summary?: string; depth: number; children?: ReactNode }> = ({ path, name, summary, depth, children }) => {
    const { selections, highlighted, onHighlight } = useContext(HighlightContext);
    const [open, setOpen] = useState(false);
    const selects = path in selections;
    const on = highlighted === path;
    const click = () => {
        if (children) setOpen(!open || (selects && !on));
        if (selects) onHighlight(on ? null : path);
    };
    return (
        <>
            <Node
                type="button"
                $depth={depth}
                $on={on}
                aria-expanded={children ? open : undefined}
                aria-pressed={selects ? on : undefined}
                title={selects ? "Show it in the 3D view" : undefined}
                onClick={click}
            >
                {children && (open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />)}
                <b>{name}</b>
                {!open && summary && <span>{summary}</span>}
                {selects && <Crosshair className="target" aria-hidden="true" />}
            </Node>
            {open && children}
        </>
    );
};

const List: FC<{ values: Json[]; path: string; depth: number; nameOf: (i: number) => string }> = ({ values, path, depth, nameOf }) => {
    const [shown, setShown] = useState(PAGE);
    return (
        <>
            {values.slice(0, shown).map((v, i) => (
                <Value key={i} name={nameOf(i)} value={v} path={`${path}[${i}]`} depth={depth} />
            ))}
            {values.length > shown && (
                <More type="button" onClick={() => setShown(shown + 4 * PAGE)}>
                    Show more ({values.length - shown} left)
                </More>
            )}
        </>
    );
};

const Value: FC<{ name: string; value: Json; path: string; depth: number }> = ({ name, value, path, depth }) => {
    const line = inlineText(value);
    if (line !== null && (isScalar(value) || !(value as Json[]).some((v) => typeof v === "object" && v !== null && !Array.isArray(v)))) {
        const unit = typeof value === "string" ? "" : unitOf(path);
        return (
            <Row $depth={depth}>
                <span>{name}</span>
                <span>
                    {line}
                    {unit && ` ${unit}`}
                </span>
            </Row>
        );
    }
    return (
        <Item path={path} name={name} summary={itemSummary(value)} depth={depth}>
            <Inside value={value} path={path} depth={depth + 1} />
        </Item>
    );
};

const Inside: FC<{ value: Json; path: string; depth: number }> = ({ value, path, depth }) => {
    if (Array.isArray(value)) return <List values={value} path={path} depth={depth} nameOf={(i) => `[${i}]`} />;
    if (isScalar(value)) return <Value name="" value={value} path={path} depth={depth} />;
    return (
        <>
            {Object.entries(value).map(([key, v]) => (
                <Value key={key} name={key} value={v} path={`${path}.${key}`} depth={depth} />
            ))}
        </>
    );
};

const Fold: FC<{ title: string; count?: number; open?: boolean; children: ReactNode }> = ({ title, count, open: first = false, children }) => {
    const [open, setOpen] = useState(first);
    return (
        <Section>
            <h3>
                <Heading type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
                    {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                    {title}
                    {count !== undefined && <small>{count}</small>}
                </Heading>
            </h3>
            {open && children}
        </Section>
    );
};

const rounded = (n: number) => numberText(Number(n.toPrecision(5)));

export const measureText = (m: Measure | undefined): string =>
    !m
        ? ""
        : [m.length ? `${rounded(m.length)} m` : "", m.area ? `${rounded(m.area)} m²` : "", m.volume ? `${rounded(m.volume)} m³` : ""].filter(Boolean).join(" · ");

export const sizeText = (box: [number[], number[]] | undefined, dim = 3): string =>
    box ? `${box[0].slice(0, dim).map((lo, i) => rounded(box[1][i] - lo)).join(" × ")} m` : "";

const countOfValue = (v: Json): number => (isScalar(v) ? 1 : Object.keys(v).length);

interface FemModelDataProps extends Highlighting {
    data: Record<string, unknown>;
    summary: FemModelSummary;
    problems: FemModelProblem[];
}

const FemModelData: FC<FemModelDataProps> = ({ data, summary: s, problems, selections, highlighted, onHighlight }) => {
    const sections = useMemo(() => sectionsOf(data), [data]);
    const highlighting = useMemo(() => ({ selections, highlighted, onHighlight }), [selections, highlighted, onHighlight]);
    const row = (name: string, value: ReactNode) =>
        value !== undefined && value !== "" && (
            <Row $depth={0} key={name}>
                <span>{name}</span>
                <span>{value}</span>
            </Row>
        );
    const [sets, groups] = [Object.entries(s.sets ?? {}), Object.entries(s.groups ?? {})];
    const estimate = s.estimate;
    return (
        <HighlightContext.Provider value={highlighting}>
            {problems.length > 0 && (
                <Fold title={problems.some((p) => p.level === "error") ? "Problems: it cannot be calculated" : "Warnings"} count={problems.length} open>
                    {problems.map((p, i) => (
                        <Problem key={i} $error={p.level === "error"}>
                            {p.level === "error" ? <CircleAlert aria-label="Error" /> : <TriangleAlert aria-label="Warning" />}
                            <span>
                                {p.path && <code>{p.path}: </code>}
                                {p.message}
                            </span>
                        </Problem>
                    ))}
                </Fold>
            )}
            <Fold title="Mesh" open>
                {row("Nodes", s.nodes)}
                {row("Elements", s.elements)}
                {Object.entries(s.types ?? {}).map(([type, n]) => row(type, n))}
                {row("Size", sizeText(s.box, s.dim))}
                {row("Total", measureText(s.measure))}
                {s.quality && row("Shape quality", `${s.quality.min.toFixed(2)} worst, ${s.quality.mean.toFixed(2)} mean`)}
                {s.quality && s.quality.poor > 0 && row("Poor elements", `${s.quality.poor}: ${s.quality.worst.join(", ")}`)}
                {row("Equations", estimate?.equations ?? s.equations)}
                {estimate && row("Solver by default", estimate.solver)}
                {estimate && row("Memory estimated", `${rounded(estimate.memoryMB)} MB`)}
                {s.noEstimate && row("Memory estimated", s.noEstimate)}
            </Fold>
            {groups.length > 0 && (
                <Fold title="Groups of elements" count={groups.length}>
                    {groups.map(([name, m]) => (
                        <Item key={name} path={`elementSets.${name}`} name={name} depth={1} summary={[`${m.elements} elements`, measureText(m)].filter(Boolean).join(" · ")} />
                    ))}
                </Fold>
            )}
            {sets.length > 0 && (
                <Fold title="Groups of nodes" count={sets.length}>
                    {sets.map(([name, n]) => (
                        <Item key={name} path={`sets.${name}`} name={name} depth={1} summary={`${n} nodes`} />
                    ))}
                </Fold>
            )}
            {sections.map((section) => (
                <Fold
                    key={section.title}
                    title={section.title}
                    open={section.title === "Analysis"}
                    count={section.title === "Analysis" ? undefined : section.entries.reduce((n, e) => n + countOfValue(e.value), 0)}
                >
                    {section.entries.map(({ key, label, value }) =>
                        isScalar(value) || (label && (section.entries.length > 1 || section.title === "Other data")) ? (
                            <Value key={key} name={label || key} value={value} path={key} depth={0} />
                        ) : (
                            <Inside key={key} value={value} path={key} depth={0} />
                        ),
                    )}
                </Fold>
            ))}
        </HighlightContext.Provider>
    );
};

export default FemModelData;

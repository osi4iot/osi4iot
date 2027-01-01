// A table in time: its two columns, pasted from a spreadsheet, and its curve.
import { FC, useMemo } from "react";
import styled from "styled-components";
import { panelColors as c } from "../AssistantPanel/controls";
import { readTable, tableSummary, TimeTable, timesOf } from "./timeTable";

const Curve = styled.svg`
    display: block;
    width: 100%;
    height: 56px;
    border: 1px solid ${c.border};
    border-radius: 5px;
    background: ${c.field};

    polyline {
        fill: none;
        stroke: ${c.accent};
        stroke-width: 1.5;
        vector-effect: non-scaling-stroke;
    }
`;

const Area = styled.textarea`
    box-sizing: border-box;
    width: 100%;
    min-height: 72px;
    padding: 6px 8px;
    border: 1px solid ${c.border};
    border-radius: 6px;
    background: ${c.field};
    color: ${c.text};
    font: 400 12px "Roboto Mono", monospace;
    resize: vertical;
`;

const MAX_DRAWN = 600;

export const TableCurve: FC<{ table: TimeTable }> = ({ table }) => {
    const points = useMemo(() => {
        const t = timesOf(table);
        const low = table.v.reduce((a, b) => Math.min(a, b));
        const high = table.v.reduce((a, b) => Math.max(a, b));
        const span = t[t.length - 1] - t[0] || 1;
        // (of many, the lowest and the highest of each stretch: no peak is lost)
        const stretch = Math.max(1, Math.ceil((2 * t.length) / MAX_DRAWN));
        const drawn: number[] = [];
        for (let i = 0; i < t.length; i += stretch) {
            const of = Array.from({ length: Math.min(stretch, t.length - i) }, (_, k) => i + k);
            const least = of.reduce((a, b) => (table.v[b] < table.v[a] ? b : a));
            const most = of.reduce((a, b) => (table.v[b] > table.v[a] ? b : a));
            drawn.push(...new Set([Math.min(least, most), Math.max(least, most)]));
        }
        return drawn.map((i) => `${((t[i] - t[0]) / span) * 100},${high === low ? 20 : 38 - ((table.v[i] - low) / (high - low)) * 36}`).join(" ");
    }, [table]);
    return (
        <Curve viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={`Curve of ${tableSummary(table)}`}>
            <polyline points={points} />
        </Curve>
    );
};

interface TableFieldProps {
    label: string;
    text: string;
    onChange: (text: string) => void;
    onDone?: () => void;
    // what an empty field means, and its table
    placeholder?: string;
    empty?: TimeTable | null;
}

const TableField: FC<TableFieldProps> = ({ label, text, onChange, onDone, placeholder = "0\t0\n10\t5\n20\t3", empty }) => {
    const table = useMemo(() => (text.trim() === "" ? (empty ?? null) : readTable(text)), [text, empty]);
    return (
        <>
            <Area aria-label={label} rows={4} spellCheck={false} value={text} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={onDone} />
            {typeof table === "string" ? (
                <span role="alert" style={{ color: c.danger }}>
                    {table}
                </span>
            ) : (
                table && (
                    <>
                        <TableCurve table={table} />
                        <span>{tableSummary(table)}</span>
                    </>
                )
            )}
        </>
    );
};

export default TableField;

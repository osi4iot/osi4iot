// The parameters of a FEM model in its data: what each one is called, its unit, its value by default and its limits.
import { FC, useState } from "react";
import styled from "styled-components";
import { Trash2 } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import { numberText } from "./modelData";
import type { Data } from "./modelEdit";
import { Parameter, changeParameter, isTable, makeTableParameter, parametersOf, placesOf, removeParameter, renameParameter, tablesOf } from "./modelParameters";
import TableField, { TableCurve } from "./TableField";
import { asTable, tableSummary, tableText, TimeTable } from "./timeTable";
import { Button } from "./parts";

const Box = styled.div`
    margin: 4px 10px 8px 28px;
    padding: 8px;
    border: 1px solid ${c.border};
    border-radius: 8px;
    font-size: 12px;
    color: ${c.textMuted};
    overflow-wrap: anywhere;

    > div {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
        gap: 6px;
    }
    label {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    input {
        box-sizing: border-box;
        width: 100%;
        padding: 4px 6px;
        border: 1px solid ${c.border};
        border-radius: 5px;
        background: ${c.field};
        color: ${c.text};
        font: 400 12px Roboto, Arial, sans-serif;
        ${focusRing}
    }
    b {
        font-weight: 500;
        color: ${c.text};
    }
    p {
        margin: 6px 0 0;
    }
    .error {
        color: ${c.danger};
    }
`;

const Hint = styled.p`
    margin: 0;
    padding: 2px 10px 8px 28px;
    font-size: 12px;
    color: ${c.textMuted};
`;

const textOf = (v: unknown): string => (typeof v === "number" ? numberText(v) : typeof v === "string" ? v : "");

// the table by default of a parameter, which is changed when it is right
const TableDefault: FC<{ name: string; table: TimeTable; change: (text: string) => void }> = ({ name, table, change }) => {
    const before = tableText(table);
    const [text, setText] = useState(before);
    return <TableField label={`By default of ${name}`} text={text} onChange={setText} onDone={() => text !== before && change(text)} />;
};

const One: FC<{ name: string; of: Parameter; data: Data; onChange?: (data: Data) => void }> = ({ name, of, data, onChange }) => {
    const [error, setError] = useState("");
    const places = placesOf(data, name);
    const table = isTable(of);
    const byDefault = table ? asTable(of.default) : null;
    const where = places.length === 0 ? "No value of the model has it." : `In ${places.slice(0, 4).join(", ")}${places.length > 4 ? ` and ${places.length - 4} more` : ""}.`;
    if (!onChange) {
        const limits = [of.min !== undefined && `from ${numberText(of.min)}`, of.max !== undefined && `to ${numberText(of.max)}`].filter(Boolean).join(" ");
        return (
            <Box>
                <b>{of.label || name}</b> {of.label && `(${name})`} · {table ? `a table in time${byDefault ? `: ${tableSummary(byDefault)}` : ""}` : `${textOf(of.default)} ${of.unit ?? ""}`} {limits && `· ${limits}`}
                <p>{where}</p>
                {byDefault && <TableCurve table={byDefault} />}
            </Box>
        );
    }
    const field = (title: string, value: string, change: (text: string) => Data | string) => (
        <label>
            {title}
            <input
                // (a change that is not taken leaves what was written, with what is wrong)
                key={value}
                aria-label={`${title} of ${name}`}
                defaultValue={value}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onBlur={(e) => {
                    if (e.target.value === value) return setError("");
                    const next = change(e.target.value);
                    setError(typeof next === "string" ? next : "");
                    if (typeof next !== "string" && next !== data) onChange(next);
                }}
            />
        </label>
    );
    const key = (title: string, k: keyof Parameter) => field(title, textOf(of[k]), (text) => changeParameter(data, name, k, text));
    return (
        <Box>
            <div>
                {field("Name", name, (text) => renameParameter(data, name, text.trim()))}
                {key("Label", "label")}
                {key("Unit", "unit")}
                {!table && key("By default", "default")}
                {key("Minimum", "min")}
                {key("Maximum", "max")}
            </div>
            {byDefault && (
                <div style={{ display: "block", marginTop: 6 }}>
                    By default, the time (s) and the value: two columns, as they are copied from a spreadsheet.
                    <TableDefault
                        key={tableText(byDefault)}
                        name={name}
                        table={byDefault}
                        change={(text) => {
                            const next = changeParameter(data, name, "default", text);
                            setError(typeof next === "string" ? next : "");
                            if (typeof next !== "string" && next !== data) onChange(next);
                        }}
                    />
                </div>
            )}
            <p>{where}</p>
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
            <p>
                <Button type="button" aria-label={`Delete the parameter ${name}`} title="Its value by default stays in the model" onClick={() => onChange(removeParameter(data, name))}>
                    <Trash2 aria-hidden="true" /> Delete
                </Button>
            </p>
        </Box>
    );
};

const ModelParameters: FC<{ data: Data; onChange?: (data: Data) => void }> = ({ data, onChange }) => {
    const all = Object.entries(parametersOf(data));
    return (
        <>
            {all.map(([name, of]) => (
                <One key={name} name={name} of={of} data={data} onChange={onChange} />
            ))}
            {onChange &&
                tablesOf(data).map((name) => (
                    <Hint key={name} as="div" style={{ paddingTop: 4 }}>
                        <Button type="button" title="Each calculation may then have its own table" onClick={() => onChange(makeTableParameter(data, name))}>
                            Make the table {name} a parameter
                        </Button>
                    </Hint>
                ))}
            {onChange && <Hint>A parameter is a value that is given in each calculation. Make one with the button {"{ }"} beside a number of the data.</Hint>}
        </>
    );
};

export default ModelParameters;

// The buttons of a Text panel, in its editor: each one launches an action of the pipeline (an Action node) with the values
// written here; those left empty are the defaults of the action.
import { FC } from "react";
import styled from "styled-components";
import { Plus, Trash2 } from "lucide-react";
import type { ActionParameter, PipelineAction } from "../Pipeline/actionNode";
import { MAX_PANEL_ACTIONS, type PanelAction } from "./workspaceLayout";

const Box = styled.fieldset`
    margin: 0;
    padding: 0;
    border: none;
    max-height: 210px;
    overflow-y: auto;

    legend {
        padding: 0;
        margin-bottom: 6px;
        color: #9aa1aa;
        font-size: 12px;
        font-weight: 600;
    }
    p {
        margin: 0;
        font-size: 12px;
        color: #7d848d;
    }
`;

const Row = styled.div`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;

    input[type="text"] {
        width: 170px;
    }
    label {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: #9aa1aa;
    }
    label input[type="text"],
    label select {
        width: 110px;
    }
    button {
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border: 1px solid #2c3137;
        border-radius: 8px;
        background: transparent;
        color: #c7cbd1;
        cursor: pointer;
    }
    svg {
        width: 14px;
        height: 14px;
    }
`;

const Add = styled.button`
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 11px;
    border: 1px solid #2c3137;
    border-radius: 8px;
    background: #1b1e22;
    color: #d5d9de;
    font-size: 13px;
    cursor: pointer;

    svg {
        width: 14px;
        height: 14px;
    }
`;

// what is written for a parameter, with its type
export const typedValue = (parameter: Pick<ActionParameter, "type">, text: string): string | number | boolean => {
    if (parameter.type === "boolean") return text === "true";
    if (parameter.type === "number" || parameter.type === "integer") {
        const n = Number(text.replace(",", "."));
        return text.trim() !== "" && Number.isFinite(n) ? n : text;
    }
    return text;
};

interface Props {
    value: PanelAction[];
    actions: PipelineAction[];
    onChange: (value: PanelAction[]) => void;
}

const PanelActionsEditor: FC<Props> = ({ value, actions, onChange }) => {
    const change = (index: number, next: Partial<PanelAction>) => onChange(value.map((v, i) => (i === index ? { ...v, ...next } : v)));
    const setValue = (index: number, parameter: ActionParameter, text: string) => {
        const values = { ...value[index].values };
        if (text === "") delete values[parameter.name];
        else values[parameter.name] = typedValue(parameter, text);
        change(index, { values: Object.keys(values).length > 0 ? values : undefined });
    };
    return (
        <Box>
            <legend>Buttons that launch actions of the pipeline</legend>
            {actions.length === 0 && value.length === 0 && <p>The pipeline has no Action node: add one in an Operate tab to launch it from here.</p>}
            {value.map((button, index) => {
                const found = actions.find((a) => a.name === button.action);
                return (
                    <Row key={index} role="group" aria-label={`Button ${index + 1}`}>
                        <select aria-label="Action" value={button.action} onChange={(e) => change(index, { action: e.target.value, values: undefined })}>
                            {!found && <option value={button.action}>{button.action} (not in the pipeline)</option>}
                            {actions.map((a) => (
                                <option key={a.name} value={a.name}>
                                    {a.name}
                                </option>
                            ))}
                        </select>
                        <input type="text" aria-label="Text of the button" value={button.label} maxLength={80} onChange={(e) => change(index, { label: e.target.value })} />
                        {(found?.parameters ?? []).map((p) => {
                            const written = button.values?.[p.name];
                            const text = written === undefined ? "" : String(written);
                            const options = p.type === "boolean" ? ["true", "false"] : (p.enum ?? "").split(",").map((o) => o.trim()).filter(Boolean);
                            return (
                                <label key={p.name} title={p.description}>
                                    {p.name}
                                    {options.length > 0 ? (
                                        <select value={text} onChange={(e) => setValue(index, p, e.target.value)}>
                                            <option value="">{`(${p.default ?? "default"})`}</option>
                                            {options.map((o) => (
                                                <option key={o} value={o}>
                                                    {o}
                                                </option>
                                            ))}
                                        </select>
                                    ) : (
                                        <input type="text" value={text} placeholder={String(p.default ?? "")} onChange={(e) => setValue(index, p, e.target.value)} />
                                    )}
                                    {p.unit}
                                </label>
                            );
                        })}
                        <button type="button" aria-label={`Remove the button ${button.label}`} title="Remove" onClick={() => onChange(value.filter((_, i) => i !== index))}>
                            <Trash2 aria-hidden="true" />
                        </button>
                    </Row>
                );
            })}
            {actions.length > 0 && value.length < MAX_PANEL_ACTIONS && (
                <Add type="button" onClick={() => onChange([...value, { action: actions[0].name, label: actions[0].name.replaceAll("_", " ") }])}>
                    <Plus aria-hidden="true" />
                    Add a button
                </Add>
            )}
        </Box>
    );
};

export default PanelActionsEditor;

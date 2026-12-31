// Settings of an Action node: what someone can launch, with which parameters, and who.
import { FC } from "react";
import { ACTION_EFFECTS, type ActionEffect, type ActionSettings } from "./actionNode";
import AiToolParametersEditor from "./AiToolParametersEditor";
import { CheckboxInput, FormGroup, Input, Label, Select, TextArea } from "./types";

interface Props {
    settings: ActionSettings;
    onChange: (field: string, value: any) => void;
}

const hint = { fontWeight: 400, color: "#9ca3af", fontSize: 12 };

const ActionSettingsEditor: FC<Props> = ({ settings, onChange }) => {
    const effects = settings.effects ?? [];
    const toggle = (effect: ActionEffect, on: boolean) =>
        onChange("effects", ACTION_EFFECTS.map((e) => e.value).filter((e) => (e === effect ? on : effects.includes(e))));
    return (
        <>
            <FormGroup>
                <Label htmlFor="action-name">
                    Name <span style={hint}>(the buttons launch it by its name)</span>
                </Label>
                <Input id="action-name" type="text" value={settings.actionName ?? ""} placeholder="calculate_wind" onChange={(e: { target: { value: string } }) => onChange("actionName", e.target.value)} />
            </FormGroup>
            <FormGroup>
                <Label htmlFor="action-description">Description</Label>
                <TextArea
                    id="action-description"
                    rows={2}
                    value={settings.description ?? ""}
                    placeholder="Wind around the buildings with OpenFOAM, one direction"
                    onChange={(e: { target: { value: string } }) => onChange("description", e.target.value)}
                />
            </FormGroup>
            <FormGroup>
                <Label>Parameters</Label>
                <AiToolParametersEditor action value={settings.parameters ?? []} onChange={(parameters) => onChange("parameters", parameters)} />
            </FormGroup>
            <FormGroup>
                <Label>Effect</Label>
                {ACTION_EFFECTS.map((e) => (
                    <label key={e.value} style={{ display: "flex", alignItems: "center", gap: 8, margin: "4px 0", color: "#d1d5db", fontSize: 13 }}>
                        <CheckboxInput type="checkbox" checked={effects.includes(e.value)} onChange={(ev: { target: { checked: boolean } }) => toggle(e.value, ev.target.checked)} />
                        {e.label} <span style={hint}>({e.hint})</span>
                    </label>
                ))}
            </FormGroup>
            <FormGroup>
                <Label htmlFor="action-time">
                    Estimated time <span style={hint}>(a text, shown with the button)</span>
                </Label>
                <Input id="action-time" type="text" value={settings.estimatedTime ?? ""} placeholder="about 20 min" onChange={(e: { target: { value: string } }) => onChange("estimatedTime", e.target.value)} />
            </FormGroup>
            <FormGroup>
                <Label htmlFor="action-role">Who can launch it</Label>
                <Select id="action-role" value={settings.minRole ?? "Editor"} onChange={(e: { target: { value: string } }) => onChange("minRole", e.target.value)}>
                    <option value="Viewer">All the members of the group</option>
                    <option value="Editor">Editors and administrators</option>
                    <option value="Admin">Administrators</option>
                </Select>
            </FormGroup>
            <FormGroup>
                <Label htmlFor="action-confirm">Confirmation before it starts</Label>
                <Select id="action-confirm" value={settings.confirm ?? "agent"} onChange={(e: { target: { value: string } }) => onChange("confirm", e.target.value)}>
                    <option value="agent">Only when the agent of the chat asks for it</option>
                    <option value="always">Always</option>
                    <option value="never">Never</option>
                </Select>
            </FormGroup>
            <FormGroup>
                <Label htmlFor="action-running">If it is already running</Label>
                <Select id="action-running" value={settings.ifRunning ?? "skip"} onChange={(e: { target: { value: string } }) => onChange("ifRunning", e.target.value)}>
                    <option value="skip">Skip the new one</option>
                    <option value="queue">Leave one waiting</option>
                </Select>
            </FormGroup>
        </>
    );
};

export default ActionSettingsEditor;

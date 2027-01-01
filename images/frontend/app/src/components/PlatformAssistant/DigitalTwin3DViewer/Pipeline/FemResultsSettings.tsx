// The settings of a FEM Results node: which calculation, and which of its results, with their checks.
import { FC, useId } from "react";
import styled from "styled-components";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useAuthDispatch, useAuthState } from "../../../../contexts/authContext";
import { FemModel, FemModelVersion, listFemModels, listFemModelVersions } from "../FemModels/femModelsApi";
import { FormGroup, Hint, Input, Label, Note, Select } from "./settingsParts";
import { Button } from "./types";
import { FEM_CHECKS, FEM_RESULT_FIELDS, FEM_STATISTICS, FemResultsSettings, FemResultValue } from "./signalNodes";

const Value = styled.fieldset`
    margin: 0 0 10px;
    padding: 10px;
    border: 1px solid #4b5563;
    border-radius: 6px;
    background: #2f3743;

    > div {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
        gap: 8px;
        align-items: end;
    }
    label {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
        color: #d1d5db;
        font-size: 12px;
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        margin-top: 8px;
        padding: 4px 8px;
        border: 1px solid #4b5563;
        border-radius: 6px;
        background: transparent;
        color: #c9c9c9;
        font-size: 12px;
        cursor: pointer;
    }
`;

type Change = { target: { value: string } };

interface Props {
    settings: FemResultsSettings;
    onChange: (key: string, value: unknown) => void;
    twin?: { groupId: Id; digitalTwinId: Id };
}

const FemResultsSettingsEditor: FC<Props> = ({ settings, onChange, twin }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const auth = { accessToken, refreshToken, authDispatch };
    const ids = useId();
    const models = useQuery<FemModel[]>({
        queryKey: ["femModels", twin?.digitalTwinId],
        queryFn: () => listFemModels(twin!.groupId, twin!.digitalTwinId, auth),
        enabled: twin !== undefined,
    });
    const ofModel = settings.source === "model";
    const model = settings.model ?? "";
    const version = settings.version ?? 0;
    const chosen = models.data?.find((m) => m.name === model);
    const versions = useQuery<FemModelVersion[]>({
        queryKey: ["femModelVersions", chosen?.id, chosen?.version.version],
        queryFn: () => listFemModelVersions(twin!.groupId, chosen!.id, auth),
        enabled: ofModel && twin !== undefined && chosen !== undefined,
    });
    const ready = (versions.data ?? []).filter((v) => v.state === "ready");
    // the groups and sets that may be named: those of the model chosen, or of any of the twin
    const summaries = ofModel ? [(version === 0 ? ready[0] : ready.find((v) => v.version === version))?.summary] : (models.data ?? []).map((m) => m.version.summary);
    const groups = [...new Set(summaries.flatMap((s) => [s?.modelGroups, s?.groups, s?.sets].flatMap((of) => Object.keys(of ?? {}))))].sort();
    const values = settings.values ?? [];
    const change = (i: number, next: Partial<FemResultValue>) => onChange("values", values.map((v, k) => (k === i ? { ...v, ...next } : v)));
    return (
        <>
            <FormGroup>
                <Label>Results of</Label>
                <Select aria-label="Results of" value={settings.source ?? "message"} onChange={(e: Change) => onChange("source", e.target.value)}>
                    <option value="message">the calculation of the message (the end of a FEM Runner)</option>
                    <option value="model">the last calculation of a FEM model of the twin</option>
                </Select>
            </FormGroup>
            {ofModel && (
                <>
                    <FormGroup>
                        <Label>
                            FEM model of the twin <Hint>(of its tab FEM Models)</Hint>
                        </Label>
                        <Select aria-label="FEM model of the twin" value={model} onChange={(e: Change) => onChange("model", e.target.value)}>
                            {!chosen && <option value={model}>{model === "" ? (models.data?.length === 0 ? "There are none yet" : "Choose one") : model}</option>}
                            {(models.data ?? []).map((m) => (
                                <option key={m.id} value={m.name}>
                                    {m.title ? `${m.title} (${m.name})` : m.name}
                                </option>
                            ))}
                        </Select>
                    </FormGroup>
                    <FormGroup>
                        <Label>Version</Label>
                        <Select aria-label="Version" value={String(version)} onChange={(e: Change) => onChange("version", Number(e.target.value))}>
                            <option value="0">any: that of its last calculation</option>
                            {version > 0 && !ready.some((v) => v.version === version) && <option value={version}>{version}</option>}
                            {ready.map((v) => (
                                <option key={v.version} value={v.version}>
                                    {v.version}
                                    {v.note ? `: ${v.note.slice(0, 60)}` : ""}
                                </option>
                            ))}
                        </Select>
                    </FormGroup>
                </>
            )}
            <Label>
                Values <Hint>(in payload.values; none: the whole report)</Hint>
            </Label>
            <datalist id={`${ids}fields`}>
                {FEM_RESULT_FIELDS.map((f) => (
                    <option key={f.value} value={f.value}>
                        {f.label}
                    </option>
                ))}
            </datalist>
            <datalist id={`${ids}groups`}>
                {groups.map((g) => (
                    <option key={g} value={g} />
                ))}
            </datalist>
            {values.map((v, i) => (
                <Value key={i} aria-label={`Value ${i + 1}`}>
                    <div>
                        <label>
                            Name
                            <Input type="text" value={v.name ?? ""} onChange={(e: Change) => change(i, { name: e.target.value })} />
                        </label>
                        <label>
                            Result
                            <Input type="text" list={`${ids}fields`} value={v.field ?? ""} placeholder="uz" onChange={(e: Change) => change(i, { field: e.target.value })} />
                        </label>
                        <label>
                            Group
                            <Input type="text" list={`${ids}groups`} value={v.group ?? ""} placeholder="the whole model" onChange={(e: Change) => change(i, { group: e.target.value })} />
                        </label>
                        <label>
                            What is taken
                            <Select value={v.statistic ?? "max"} onChange={(e: Change) => change(i, { statistic: e.target.value as FemResultValue["statistic"], ...(e.target.value === "series" ? { check: "" } : {}) })}>
                                {FEM_STATISTICS.map((s) => (
                                    <option key={s.value} value={s.value}>
                                        {s.label}
                                    </option>
                                ))}
                            </Select>
                        </label>
                        <label>
                            Multiplied by
                            <Input type="text" inputMode="decimal" value={`${v.scale ?? 1}`} title="0.000001: Pa to MPa; 1000: m to mm" onChange={(e: Change) => change(i, { scale: e.target.value })} />
                        </label>
                        {v.statistic !== "series" && (
                            <label>
                                Check
                                <Select value={v.check ?? ""} onChange={(e: Change) => change(i, { check: e.target.value })}>
                                    <option value="">none</option>
                                    {FEM_CHECKS.map((c) => (
                                        <option key={c} value={c}>
                                            must be {c}
                                        </option>
                                    ))}
                                </Select>
                            </label>
                        )}
                        {v.check && (
                            <label>
                                Limit
                                <Input type="text" inputMode="decimal" value={`${v.limit ?? ""}`} onChange={(e: Change) => change(i, { limit: e.target.value })} />
                            </label>
                        )}
                    </div>
                    <button type="button" aria-label={`Remove the value ${v.name || i + 1}`} onClick={() => onChange("values", values.filter((_, k) => k !== i))}>
                        <Trash2 size={14} aria-hidden="true" /> Remove
                    </button>
                </Value>
            ))}
            <Button
                type="button"
                variant="secondary"
                style={{ marginBottom: 14 }}
                onClick={() => onChange("values", [...values, { name: "", field: "", group: "", statistic: "max", scale: 1, check: "", limit: "" }])}
            >
                Add a value
            </Button>
            <Note>
                The results are in SI units (m, N, Pa) before they are multiplied. Outputs: 0 the values (payload.values, and payload.ok when there are checks), 1 the same message when a check is not met.
                {settings.source !== "model" && " Connect it to output 2 (end) of a FEM Runner."}
            </Note>
        </>
    );
};

export default FemResultsSettingsEditor;

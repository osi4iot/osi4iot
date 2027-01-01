// The FEM model of the digital twin that a FEM Runner node calculates: which one, its version, and where the value of each
// of its parameters comes from.
import { FC } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthDispatch, useAuthState } from "../../../../contexts/authContext";
import { FemModel, FemModelVersion, listFemModels, listFemModelVersions } from "../FemModels/femModelsApi";
import { isTable, Parameters } from "../FemModels/modelParameters";
import { readTable } from "../FemModels/timeTable";
import { FormGroup, Hint, Input, Label, Note, Problems, Select } from "./settingsParts";
import { twinParameterProblem } from "./signalNodes";
import { TextArea } from "./types";

interface Props {
    groupId: Id;
    digitalTwinId: Id;
    model: string;
    version: number;
    values: Record<string, string>;
    topicRefs: string[];
    onChange: (key: string, value: any) => void;
}

const FemRunnerTwinModel: FC<Props> = ({ groupId, digitalTwinId, model, version, values, topicRefs, onChange }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const auth = { accessToken, refreshToken, authDispatch };
    const models = useQuery<FemModel[]>({ queryKey: ["femModels", digitalTwinId], queryFn: () => listFemModels(groupId, digitalTwinId, auth) });
    const chosen = models.data?.find((m) => m.name === model);
    const versions = useQuery<FemModelVersion[]>({
        queryKey: ["femModelVersions", chosen?.id, chosen?.version.version],
        queryFn: () => listFemModelVersions(groupId, chosen?.id ?? "", auth),
        enabled: chosen !== undefined,
    });
    const ready = (versions.data ?? []).filter((v) => v.state === "ready");
    const used = version === 0 ? ready[0] : ready.find((v) => v.version === version);
    const parameters: Parameters = used?.summary.parameters ?? {};
    const given = Object.keys(values).filter((name) => `${values[name] ?? ""}`.trim() !== "");
    const problems = [
        ...(models.isSuccess && model !== "" && !chosen ? [`The digital twin has no FEM model ${model}.`] : []),
        ...(versions.isSuccess && !used ? [version === 0 ? "This FEM model has no version without errors yet." : `The version ${version} is not there, or has errors.`] : []),
        ...(used ? given.filter((name) => !(name in parameters)).map((name) => `The version ${used.version} has no parameter ${name}.`) : []),
        ...given.map((name) => twinParameterProblem(name, `${values[name]}`, topicRefs)).filter((p) => p !== ""),
    ];
    const names = [...Object.keys(parameters), ...(used ? given.filter((name) => !(name in parameters)) : [])];
    return (
        <>
            {problems.length > 0 && (
                <Problems role="alert">
                    {problems.map((p) => (
                        <div key={p}>{p}</div>
                    ))}
                </Problems>
            )}
            <FormGroup>
                <Label>
                    FEM model of the twin <Hint>(of its tab FEM Models)</Hint>
                </Label>
                <Select aria-label="FEM model of the twin" value={model} onChange={(e: { target: { value: string } }) => onChange("twinModel", e.target.value)}>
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
                <Select aria-label="Version" value={String(version)} onChange={(e: { target: { value: string } }) => onChange("twinVersion", Number(e.target.value))}>
                    <option value="0">the latest without errors{version === 0 && used ? ` (now ${used.version})` : ""}</option>
                    {version > 0 && !used && <option value={version}>{version}</option>}
                    {ready.map((v) => (
                        <option key={v.version} value={v.version}>
                            {v.version}
                            {v.note ? `: ${v.note.slice(0, 60)}` : ""}
                        </option>
                    ))}
                </Select>
            </FormGroup>
            {names.map((name) => {
                const p = parameters[name];
                const byDefault = !p ? "" : isTable(p) ? "the table of the model" : `${p.default}`;
                const field = {
                    "aria-label": `Value of ${name}`,
                    value: values[name] ?? "",
                    placeholder: byDefault,
                    onChange: (e: { target: { value: string } }) => {
                        const { [name]: _before, ...others } = values;
                        onChange("twinParameters", e.target.value === "" ? others : { ...others, [name]: e.target.value });
                    },
                };
                return (
                    <FormGroup key={name}>
                        <Label>
                            {p?.label || name} <Hint>({[name, p?.unit, p?.min !== undefined && `from ${p.min}`, p?.max !== undefined && `to ${p.max}`].filter(Boolean).join(", ")})</Hint>
                        </Label>
                        {p && isTable(p) ? (
                            <TextArea
                                rows={3}
                                {...field}
                                // the two columns of a spreadsheet are written as JSON, which is what the node has
                                onBlur={() => {
                                    if (field.value.trim() === "" || field.value.includes("{")) return;
                                    const table = readTable(field.value);
                                    if (typeof table !== "string") onChange("twinParameters", { ...values, [name]: JSON.stringify(table) });
                                }}
                            />
                        ) : (
                            <Input type="text" {...field} />
                        )}
                    </FormGroup>
                );
            })}
            {used && (
                <Note>
                    {Object.keys(parameters).length === 0
                        ? "This version has no parameters: each calculation is the same. Make them in the tab FEM Models, with the button { } beside a number."
                        : "A value is a number, several ([10, 20, 30]) for a study, or that of a topic: {{dev2pdb_1.speed|0}}. That of a table in time is {\"t\": [0, 1], \"v\": [0, 5]}, or its two columns copied from a spreadsheet. Empty: that of the model. Those of a message, payload.parameters = {name: value}, go before these."}
                </Note>
            )}
        </>
    );
};

export default FemRunnerTwinModel;

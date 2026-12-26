// The topic and sensor forms of the side panel of the asset graph (stage G4c, docs/grafo_assets.md §22.2).
// A topic is made in a device (the topics a device publishes or receives) or in an asset (those of its digital twin);
// admin_api gives it the next free reference of its type in the asset (dev2pdb_3), which the pipelines find it by, so
// its type and reference do not change afterwards. A sensor is made in a topic: it measures the topic's asset (another
// of its tree is chosen in its details). A custom sensor has its own icon and measurements (written, or a JSON file; §23);
// one from a template starts with those of the template.
import { ChangeEvent, FC, FormEvent, useMemo, useRef, useState } from "react";
import { AxiosError } from "axios";
import { toast } from "react-toastify";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { reloadTable, useTable } from "../../../state";
import { isMessageSchemaEditable, messageSchemaSourceText, messageSchemaText, messageSchemaTextError } from "../../../tools/messageSchema";
import { measurementsText, measurementsTextError, toMeasurements } from "../../../tools/measurements";
import { isTemplateOfOrg } from "../TableColumns/assetTypesColumns";
import { ISensorType } from "../TableColumns/sensorTypesColumns";
import { GraphForm as Form } from "./GraphAssetForm";
import { AssetGraph, assetOfNode, GraphNode } from "./assetGraphModel";
import IconField from "./IconField";
import { DEFAULT_ICON, LibraryIcon, ownIcons } from "./iconLibrary";

const domainName = getDomainName();
const protocol = getProtocol();

// the types of the topics of a device and of a digital twin (as admin_api's DEVICE_TOPIC_TYPES and TWIN_TOPIC_TYPES)
export const DEVICE_TOPIC_OPTIONS = [
    { value: "dev2pdb", label: "Device to platform DB" },
    { value: "dev2pdb_wt", label: "Device to platform DB with timestamp" },
    { value: "dev2pdb_ma", label: "Device to platform DB message array" },
    { value: "dev2dtm", label: "Device to digital twin (photos, video, audio…)" },
    { value: "dev2sim", label: "Device to simulator" },
    { value: "dtm2dev", label: "Digital twin to device (commands)" },
];
export const TWIN_TOPIC_OPTIONS = [
    { value: "dtm2pdb", label: "Digital twin to platform DB (computed sensors)" },
    { value: "dtm2sim", label: "Digital twin to simulator" },
    { value: "sim2dtm", label: "Simulator to digital twin" },
    { value: "sim2llm", label: "Simulator to LLM" },
    { value: "llm2sim", label: "LLM to simulator" },
    { value: "test", label: "Test topic" },
];
const NATS_ACCESS_OPTIONS = [
    { value: "Pub & Sub", label: "Subscribe & Publish" },
    { value: "Sub", label: "Subscribe" },
    { value: "Pub", label: "Publish" },
    { value: "None", label: "None" },
];

// the name of a topic without the trace admin_api adds to device and computed topics (" · dev2dtm_2 for Asset_<uid>")
export const ownTopicName = (description: string): string => {
    const trace = / ?·? ?(dev2dtm|dtm2dev|dtm2pdb)_\d+ for Asset_\S+$/;
    return (description ?? "").replace(trace, "").trim();
};

// the next free sensor reference among those of an asset: sensor_1, sensor_2…
export const nextSensorRef = (taken: string[]): string => {
    const used = new Set(taken.map((ref) => /^sensor_(\d+)$/.exec(ref)?.[1]).filter(Boolean).map(Number));
    let n = 1;
    while (used.has(n)) n++;
    return `sensor_${n}`;
};

const errorText = (err: unknown, fallback: string): string => {
    const data = (err as AxiosError<{ message?: string }>)?.response?.data;
    return data?.message || (err as Error)?.message || fallback;
};

const Buttons: FC<{ busy: boolean; label: string; onCancel: () => void; error: string | null }> = ({ busy, label, onCancel, error }) => (
    <>
        {error && (
            <span className="error" role="alert">
                {error}
            </span>
        )}
        <div className="buttons">
            <button type="button" onClick={onCancel}>
                Cancel
            </button>
            <button type="submit" disabled={busy}>
                {label}
            </button>
        </div>
    </>
);

export type TopicFormMode = { type: "create"; groupId: number; parent: GraphNode } | { type: "edit"; groupId: number; node: GraphNode };

export const GraphTopicForm: FC<{ mode: TopicFormMode; onDone: (nodeUid?: string | null) => void; onCancel: () => void }> = ({
    mode,
    onDone,
    onCancel,
}) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const topics = useTable("topics");
    const topic = mode.type === "edit" ? topics.find((t) => t.topicUid === mode.node.topicUid) : undefined;
    const options = mode.type === "create" ? (mode.parent.kind === "device" ? DEVICE_TOPIC_OPTIONS : TWIN_TOPIC_OPTIONS) : [];
    const [topicType, setTopicType] = useState(mode.type === "edit" ? (mode.node.topicType ?? "") : options[0].value);
    const [description, setDescription] = useState(mode.type === "edit" ? ownTopicName(topic?.description ?? mode.node.name) : "");
    const [access, setAccess] = useState(topic?.natsAccessControl ?? "Pub & Sub");
    const [schema, setSchema] = useState(topic ? messageSchemaText(topic.messageSchema) : "{}");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const editable = isMessageSchemaEditable(topicType);
    const [askingHash, setAskingHash] = useState(false);

    // a new hash (topicUid): the old subject stops working, so whoever knew it can no longer publish on it
    const changeHash = async () => {
        if (!topic) return;
        setError(null);
        setBusy(true);
        try {
            const url = `${protocol}://${domainName}/admin_api/topic/${mode.groupId}/changeUid/${topic.id}`;
            await getAxiosInstance(refreshToken, authDispatch).patch(url, null, axiosAuth(accessToken) as any);
            toast.success("Topic hash changed");
            ["topics", "sensors", "assetTopics"].forEach((t) => reloadTable(t as never));
            if (mode.type === "edit") onDone(mode.node.nodeUid);
        } catch (err) {
            setError(errorText(err, "The hash of the topic could not be changed"));
        } finally {
            setBusy(false);
        }
    };

    const send = async (e: FormEvent) => {
        e.preventDefault();
        if (!description.trim()) return setError("Write its name");
        if (description.trim().length > 190) return setError("At most 190 characters in its name");
        const schemaError = editable ? messageSchemaTextError(schema) : null;
        if (schemaError) return setError(schemaError);
        setError(null);
        setBusy(true);
        const http = getAxiosInstance(refreshToken, authDispatch);
        const config = axiosAuth(accessToken) as any;
        const fields = { description: description.trim(), natsAccessControl: access, ...(editable ? { messageSchema: schema } : {}) };
        try {
            if (mode.type === "create") {
                const { data } = await http.post(
                    `${protocol}://${domainName}/admin_api/asset_graph/${mode.groupId}/topic`,
                    { parentNodeUid: mode.parent.nodeUid, topicType, ...fields },
                    config,
                );
                toast.success(data.message ?? "The topic has been created");
                ["topics", "assetTopics"].forEach((t) => reloadTable(t as never));
                onDone(data.nodeUid ?? null);
            } else {
                await http.patch(`${protocol}://${domainName}/admin_api/asset_graph/${mode.groupId}/topic/${mode.node.nodeUid}`, fields, config);
                toast.success("Topic updated");
                reloadTable("topics");
                onDone(mode.node.nodeUid);
            }
        } catch (err) {
            setError(errorText(err, "The topic could not be saved"));
        } finally {
            setBusy(false);
        }
    };

    const title = mode.type === "edit" ? `Edit ${mode.node.name}` : `New topic in ${mode.parent.name}`;
    return (
        <Form onSubmit={(e) => void send(e)} aria-label={title} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
            <h2>{title}</h2>
            {mode.type === "create" ? (
                <>
                    <p>
                        {mode.parent.kind === "device"
                            ? `A topic that ${mode.parent.name} publishes or receives.`
                            : `A topic of the digital twin of ${mode.parent.name}.`}{" "}
                        Its reference (as dev2pdb_3), the next free one of its type in the asset, is how its pipeline finds it.
                    </p>
                    <label>
                        Type
                        <select value={topicType} onChange={(e) => setTopicType(e.target.value)}>
                            {options.map((o) => (
                                <option key={o.value} value={o.value}>
                                    {o.label} ({o.value})
                                </option>
                            ))}
                        </select>
                    </label>
                </>
            ) : (
                <p>
                    {mode.node.topicType}
                    {mode.node.topicRef ? ` · ${mode.node.topicRef}` : ""}: its type and reference stay (its pipeline finds it by them).
                </p>
            )}
            <label>
                Name
                <input value={description} maxLength={190} onChange={(e) => setDescription(e.target.value)} autoFocus />
            </label>
            <label>
                NATS access
                <select value={access} onChange={(e) => setAccess(e.target.value)}>
                    {NATS_ACCESS_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                            {o.label}
                        </option>
                    ))}
                </select>
            </label>
            {editable ? (
                <label>
                    Message schema (JSON schema)
                    <textarea value={schema} rows={8} spellCheck={false} onChange={(e) => setSchema(e.target.value)} style={{ fontFamily: "monospace" }} />
                </label>
            ) : (
                <span className="hint">{messageSchemaSourceText(topicType)}</span>
            )}
            {topic && (
                <>
                    <span className="hint">Topic hash: {topic.topicUid}</span>
                    {askingHash && (
                        <span className="hint" role="alert">
                            Its devices must publish on the new hash: with the old one their messages no longer arrive. The other changes of
                            this form are not saved.
                        </span>
                    )}
                    <div className="buttons">
                        {askingHash && (
                            <button type="button" disabled={busy} onClick={() => setAskingHash(false)}>
                                Keep the hash
                            </button>
                        )}
                        <button type="button" disabled={busy} onClick={() => (askingHash ? void changeHash() : setAskingHash(true))}>
                            {askingHash ? "Change it" : "Change hash…"}
                        </button>
                    </div>
                </>
            )}
            <Buttons busy={busy} label={mode.type === "create" ? "Create" : "Save"} onCancel={onCancel} error={error} />
        </Form>
    );
};

// what a custom sensor starts with, to be changed
const MEASUREMENTS_EXAMPLE = measurementsText({ value: { type: "number", label: "Value", units: "-" } });

export type SensorFormMode = { type: "create"; groupId: number; topic: GraphNode } | { type: "edit"; groupId: number; node: GraphNode };

export const GraphSensorForm: FC<{
    mode: SensorFormMode;
    graph: AssetGraph;
    onDone: (nodeUid?: string | null) => void;
    onCancel: () => void;
}> = ({ mode, graph, onDone, onCancel }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const groupsManaged = useTable("groupsManaged");
    const sensorTypes = useTable("sensorTypes") as ISensorType[];
    const sensors = useTable("sensors");
    const topics = useTable("topics");
    const orgId = groupsManaged.find((g) => g.id === mode.groupId)?.orgId;
    const sensor = mode.type === "edit" ? sensors.find((s) => s.sensorUid === mode.node.sensorUid) : undefined;
    const topicNode = mode.type === "create" ? mode.topic : undefined;
    // the asset of the topic: the sensor measures it
    const asset = topicNode ? assetOfNode(graph, topicNode.nodeUid) : undefined;
    const templates = useMemo(
        () => sensorTypes.filter((t) => isTemplateOfOrg(t, orgId)).sort((a, b) => a.type.localeCompare(b.type)),
        [sensorTypes, orgId],
    );
    const first = mode.type === "edit" ? templates.find((t) => t.id === sensor?.sensorTypeId) : templates[0];
    const [templateId, setTemplateId] = useState<number | null>(first?.id ?? null);
    const [settings, setSettings] = useState<"custom" | "template">(mode.type === "edit" && sensor?.sensorTypeId ? "template" : "custom");
    const custom = settings === "custom";
    const [icon, setIcon] = useState<LibraryIcon>(sensor?.iconSvgString ? { name: "Its icon", svg: sensor.iconSvgString } : DEFAULT_ICON.sensor);
    const [iconChanged, setIconChanged] = useState(mode.type === "create");
    const orgIcons = useMemo(
        () => ownIcons([...templates.map((t) => ({ name: t.type, svg: t.iconSvgString })), ...sensors.filter((s) => s.orgId === orgId).map((s) => ({ name: s.description, svg: s.iconSvgString }))]),
        [templates, sensors, orgId],
    );
    const [description, setDescription] = useState(sensor?.description ?? "");
    const proposedRef = useMemo(
        () => nextSensorRef(sensors.filter((s) => s.assetId === Number(asset?.assetId)).map((s) => s.sensorRef)),
        [sensors, asset],
    );
    const [sensorRef, setSensorRef] = useState(proposedRef);
    const [measurements, setMeasurements] = useState(
        sensor ? measurementsText(sensor.measurements) : MEASUREMENTS_EXAMPLE,
    );
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const chooseTemplate = (id: number) => {
        const t = templates.find((x) => x.id === id);
        setTemplateId(t?.id ?? null);
        // a new sensor takes the measurements of its template; an existing one keeps its own
        if (t && mode.type === "create") setMeasurements(measurementsText(t.defaultMeasurements));
    };

    const file = useRef<HTMLInputElement>(null);
    const readMeasurements = async (e: ChangeEvent<HTMLInputElement>) => {
        const chosen = e.target.files?.[0];
        e.target.value = "";
        if (!chosen) return;
        const text = await chosen.text();
        const wrong = measurementsTextError(text);
        setError(wrong ? `${chosen.name}: ${wrong}` : null);
        if (!wrong) setMeasurements(measurementsText(toMeasurements(text)));
    };

    const send = async (e: FormEvent) => {
        e.preventDefault();
        if (!description.trim()) return setError("Write its name");
        if (description.trim().length > 190) return setError("At most 190 characters in its name");
        if (!custom && !templateId && mode.type === "create") return setError("Choose its template");
        if (mode.type === "create" && !/^[A-Za-z0-9_-]{1,100}$/.test(sensorRef)) return setError("Its reference has letters, digits, _ and -");
        const wrong = measurementsTextError(measurements);
        if (wrong) return setError(wrong);
        setError(null);
        setBusy(true);
        const http = getAxiosInstance(refreshToken, authDispatch);
        const config = axiosAuth(accessToken) as any;
        const look = custom
            ? { sensorTypeId: null, ...(iconChanged ? { iconSvgString: icon.svg, iconSvgFileName: icon.name.slice(0, 100) } : {}) }
            : null;
        try {
            if (mode.type === "create") {
                const topicId = topics.find((t) => t.topicUid === mode.topic.topicUid)?.id;
                if (!topicId || !asset?.assetId) throw new Error("The topic or its asset is not loaded yet");
                const { data } = await http.post(
                    `${protocol}://${domainName}/admin_api/sensor/${mode.groupId}/${asset.assetId}`,
                    {
                        topicId,
                        description: description.trim(),
                        ...(look ?? { sensorTypeId: templateId }),
                        sensorRef,
                        measurements: JSON.stringify(toMeasurements(measurements)),
                    },
                    config,
                );
                toast.success(data.message ?? "The sensor has been created");
                reloadTable("sensors");
                onDone(null);
            } else {
                if (!sensor) throw new Error("The sensor is not loaded yet");
                const { data } = await http.patch(
                    `${protocol}://${domainName}/admin_api/sensor/${mode.groupId}/id/${sensor.id}`,
                    {
                        topicId: sensor.topicId,
                        description: description.trim(),
                        ...(look ?? { sensorTypeId: templateId ?? sensor.sensorTypeId }),
                        measurements: JSON.stringify(toMeasurements(measurements)),
                    },
                    config,
                );
                toast.success(data.message ?? "Sensor updated");
                reloadTable("sensors");
                onDone(mode.node.nodeUid);
            }
        } catch (err) {
            setError(errorText(err, "The sensor could not be saved"));
        } finally {
            setBusy(false);
        }
    };

    const title = mode.type === "edit" ? `Edit ${mode.node.name}` : `New sensor in ${mode.topic.name}`;
    return (
        <Form onSubmit={(e) => void send(e)} aria-label={title} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
            <h2>{title}</h2>
            {mode.type === "create" && <p>It measures {asset?.name ?? "the asset of the topic"}; another asset of its tree is chosen in its details.</p>}
            <label>
                Sensor settings
                <select
                    value={settings}
                    onChange={(e) => {
                        const next = e.target.value === "template" ? "template" : "custom";
                        setSettings(next);
                        if (next === "template" && templateId) chooseTemplate(templateId);
                    }}
                >
                    <option value="custom">Custom sensor</option>
                    <option value="template" disabled={templates.length === 0}>
                        From template
                    </option>
                </select>
            </label>
            {custom ? (
                <IconField
                    use="sensor"
                    value={icon}
                    own={orgIcons}
                    onChange={(i) => {
                        setIcon(i);
                        setIconChanged(true);
                        setError(null);
                    }}
                    onProblem={setError}
                />
            ) : (
                <label>
                    Template
                    <select value={templateId ?? ""} onChange={(e) => chooseTemplate(Number(e.target.value))}>
                        {mode.type === "edit" && !first && <option value="">{sensor?.sensorType ?? "—"} (its own copy)</option>}
                        {templates.map((t) => (
                            <option key={t.id} value={t.id}>
                                {t.type}
                                {t.orgId === null || t.orgId === undefined ? " (platform)" : ""}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {mode.type === "create" && (
                <label>
                    Reference
                    <input value={sensorRef} maxLength={100} onChange={(e) => setSensorRef(e.target.value)} />
                </label>
            )}
            <label>
                Name
                <input value={description} maxLength={190} onChange={(e) => setDescription(e.target.value)} autoFocus />
            </label>
            <label>
                Measurements
                <textarea
                    value={measurements}
                    rows={10}
                    spellCheck={false}
                    onChange={(e) => setMeasurements(e.target.value)}
                    style={{ fontFamily: "monospace" }}
                />
            </label>
            <div>
                <button type="button" onClick={() => file.current?.click()}>
                    JSON file…
                </button>
                <input ref={file} type="file" accept=".json,application/json" aria-label="JSON file of the measurements" hidden onChange={(e) => void readMeasurements(e)} />
            </div>
            <span className="hint">The fields of the topic's messages it measures, with their label and units.</span>
            <Buttons busy={busy} label={mode.type === "create" ? "Create" : "Save"} onCancel={onCancel} error={error} />
        </Form>
    );
};

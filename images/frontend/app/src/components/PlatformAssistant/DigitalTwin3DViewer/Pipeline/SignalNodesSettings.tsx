// Settings editors of the signal nodes (Switch, Deadband, Window, Join), shown in the Settings tab of the node
// properties panel. Each gets the node's form data and a change handler (key, value).
import ActionSettingsEditor from "./ActionSettings";
import { FC, useEffect, useState } from "react";
import styled from "styled-components";
import { Trash2 } from "lucide-react";
import { Button, CheckboxInput, FormGroup, Input, Label, Select, TextArea } from "./types";
import { Hint, Note, Problems } from "./settingsParts";
import FemRunnerTwinModel from "./FemRunnerTwinModel";
import FemResultsSettingsEditor from "./FemResultsSettings";
import {
    ApprovalSettings,
    FemRunnerSettings,
    AEMET_AREAS,
    SensorFieldSettings,
    SensorFieldVariable,
    RASTER_SOURCES,
    RasterSettings,
    WEATHER_MODELS,
    WEATHER_SOURCES,
    WeatherSettings,
    weatherVariablesOf,
    DegradationSettings,
    OeeSettings,
    TotalizerItem,
    TotalizerSettings,
    ANOMALY_MAX_WINDOW,
    AnomalySettings,
    POSE_PARTS_EXAMPLE,
    PoseEstimationSettings,
    DNV_CATEGORIES,
    RainflowSettings,
    SNLineSetting,
    VibrationBand,
    VibrationSettings,
    anomalyNumOutputs,
    dnvCurve,
    AlarmSettings,
    MachineRule,
    MachineStateSettings,
    WatchdogSettings,
    alarmNumOutputs,
    watchdogNumOutputs,
    DeadbandSettings,
    JoinSettings,
    JoinSource,
    SWITCH_OPERATORS,
    SignalNodeType,
    SwitchRule,
    SwitchSettings,
    WINDOW_MAX_SAMPLES,
    WINDOW_STATS,
    WindowSettings,
    deadbandNumOutputs,
    parseList,
    signalProblems,
    switchNumOutputs,
    windowKeepsSamples,
} from "./signalNodes";

type OnChange = (key: string, value: unknown) => void;

const Card = styled.div`
    padding: 10px;
    margin-bottom: 10px;
    border-radius: 6px;
    background-color: #2f3743;
    border: 1px solid #4b5563;
`;

const Row = styled.div`
    display: flex;
    gap: 8px;
    align-items: center;
    margin-bottom: 8px;

    & > * {
        min-width: 0;
    }
`;

const Small = styled.span`
    flex: none;
    color: #9ca3af;
    font-size: 12px;
    white-space: nowrap;

    ${Row} > & {
        min-width: auto;
    }
`;

const RemoveButton = styled.button`
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border: 1px solid #4b5563;
    border-radius: 6px;
    background: transparent;
    color: #c9c9c9;
    cursor: pointer;

    &:hover {
        color: #ffffff;
        border-color: #f2495c;
    }
`;

const Checks = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
`;

const CheckLabel = styled.label`
    display: flex;
    align-items: center;
    gap: 6px;
    color: #d1d5db;
    font-size: 13px;
    cursor: pointer;
`;

const num = (text: string, fallback = 0) => {
    const n = parseFloat(text);
    return Number.isFinite(n) ? n : fallback;
};

// A list of paths edited as comma separated text (committed on blur, so that commas can be typed)
const ListInput: FC<{ value: string[] | undefined; onChange: (v: string[]) => void; placeholder?: string; label: string }> = ({
    value,
    onChange,
    placeholder,
    label,
}) => {
    const joined = (value ?? []).join(", ");
    const [text, setText] = useState(joined);
    useEffect(() => setText(joined), [joined]);
    return (
        <Input
            type="text"
            aria-label={label}
            value={text}
            placeholder={placeholder}
            onChange={(e: { target: { value: string } }) => setText(e.target.value)}
            onBlur={() => onChange(parseList(text))}
        />
    );
};

const PathField: FC<{ label: string; hint: string; value: string | undefined; onChange: (v: string) => void; placeholder?: string }> = ({
    label,
    hint,
    value,
    onChange,
    placeholder,
}) => (
    <FormGroup>
        <Label>
            {label} <Hint>({hint})</Hint>
        </Label>
        <Input
            type="text"
            aria-label={label}
            value={value ?? ""}
            placeholder={placeholder}
            onChange={(e: { target: { value: string } }) => onChange(e.target.value.trim())}
        />
    </FormGroup>
);

const KeyAndTime: FC<{ settings: { keyPath?: string; timePath?: string }; onChange: OnChange; keyHint: string }> = ({
    settings,
    onChange,
    keyHint,
}) => (
    <>
        <PathField
            label="Key"
            hint={keyHint}
            value={settings.keyPath}
            placeholder="topic"
            onChange={(v) => onChange("keyPath", v)}
        />
        <PathField
            label="Timestamp field"
            hint="ISO 8601 or epoch ms/s; empty: arrival time"
            value={settings.timePath}
            placeholder="payload.timestamp"
            onChange={(v) => onChange("timePath", v)}
        />
    </>
);

// ---- Switch ----

export const SwitchSettingsEditor: FC<{ settings: SwitchSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const rules = settings.rules ?? [];
    const setRules = (next: SwitchRule[]) => {
        onChange("rules", next);
        onChange("numOutputs", switchNumOutputs({ ...settings, rules: next }));
    };
    const update = (i: number, change: Partial<SwitchRule>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...change } : r)));
    return (
        <>
            <PathField
                label="Property"
                hint="the field the rules check"
                value={settings.property}
                placeholder="payload.value"
                onChange={(v) => onChange("property", v)}
            />
            <FormGroup>
                <Label>Rules</Label>
                {rules.map((rule, i) => {
                    const op = SWITCH_OPERATORS.find((o) => o.value === rule.operator);
                    return (
                        <Card key={i}>
                            <Row>
                                <Small>→ {i}</Small>
                                <Select
                                    aria-label={`Rule ${i + 1} operator`}
                                    value={rule.operator}
                                    onChange={(e: { target: { value: string } }) =>
                                        update(i, { operator: e.target.value as SwitchRule["operator"] })
                                    }
                                >
                                    {SWITCH_OPERATORS.map((o) => (
                                        <option key={o.value} value={o.value}>
                                            {o.label}
                                        </option>
                                    ))}
                                </Select>
                                {(op?.values ?? 0) >= 1 && (
                                    <Input
                                        type="text"
                                        aria-label={`Rule ${i + 1} value`}
                                        value={rule.value ?? ""}
                                        placeholder={op?.value === "regex" ? "^ALARM" : "value"}
                                        onChange={(e: { target: { value: string } }) => update(i, { value: e.target.value })}
                                    />
                                )}
                                {op?.values === 2 && (
                                    <>
                                        <Small>and</Small>
                                        <Input
                                            type="text"
                                            aria-label={`Rule ${i + 1} second value`}
                                            value={rule.value2 ?? ""}
                                            onChange={(e: { target: { value: string } }) => update(i, { value2: e.target.value })}
                                        />
                                    </>
                                )}
                                <RemoveButton
                                    type="button"
                                    aria-label={`Remove rule ${i + 1}`}
                                    onClick={() => setRules(rules.filter((_, j) => j !== i))}
                                >
                                    <Trash2 size={14} />
                                </RemoveButton>
                            </Row>
                        </Card>
                    );
                })}
                <Button variant="secondary" onClick={() => setRules([...rules, { operator: "eq", value: "", value2: "" }])}>
                    + Add rule
                </Button>
            </FormGroup>
            <FormGroup>
                <Label>When several rules match</Label>
                <Select
                    aria-label="Check mode"
                    value={settings.checkMode ?? "first"}
                    onChange={(e: { target: { value: string } }) => onChange("checkMode", e.target.value)}
                >
                    <option value="first">Stop at the first rule that matches</option>
                    <option value="all">Send to every rule that matches</option>
                </Select>
            </FormGroup>
            <CheckLabel>
                <CheckboxInput
                    type="checkbox"
                    checked={!!settings.otherwise}
                    onChange={(e: { target: { checked: boolean } }) => {
                        onChange("otherwise", e.target.checked);
                        onChange("numOutputs", switchNumOutputs({ ...settings, otherwise: e.target.checked }));
                    }}
                />
                Otherwise output (→ {rules.length}) for the messages no rule matches
            </CheckLabel>
        </>
    );
};

// ---- Deadband ----

export const DeadbandSettingsEditor: FC<{ settings: DeadbandSettings; onChange: OnChange }> = ({ settings, onChange }) => (
    <>
        <FormGroup>
            <Label>
                Fields <Hint>(comma separated; "payload": the whole payload)</Hint>
            </Label>
            <ListInput
                label="Fields"
                value={settings.fields}
                placeholder="payload.value, payload.status"
                onChange={(v) => onChange("fields", v)}
            />
        </FormGroup>
        <Note>A message passes when any of them changed by the band or more since the last message that passed.</Note>
        <FormGroup>
            <Label>Band</Label>
            <Row>
                <Input
                    type="number"
                    min="0"
                    step="any"
                    aria-label="Band"
                    value={settings.band ?? 0}
                    onChange={(e: { target: { value: string } }) => onChange("band", Math.max(0, num(e.target.value)))}
                />
                <Select
                    aria-label="Band type"
                    value={settings.bandType ?? "absolute"}
                    onChange={(e: { target: { value: string } }) => onChange("bandType", e.target.value)}
                >
                    <option value="absolute">absolute</option>
                    <option value="percent">% of the last value</option>
                </Select>
            </Row>
        </FormGroup>
        <Note>0: any change passes. Text fields pass whenever they change.</Note>
        <FormGroup>
            <Label>
                Maximum interval (s) <Hint>(let one through after this long even if unchanged; 0: never)</Hint>
            </Label>
            <Input
                type="number"
                min="0"
                step="1"
                aria-label="Maximum interval"
                value={settings.maxIntervalSeconds ?? 0}
                onChange={(e: { target: { value: string } }) => onChange("maxIntervalSeconds", Math.max(0, num(e.target.value)))}
            />
        </FormGroup>
        <KeyAndTime settings={settings} onChange={onChange} keyHint="one state per value, e.g. per sensor; empty: one for all" />
        <CheckLabel>
            <CheckboxInput
                type="checkbox"
                checked={!!settings.blockedOutput}
                onChange={(e: { target: { checked: boolean } }) => {
                    onChange("blockedOutput", e.target.checked);
                    onChange("numOutputs", deadbandNumOutputs({ blockedOutput: e.target.checked }));
                }}
            />
            Second output (→ 1) with the messages blocked
        </CheckLabel>
    </>
);

// ---- Window ----

export const WindowSettingsEditor: FC<{ settings: WindowSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const type = settings.windowType ?? "count";
    const stats = settings.stats ?? [];
    const toggleStat = (stat: string, on: boolean) =>
        onChange(
            "stats",
            WINDOW_STATS.map((w) => w.value).filter((v) => (v === stat ? on : stats.includes(v))),
        );
    return (
        <>
            <FormGroup>
                <Label>
                    Numeric fields <Hint>(comma separated)</Hint>
                </Label>
                <ListInput
                    label="Fields"
                    value={settings.fields}
                    placeholder="payload.Eps_1, payload.Eps_2"
                    onChange={(v) => onChange("fields", v)}
                />
            </FormGroup>
            <FormGroup>
                <Label>Window</Label>
                <Row>
                    <Select
                        aria-label="Window type"
                        value={type}
                        onChange={(e: { target: { value: string } }) => onChange("windowType", e.target.value)}
                    >
                        <option value="count">messages</option>
                        <option value="time">time</option>
                    </Select>
                    {type === "count" ? (
                        <Input
                            type="number"
                            min="1"
                            step="1"
                            aria-label="Window size"
                            value={settings.size ?? 10}
                            onChange={(e: { target: { value: string } }) => onChange("size", Math.max(1, Math.round(num(e.target.value, 1))))}
                        />
                    ) : (
                        <>
                            <Input
                                type="number"
                                min="1"
                                step="1"
                                aria-label="Window duration"
                                value={settings.durationSeconds ?? 60}
                                onChange={(e: { target: { value: string } }) =>
                                    onChange("durationSeconds", Math.max(1, num(e.target.value, 1)))
                                }
                            />
                            <Small>s</Small>
                        </>
                    )}
                    <Select
                        aria-label="Window mode"
                        value={settings.mode ?? "tumbling"}
                        onChange={(e: { target: { value: string } }) => onChange("mode", e.target.value)}
                    >
                        <option value="tumbling">fixed</option>
                        <option value="sliding">sliding</option>
                    </Select>
                </Row>
            </FormGroup>
            <Note>
                {settings.mode === "sliding"
                    ? "Sliding: every message sends the statistics of the last messages or seconds."
                    : type === "time"
                      ? "Fixed time windows start on multiples of the duration (e.g. every minute) and are sent when they end, even if no more messages arrive."
                      : "Fixed: the statistics are sent every N messages, then the window starts again."}
            </Note>
            <FormGroup>
                <Label>Statistics</Label>
                <Checks>
                    {WINDOW_STATS.map((w) => (
                        <CheckLabel key={w.value}>
                            <CheckboxInput
                                type="checkbox"
                                aria-label={`Statistic ${w.value}`}
                                checked={stats.includes(w.value)}
                                onChange={(e: { target: { checked: boolean } }) => toggleStat(w.value, e.target.checked)}
                            />
                            {w.label}
                        </CheckLabel>
                    ))}
                </Checks>
            </FormGroup>
            {windowKeepsSamples(settings) && (
                <Note>
                    Sliding windows and percentiles keep the samples: at most {WINDOW_MAX_SAMPLES} per key (the
                    oldest are dropped, and the output says "truncated").
                </Note>
            )}
            <KeyAndTime settings={settings} onChange={onChange} keyHint="one window per value, e.g. per sensor; empty: one for all" />
        </>
    );
};

// A list of sources: topics of the digital twin or other source ids, each with a name (Join, Watchdog).
// A topic source matches the messages that arrive on that topic; a source id matches the messages whose
// key path (a field such as payload.sensorId) holds that value.
const SourcesEditor: FC<{
    sources: JoinSource[];
    onChange: (s: JoinSource[]) => void;
    topicRefs: string[];
    label: string;
    hint: string;
    nameHint: string;
}> = ({ sources, onChange, topicRefs, label, hint, nameHint }) => {
    const setSources = onChange;
    const update = (i: number, change: Partial<JoinSource>) => setSources(sources.map((s, j) => (j === i ? { ...s, ...change } : s)));
    return (
        <>
            <FormGroup>
                <Label>
                    {label} <Hint>({hint})</Hint>
                </Label>
                {sources.map((src, i) => {
                    const custom = !src.topicRef;
                    return (
                        <Card key={i}>
                            <Row>
                                <Select
                                    aria-label={`Source ${i + 1}`}
                                    value={custom ? "__custom" : src.topicRef}
                                    onChange={(e: { target: { value: string } }) =>
                                        e.target.value === "__custom"
                                            ? update(i, { topicRef: undefined, key: src.key ?? "" })
                                            : update(i, { topicRef: e.target.value, key: undefined })
                                    }
                                >
                                    {topicRefs.map((ref) => (
                                        <option key={ref} value={ref}>
                                            topic {ref}
                                        </option>
                                    ))}
                                    <option value="__custom">other source id…</option>
                                </Select>
                                {custom && (
                                    <Input
                                        type="text"
                                        aria-label={`Source ${i + 1} id`}
                                        title="The value the key path holds in this source's messages"
                                        value={src.key ?? ""}
                                        placeholder="source id, e.g. S1"
                                        onChange={(e: { target: { value: string } }) => update(i, { key: e.target.value })}
                                    />
                                )}
                                <Small title={nameHint}>named</Small>
                                <Input
                                    type="text"
                                    aria-label={`Source ${i + 1} name`}
                                    title={nameHint}
                                    value={src.alias ?? ""}
                                    placeholder={src.topicRef || src.key || "name"}
                                    onChange={(e: { target: { value: string } }) => update(i, { alias: e.target.value.trim() })}
                                />
                                <RemoveButton
                                    type="button"
                                    aria-label={`Remove source ${i + 1}`}
                                    onClick={() => setSources(sources.filter((_, j) => j !== i))}
                                >
                                    <Trash2 size={14} />
                                </RemoveButton>
                            </Row>
                        </Card>
                    );
                })}
                <Button
                    variant="secondary"
                    onClick={() =>
                        setSources([...sources, topicRefs.length > 0 ? { topicRef: topicRefs[0], alias: "" } : { key: "", alias: "" }])
                    }
                >
                    + Add source
                </Button>
            </FormGroup>
        </>
    );
};

// Sources given by topic are matched against the topic of the messages, so when all the sources are
// topics the key path is set to "topic" (pipelines rejects topic sources with another key path).
const changeSources = (sources: JoinSource[], keyPath: string | undefined, onChange: OnChange) => {
    onChange("sources", sources);
    if (sources.length > 0 && sources.every((s) => s.topicRef) && (keyPath ?? "") !== "topic") onChange("keyPath", "topic");
};

// The key path of Join and Watchdog: where each message carries the id of its source.
const SourceKeyPath: FC<{ settings: { keyPath?: string; sources?: JoinSource[] }; onChange: OnChange; emptyMeans: string }> = ({
    settings,
    onChange,
    emptyMeans,
}) => {
    const sources = settings.sources ?? [];
    const keyPath = (settings.keyPath ?? "").trim();
    const ids = sources.filter((s) => !s.topicRef && (s.key ?? "").trim());
    return (
        <>
            <PathField
                label="Key path"
                hint={`where each message carries its source id: topic, or a field such as payload.sensorId; empty: ${emptyMeans}`}
                value={settings.keyPath}
                placeholder="topic"
                onChange={(v) => onChange("keyPath", v)}
            />
            {ids.length > 0 && (keyPath === "topic" || (keyPath === "" && emptyMeans === "topic")) && (
                <Note>
                    The source ids ({ids.map((s) => `"${s.key}"`).join(", ")}) are compared with the topic of each message, its
                    full NATS subject. If they are values of a field, write that field here (e.g. payload.sensorId).
                </Note>
            )}
        </>
    );
};

const JOIN_MODE_NOTES: Record<string, string> = {
    latest: "Sends on every message, with the latest value of each source; at first, with the sources that have arrived.",
    all: "Silent until every source has a value; then sends on every message, reusing the latest value of the slower sources.",
    set:
        "Sends once every source has a value, then empties: each combination is sent once. A source that arrives again " +
        "before the others keeps only its latest value.",
};

// ---- Join ----

export const JoinSettingsEditor: FC<{ settings: JoinSettings; onChange: OnChange; topicRefs: string[] }> = ({
    settings,
    onChange,
    topicRefs,
}) => {
    const sources = settings.sources ?? [];
    const mode = settings.mode ?? "latest";
    return (
        <>
            <SourcesEditor
                sources={sources}
                onChange={(next) => changeSources(next, settings.keyPath, onChange)}
                topicRefs={topicRefs}
                label="Sources"
                hint="a topic, or a source id read at the key path; each named as it appears in the output"
                nameHint="Its name in the output: { name: value, ... }. Empty: the topic reference or the source id."
            />
            {sources.length === 0 && <Note>Without sources, every value of the key path is a source (by its own name).</Note>}
            <SourceKeyPath settings={settings} onChange={onChange} emptyMeans="topic" />
            <FormGroup>
                <Label>Send</Label>
                <Select aria-label="Join mode" value={mode} onChange={(e: { target: { value: string } }) => onChange("mode", e.target.value)}>
                    <option value="latest">on every message, with the latest value of each source</option>
                    <option value="all">on every message, once all sources have a value</option>
                    <option value="set">once per complete set, then start again</option>
                </Select>
            </FormGroup>
            <Note>{JOIN_MODE_NOTES[mode]}</Note>
            {mode === "set" && (
                <FormGroup>
                    <Label>
                        Timeout (s) <Hint>(from the first message of a set: send it incomplete, with "_missing"; 0: wait)</Hint>
                    </Label>
                    <Input
                        type="number"
                        min="0"
                        step="1"
                        aria-label="Timeout"
                        value={settings.timeoutSeconds ?? 0}
                        onChange={(e: { target: { value: string } }) => onChange("timeoutSeconds", Math.max(0, num(e.target.value)))}
                    />
                </FormGroup>
            )}
            <FormGroup>
                <Label>
                    Maximum age (s) <Hint>(older values are dropped, so they are not combined with new ones; 0: kept)</Hint>
                </Label>
                <Input
                    type="number"
                    min="0"
                    step="1"
                    aria-label="Maximum age"
                    value={settings.maxAgeSeconds ?? 0}
                    onChange={(e: { target: { value: string } }) => onChange("maxAgeSeconds", Math.max(0, num(e.target.value)))}
                />
            </FormGroup>
            <FormGroup>
                <Label>Output</Label>
                <Select
                    aria-label="Join output"
                    value={settings.output ?? "nested"}
                    onChange={(e: { target: { value: string } }) => onChange("output", e.target.value)}
                >
                    <option value="nested">nested by name: {"{ strain: {…}, wind: {…} }"}</option>
                    <option value="flat">flat: the payloads merged (the newest wins)</option>
                </Select>
            </FormGroup>
            <PathField
                label="Value"
                hint="what is kept of each message"
                value={settings.valuePath}
                placeholder="payload"
                onChange={(v) => onChange("valuePath", v)}
            />
            <PathField
                label="Timestamp field"
                hint="ISO 8601 or epoch ms/s; empty: arrival time"
                value={settings.timePath}
                placeholder="payload.timestamp"
                onChange={(v) => onChange("timePath", v)}
            />
        </>
    );
};


// ---- Watchdog ----

export const WatchdogSettingsEditor: FC<{ settings: WatchdogSettings; onChange: OnChange; topicRefs: string[] }> = ({
    settings,
    onChange,
    topicRefs,
}) => (
    <>
        <FormGroup>
            <Label>
                Timeout (s) <Hint>(silence that counts as lost)</Hint>
            </Label>
            <Input
                type="number"
                min="1"
                step="1"
                aria-label="Timeout"
                value={settings.timeoutSeconds ?? 60}
                onChange={(e: { target: { value: string } }) => onChange("timeoutSeconds", Math.max(1, num(e.target.value, 1)))}
            />
        </FormGroup>
        <Note>A few times the source's usual interval: e.g. 10 s for data every second, 180 s for data every minute.</Note>
        <FormGroup>
            <Label>
                Repeat (s) <Hint>(warn again while still silent; 0: once)</Hint>
            </Label>
            <Input
                type="number"
                min="0"
                step="1"
                aria-label="Repeat"
                value={settings.repeatSeconds ?? 0}
                onChange={(e: { target: { value: string } }) => onChange("repeatSeconds", Math.max(0, num(e.target.value)))}
            />
        </FormGroup>
        <SourcesEditor
            sources={settings.sources ?? []}
            onChange={(next) => changeSources(next, settings.keyPath, onChange)}
            topicRefs={topicRefs}
            label="Expected sources"
            hint="optional: also watched before their first message"
            nameHint="Its name in the lost and restored events. Empty: the topic reference or the source id."
        />
        <SourceKeyPath settings={settings} onChange={onChange} emptyMeans="the input as a whole (one watch)" />
        <CheckLabel>
            <CheckboxInput
                type="checkbox"
                checked={!!settings.passThrough}
                onChange={(e: { target: { checked: boolean } }) => {
                    onChange("passThrough", e.target.checked);
                    onChange("numOutputs", watchdogNumOutputs({ passThrough: e.target.checked }));
                }}
            />
            Third output (→ 2) with the messages, unchanged
        </CheckLabel>
        <Note style={{ marginTop: 10 }}>Output 0: a source lost. Output 1: a source back, with its downtime.</Note>
    </>
);

// ---- Alarm ----

export const AlarmSettingsEditor: FC<{ settings: AlarmSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const condition = settings.condition ?? "high";
    const levelInput = (key: "warning" | "alarm", label: string) => (
        <Input
            type="text"
            aria-label={label}
            value={settings[key] ?? ""}
            placeholder={condition === "equals" ? "value" : "none"}
            onChange={(e: { target: { value: string } }) => onChange(key, e.target.value)}
        />
    );
    return (
        <>
            <PathField
                label="Property"
                hint="the field the alarm watches"
                value={settings.property}
                placeholder="payload.value"
                onChange={(v) => onChange("property", v)}
            />
            <FormGroup>
                <Label>Condition</Label>
                <Select
                    aria-label="Condition"
                    value={condition}
                    onChange={(e: { target: { value: string } }) => onChange("condition", e.target.value)}
                >
                    <option value="high">high: the value reaches or exceeds the level</option>
                    <option value="low">low: the value reaches or falls below the level</option>
                    <option value="equals">equals: the value is the given one (code, true...)</option>
                </Select>
            </FormGroup>
            <FormGroup>
                <Label>
                    Levels <Hint>(either or both)</Hint>
                </Label>
                <Row>
                    <Small>Warning</Small>
                    {levelInput("warning", "Warning level")}
                    <Small>Alarm</Small>
                    {levelInput("alarm", "Alarm level")}
                    <Input
                        type="text"
                        aria-label="Units"
                        value={settings.units ?? ""}
                        placeholder="units"
                        style={{ maxWidth: 80 }}
                        onChange={(e: { target: { value: string } }) => onChange("units", e.target.value.trim())}
                    />
                </Row>
            </FormGroup>
            {condition !== "equals" && (
                <FormGroup>
                    <Label>
                        Hysteresis <Hint>(how far back the value must go to leave a level)</Hint>
                    </Label>
                    <Input
                        type="number"
                        min="0"
                        step="any"
                        aria-label="Hysteresis"
                        value={settings.hysteresis ?? 0}
                        onChange={(e: { target: { value: string } }) => onChange("hysteresis", Math.max(0, num(e.target.value)))}
                    />
                </FormGroup>
            )}
            <FormGroup>
                <Label>
                    Delays (s) <Hint>(the condition must hold this long to activate / to clear)</Hint>
                </Label>
                <Row>
                    <Small>on</Small>
                    <Input
                        type="number"
                        min="0"
                        step="1"
                        aria-label="On delay"
                        value={settings.onDelaySeconds ?? 0}
                        onChange={(e: { target: { value: string } }) => onChange("onDelaySeconds", Math.max(0, num(e.target.value)))}
                    />
                    <Small>off</Small>
                    <Input
                        type="number"
                        min="0"
                        step="1"
                        aria-label="Off delay"
                        value={settings.offDelaySeconds ?? 0}
                        onChange={(e: { target: { value: string } }) => onChange("offDelaySeconds", Math.max(0, num(e.target.value)))}
                    />
                </Row>
            </FormGroup>
            <PathField
                label="Description"
                hint="optional, added to the events"
                value={settings.description}
                placeholder="Wind above the cut-out speed of the turbine"
                onChange={(v) => onChange("description", v)}
            />
            <PathField
                label="Key"
                hint="one alarm per value, e.g. per sensor; empty: one alarm"
                value={settings.keyPath}
                placeholder=""
                onChange={(v) => onChange("keyPath", v)}
            />
            <CheckLabel>
                <CheckboxInput
                    type="checkbox"
                    checked={!!settings.latched}
                    onChange={(e: { target: { checked: boolean } }) => onChange("latched", e.target.checked)}
                />
                Latched: back to normal only with a reset
            </CheckLabel>
            {settings.latched && (
                <Note style={{ marginTop: 6, marginBottom: 8 }}>
                    When the value is back to normal the alarm stays ("waiting for a reset") and keeps the asset status, until an
                    administrator of the group resets it on the Alarms page or with the node's button. If the value goes beyond the
                    level again before the reset, it is the same alarm (event reactivated).
                </Note>
            )}
            <CheckLabel>
                <CheckboxInput
                    type="checkbox"
                    checked={!!settings.statusOutput}
                    onChange={(e: { target: { checked: boolean } }) => {
                        onChange("statusOutput", e.target.checked);
                        onChange("numOutputs", alarmNumOutputs({ statusOutput: e.target.checked }));
                    }}
                />
                Status output (→ 1): payload.state when the status changes, for an Asset state node
            </CheckLabel>
            <CheckLabel style={{ marginTop: 8 }}>
                <CheckboxInput
                    type="checkbox"
                    checked={!!settings.updateAssetStatus}
                    onChange={(e: { target: { checked: boolean } }) => onChange("updateAssetStatus", e.target.checked)}
                />
                Update the asset status directly
            </CheckLabel>
            {settings.updateAssetStatus && (
                <Note style={{ marginTop: 6 }}>
                    The asset's status becomes the worst of the active alarms of all the Alarm nodes that do this (other
                    fields of its state are kept). Nothing else should write the status, or they will overwrite each other.
                    Each alarm that is not normal is also listed in the state's alarms (level, state, acknowledgement),
                    written when it changes, not with each value.
                </Note>
            )}
            <Note style={{ marginTop: 10 }}>
                Output 0: the events (raised, escalated, deescalated, cleared, acknowledged, shelved), each with a text in
                message. To acknowledge and shelve: the bell button of the node in the editor (group administrators, with
                the pipeline running), or commands on the input: payload.ack = true (or a key), payload.shelveMinutes = N
                (0: unshelve).
            </Note>
        </>
    );
};

// ---- Machine state ----

export const MachineStateSettingsEditor: FC<{ settings: MachineStateSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const rules = settings.rules ?? [];
    const setRules = (next: MachineRule[]) => onChange("rules", next);
    const update = (i: number, change: Partial<MachineRule>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...change } : r)));
    return (
        <>
            <FormGroup>
                <Label>
                    States <Hint>(in order: the first rule that holds sets the state)</Hint>
                </Label>
                {rules.map((rule, i) => {
                    const op = SWITCH_OPERATORS.find((o) => o.value === rule.operator);
                    return (
                        <Card key={i}>
                            <Row>
                                <Input
                                    type="text"
                                    aria-label={`State ${i + 1} name`}
                                    value={rule.state ?? ""}
                                    placeholder="state, e.g. Running"
                                    onChange={(e: { target: { value: string } }) => update(i, { state: e.target.value })}
                                />
                                <Small>if</Small>
                                <Input
                                    type="text"
                                    aria-label={`State ${i + 1} property`}
                                    value={rule.property ?? ""}
                                    placeholder="payload.value"
                                    onChange={(e: { target: { value: string } }) => update(i, { property: e.target.value.trim() })}
                                />
                                <RemoveButton type="button" aria-label={`Remove state ${i + 1}`} onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                                    <Trash2 size={14} />
                                </RemoveButton>
                            </Row>
                            <Row style={{ marginBottom: 0 }}>
                                <Select
                                    aria-label={`State ${i + 1} operator`}
                                    value={rule.operator}
                                    onChange={(e: { target: { value: string } }) => update(i, { operator: e.target.value as MachineRule["operator"] })}
                                >
                                    {SWITCH_OPERATORS.map((o) => (
                                        <option key={o.value} value={o.value}>
                                            {o.label}
                                        </option>
                                    ))}
                                </Select>
                                {(op?.values ?? 0) >= 1 && (
                                    <Input
                                        type="text"
                                        aria-label={`State ${i + 1} value`}
                                        value={rule.value ?? ""}
                                        onChange={(e: { target: { value: string } }) => update(i, { value: e.target.value })}
                                    />
                                )}
                                {op?.values === 2 && (
                                    <>
                                        <Small>and</Small>
                                        <Input
                                            type="text"
                                            aria-label={`State ${i + 1} second value`}
                                            value={rule.value2 ?? ""}
                                            onChange={(e: { target: { value: string } }) => update(i, { value2: e.target.value })}
                                        />
                                    </>
                                )}
                            </Row>
                        </Card>
                    );
                })}
                <Button
                    variant="secondary"
                    onClick={() => setRules([...rules, { state: "", property: "payload.value", operator: "gt", value: "0" }])}
                >
                    + Add state
                </Button>
            </FormGroup>
            <PathField
                label="Otherwise"
                hint="the state when no rule holds"
                value={settings.defaultState}
                placeholder="Stopped"
                onChange={(v) => onChange("defaultState", v)}
            />
            <FormGroup>
                <Label>
                    Minimum duration (s) <Hint>(a new state must hold this long, against flicker)</Hint>
                </Label>
                <Input
                    type="number"
                    min="0"
                    step="1"
                    aria-label="Minimum duration"
                    value={settings.minDurationSeconds ?? 0}
                    onChange={(e: { target: { value: string } }) => onChange("minDurationSeconds", Math.max(0, num(e.target.value)))}
                />
            </FormGroup>
            <FormGroup>
                <Label>
                    Unknown after (s) <Hint>(no data this long: state Unknown; 0: never)</Hint>
                </Label>
                <Input
                    type="number"
                    min="0"
                    step="1"
                    aria-label="Unknown after"
                    value={settings.unknownAfterSeconds ?? 0}
                    onChange={(e: { target: { value: string } }) => onChange("unknownAfterSeconds", Math.max(0, num(e.target.value)))}
                />
            </FormGroup>
            <FormGroup>
                <Label>
                    Shifts <Hint>(start times HH:MM, comma separated; empty: the calendar day)</Hint>
                </Label>
                <ListInput label="Shifts" value={settings.shifts} placeholder="06:00, 14:00, 22:00" onChange={(v) => onChange("shifts", v)} />
            </FormGroup>
            <FormGroup>
                <Label>
                    Summary every (min) <Hint>(besides the one at the end of each period; 0: only then)</Hint>
                </Label>
                <Input
                    type="number"
                    min="0"
                    step="1"
                    aria-label="Summary every"
                    value={settings.summaryEveryMinutes ?? 0}
                    onChange={(e: { target: { value: string } }) => onChange("summaryEveryMinutes", Math.max(0, num(e.target.value)))}
                />
            </FormGroup>
            <PathField
                label="Time zone"
                hint="of the days and shifts; empty: the group's"
                value={settings.timezone}
                placeholder="Atlantic/Canary"
                onChange={(v) => onChange("timezone", v)}
            />
            <PathField
                label="Key"
                hint="one machine per value; empty: a single machine"
                value={settings.keyPath}
                placeholder=""
                onChange={(v) => onChange("keyPath", v)}
            />
            <CheckLabel style={{ marginTop: 8 }}>
                <CheckboxInput
                    type="checkbox"
                    checked={!!settings.updateAssetState}
                    onChange={(e: { target: { checked: boolean } }) => onChange("updateAssetState", e.target.checked)}
                />
                Show the state in the asset state
            </CheckLabel>
            {settings.updateAssetState && (
                <Note style={{ marginTop: 6 }}>
                    Each change of state is written in the asset state's machines (state, since, previous state), where the
                    Asset state node, Telegram and the AI agents read it. The status of the asset is not changed.
                </Note>
            )}
            <Note style={{ marginTop: 10 }}>
                Output 0: each change of state. Output 1: the time in each state and the number of changes, per period.
            </Note>
        </>
    );
};

// ---- numbers ----

const NumberField: FC<{ label: string; hint?: string; value: number | undefined; fallback: number; min?: number; onChange: (v: number) => void }> = ({
    label,
    hint,
    value,
    fallback,
    min = 0,
    onChange,
}) => (
    <FormGroup>
        <Label>
            {label} {hint && <Hint>({hint})</Hint>}
        </Label>
        <Input
            type="number"
            min={min}
            step="any"
            aria-label={label}
            value={value ?? fallback}
            onChange={(e: { target: { value: string } }) => onChange(Math.max(min, num(e.target.value, fallback)))}
        />
    </FormGroup>
);

// ---- Rainflow ----

export const RainflowSettingsEditor: FC<{ settings: RainflowSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const source = settings.curveSource ?? "dnv";
    const units = settings.units || "MPa";
    const preset = dnvCurve(settings.dnvCategory ?? "D", settings.dnvEnvironment ?? "air");
    const lines = settings.lines ?? [];
    const setLines = (next: SNLineSetting[]) => onChange("lines", next);
    return (
        <>
            <PathField
                label="Field"
                hint="a number, or an array of samples, per message"
                value={settings.field}
                placeholder="payload.Eps_1"
                onChange={(v) => onChange("field", v)}
            />
            <FormGroup>
                <Label>
                    Scale and units <Hint>(the field times the scale is the stress: e.g. 210000 for a strain → MPa)</Hint>
                </Label>
                <Row>
                    <Input
                        type="number"
                        step="any"
                        aria-label="Scale"
                        value={settings.scale ?? 1}
                        onChange={(e: { target: { value: string } }) => onChange("scale", num(e.target.value, 1))}
                    />
                    <Input
                        type="text"
                        aria-label="Units"
                        value={settings.units ?? "MPa"}
                        style={{ maxWidth: 90 }}
                        onChange={(e: { target: { value: string } }) => onChange("units", e.target.value.trim())}
                    />
                </Row>
            </FormGroup>
            <NumberField label={`Gate (${units})`} hint="reversals smaller than this are ignored as noise" value={settings.gate} fallback={0} onChange={(v) => onChange("gate", v)} />
            <FormGroup>
                <Label>S-N curve</Label>
                <Select
                    aria-label="Curve source"
                    value={source}
                    onChange={(e: { target: { value: string } }) => onChange("curveSource", e.target.value)}
                >
                    <option value="dnv">DNV-RP-C203 category</option>
                    <option value="custom">custom lines</option>
                </Select>
            </FormGroup>
            {source === "dnv" ? (
                <>
                    <Row>
                        <Select
                            aria-label="DNV category"
                            value={settings.dnvCategory ?? "D"}
                            onChange={(e: { target: { value: string } }) => onChange("dnvCategory", e.target.value)}
                        >
                            {DNV_CATEGORIES.map((c) => (
                                <option key={c} value={c}>
                                    {c}
                                </option>
                            ))}
                        </Select>
                        <Select
                            aria-label="DNV environment"
                            value={settings.dnvEnvironment ?? "air"}
                            onChange={(e: { target: { value: string } }) => onChange("dnvEnvironment", e.target.value)}
                        >
                            <option value="air">in air</option>
                            <option value="seawater_cp">seawater, cathodic protection</option>
                        </Select>
                    </Row>
                    {preset && (
                        <Note>
                            m₁ = {preset.lines[0].m}, log a₁ = {preset.lines[0].logA}; m₂ = 5, log a₂ = {preset.lines[1].logA}; knee
                            at {preset.kneeCycles.toExponential(0)} cycles ({preset.kneeRange.toFixed(2)} MPa); k = {preset.k}.{" "}
                            <a
                                href="#"
                                style={{ color: "#8ab4f8" }}
                                onClick={(e) => {
                                    e.preventDefault();
                                    onChange("lines", preset.lines);
                                    onChange("k", preset.k);
                                    onChange("curveSource", "custom");
                                }}
                            >
                                Copy to a custom curve
                            </a>
                        </Note>
                    )}
                </>
            ) : (
                <FormGroup>
                    {lines.map((line, i) => (
                        <Row key={i}>
                            <Small>log N =</Small>
                            <Input
                                type="number"
                                step="any"
                                aria-label={`Line ${i + 1} log a`}
                                value={line.logA ?? ""}
                                onChange={(e: { target: { value: string } }) =>
                                    setLines(lines.map((l, j) => (j === i ? { ...l, logA: e.target.value } : l)))
                                }
                            />
                            <Small>− m · log S, m =</Small>
                            <Input
                                type="number"
                                step="any"
                                aria-label={`Line ${i + 1} m`}
                                value={line.m ?? ""}
                                onChange={(e: { target: { value: string } }) =>
                                    setLines(lines.map((l, j) => (j === i ? { ...l, m: e.target.value } : l)))
                                }
                            />
                            <RemoveButton type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                                <Trash2 size={14} />
                            </RemoveButton>
                        </Row>
                    ))}
                    <Button variant="secondary" onClick={() => setLines([...lines, { m: 3, logA: 12 }])}>
                        + Add line
                    </Button>
                    <Note style={{ marginTop: 8 }}>
                        With several lines, each range takes the one that gives most cycles (a two-slope curve: the steep line
                        above the knee, the flat one below it).
                    </Note>
                </FormGroup>
            )}
            <FormGroup>
                <Label>
                    Corrections <Hint>(SCF, thickness t and t_ref in mm with exponent k, cutoff, DFF)</Hint>
                </Label>
                <Row>
                    <Small>SCF</Small>
                    <Input type="number" step="any" min="0" aria-label="SCF" value={settings.scf ?? 1} onChange={(e: { target: { value: string } }) => onChange("scf", Math.max(0, num(e.target.value, 1)))} />
                    <Small>t</Small>
                    <Input type="number" step="any" min="0" aria-label="Thickness" value={settings.thickness ?? 0} onChange={(e: { target: { value: string } }) => onChange("thickness", Math.max(0, num(e.target.value)))} />
                    <Small>t_ref</Small>
                    <Input type="number" step="any" min="0" aria-label="Reference thickness" value={settings.tRef ?? 25} onChange={(e: { target: { value: string } }) => onChange("tRef", Math.max(0, num(e.target.value, 25)))} />
                </Row>
                <Row>
                    <Small>k</Small>
                    <Input
                        type="text"
                        aria-label="Thickness exponent"
                        value={settings.k ?? ""}
                        placeholder={source === "dnv" && preset ? `${preset.k} (preset)` : "0"}
                        onChange={(e: { target: { value: string } }) => onChange("k", e.target.value.trim())}
                    />
                    <Small>cutoff</Small>
                    <Input type="number" step="any" min="0" aria-label="Cutoff" value={settings.cutoff ?? 0} onChange={(e: { target: { value: string } }) => onChange("cutoff", Math.max(0, num(e.target.value)))} />
                    <Small>DFF</Small>
                    <Input type="number" step="any" min="0" aria-label="DFF" value={settings.dff ?? 1} onChange={(e: { target: { value: string } }) => onChange("dff", Math.max(0, num(e.target.value, 1)))} />
                </Row>
            </FormGroup>
            <NumberField label={`Histogram bin (${units})`} value={settings.binWidth} fallback={10} min={0.000001} onChange={(v) => onChange("binWidth", v)} />
            <NumberField label="Design life (years)" hint="to compare the damage rate with; 0: not set" value={settings.designLifeYears} fallback={0} onChange={(v) => onChange("designLifeYears", v)} />
            <NumberField label="Summary every (min)" hint="besides the one at the end of each day; 0: only then" value={settings.summaryEveryMinutes} fallback={0} onChange={(v) => onChange("summaryEveryMinutes", v)} />
            <PathField label="Time zone" hint="of the days; empty: the group's" value={settings.timezone} placeholder="Atlantic/Canary" onChange={(v) => onChange("timezone", v)} />
            <PathField label="Key" hint="one count per value, e.g. per gauge; empty: one" value={settings.keyPath} placeholder="" onChange={(v) => onChange("keyPath", v)} />
            <PathField
                label="Timestamp field"
                hint="places each message in its day (ISO 8601 or epoch ms/s); empty: arrival time"
                value={settings.timePath ?? "payload.timestamp"}
                placeholder="payload.timestamp"
                onChange={(v) => onChange("timePath", v)}
            />
            <Note style={{ marginTop: 10 }}>
                Output: per day, the cycles, histogram and damage, and the totals since the start (damage, life consumed,
                damage rate and remaining life). The total damage is kept until a reset.
            </Note>
        </>
    );
};

// ---- Vibration ----

export const VibrationSettingsEditor: FC<{ settings: VibrationSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const mode = settings.mode ?? "stream";
    const bands = settings.bands ?? [];
    const setBands = (next: VibrationBand[]) => onChange("bands", next);
    return (
        <>
            <FormGroup>
                <Label>Input</Label>
                <Select aria-label="Vibration mode" value={mode} onChange={(e: { target: { value: string } }) => onChange("mode", e.target.value)}>
                    <option value="stream">single values, gathered into windows</option>
                    <option value="block">a block (array of samples) per message</option>
                </Select>
            </FormGroup>
            <PathField
                label="Field"
                hint={mode === "block" ? "the array of samples" : "the value"}
                value={settings.field}
                placeholder={mode === "block" ? "payload.samples" : "payload.Ay"}
                onChange={(v) => onChange("field", v)}
            />
            <NumberField label="Sampling rate (Hz)" value={settings.fs} fallback={0} onChange={(v) => onChange("fs", v)} />
            {mode === "block" ? (
                <PathField label="Sampling rate field" hint="optional: when the message carries it" value={settings.fsPath} placeholder="payload.fs" onChange={(v) => onChange("fsPath", v)} />
            ) : (
                <Row>
                    <NumberField label="Window (samples)" value={settings.windowSamples} fallback={256} min={16} onChange={(v) => onChange("windowSamples", Math.round(v))} />
                    <NumberField label="Step (samples)" hint="0: the window" value={settings.hopSamples} fallback={0} onChange={(v) => onChange("hopSamples", Math.round(v))} />
                </Row>
            )}
            <FormGroup>
                <Label>
                    Bands <Hint>(RMS in each, from the spectrum)</Hint>
                </Label>
                {bands.map((b, i) => (
                    <Row key={i}>
                        <Input type="text" aria-label={`Band ${i + 1} name`} value={b.name ?? ""} placeholder="name" onChange={(e: { target: { value: string } }) => setBands(bands.map((x, j) => (j === i ? { ...x, name: e.target.value.trim() } : x)))} />
                        <Input type="number" step="any" aria-label={`Band ${i + 1} from`} value={b.from ?? 0} onChange={(e: { target: { value: string } }) => setBands(bands.map((x, j) => (j === i ? { ...x, from: num(e.target.value) } : x)))} />
                        <Small>to</Small>
                        <Input type="number" step="any" aria-label={`Band ${i + 1} to`} value={b.to ?? 0} onChange={(e: { target: { value: string } }) => setBands(bands.map((x, j) => (j === i ? { ...x, to: num(e.target.value) } : x)))} />
                        <Small>Hz</Small>
                        <RemoveButton type="button" aria-label={`Remove band ${i + 1}`} onClick={() => setBands(bands.filter((_, j) => j !== i))}>
                            <Trash2 size={14} />
                        </RemoveButton>
                    </Row>
                ))}
                <Button variant="secondary" onClick={() => setBands([...bands, { name: "", from: 0, to: 1 }])}>
                    + Add band
                </Button>
            </FormGroup>
            <FormGroup>
                <Label>
                    Dominant frequency search <Hint>(Hz; 0: the whole band)</Hint>
                </Label>
                <Row>
                    <Small>from</Small>
                    <Input type="number" step="any" min="0" aria-label="Search from" value={settings.minFreq ?? 0} onChange={(e: { target: { value: string } }) => onChange("minFreq", Math.max(0, num(e.target.value)))} />
                    <Small>to</Small>
                    <Input type="number" step="any" min="0" aria-label="Search to" value={settings.maxFreq ?? 0} onChange={(e: { target: { value: string } }) => onChange("maxFreq", Math.max(0, num(e.target.value)))} />
                </Row>
            </FormGroup>
            <CheckLabel>
                <CheckboxInput type="checkbox" checked={!!settings.velocity} onChange={(e: { target: { checked: boolean } }) => onChange("velocity", e.target.checked)} />
                Velocity RMS of an acceleration (mm/s, ISO 10816/20816)
            </CheckLabel>
            {settings.velocity && (
                <Row style={{ marginTop: 8 }}>
                    <Input type="number" step="any" aria-label="Velocity from" value={settings.velocityFrom ?? 10} onChange={(e: { target: { value: string } }) => onChange("velocityFrom", num(e.target.value, 10))} />
                    <Small>to</Small>
                    <Input type="number" step="any" aria-label="Velocity to" value={settings.velocityTo ?? 1000} onChange={(e: { target: { value: string } }) => onChange("velocityTo", num(e.target.value, 1000))} />
                    <Small>Hz, in</Small>
                    <Select aria-label="Acceleration unit" value={settings.accelUnit ?? "m/s2"} onChange={(e: { target: { value: string } }) => onChange("accelUnit", e.target.value)}>
                        <option value="m/s2">m/s²</option>
                        <option value="g">g</option>
                    </Select>
                </Row>
            )}
            <CheckLabel style={{ marginTop: 8 }}>
                <CheckboxInput type="checkbox" checked={!!settings.includePeaks} onChange={(e: { target: { checked: boolean } }) => onChange("includePeaks", e.target.checked)} />
                Include the five main peaks (frequency, level, damping)
            </CheckLabel>
            <PathField label="Key" hint="one buffer per value, e.g. per sensor; empty: one" value={settings.keyPath} placeholder="" onChange={(v) => onChange("keyPath", v)} />
            <Note style={{ marginTop: 10 }}>
                Output, per block or window: rms, peak, peak-to-peak, crest factor, kurtosis, skewness, shape and impulse
                factors, the dominant frequency with its damping, the bands and the velocity. Streams keep at most{" "}
                {32768} samples per key.
            </Note>
        </>
    );
};

// ---- Anomaly ----

export const AnomalySettingsEditor: FC<{ settings: AnomalySettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const method = settings.method ?? "zscore";
    return (
        <>
            <PathField label="Field" hint="the value judged" value={settings.field} placeholder="payload.Eps_1" onChange={(v) => onChange("field", v)} />
            <FormGroup>
                <Label>Method</Label>
                <Select aria-label="Anomaly method" value={method} onChange={(e: { target: { value: string } }) => onChange("method", e.target.value)}>
                    <option value="zscore">Z-score: distance to the window's mean (spikes)</option>
                    <option value="ewma">EWMA chart: small persistent shifts (drift)</option>
                    <option value="iqr">IQR: Tukey fences (skewed data, robust)</option>
                </Select>
            </FormGroup>
            {method !== "ewma" && (
                <NumberField label="Window (samples)" hint={`the baseline: the latest normal samples, up to ${ANOMALY_MAX_WINDOW}`} value={settings.window} fallback={100} min={4} onChange={(v) => onChange("window", Math.round(v))} />
            )}
            <NumberField
                label={method === "iqr" ? "k" : method === "ewma" ? "L (sigmas)" : "Threshold |z|"}
                hint={method === "iqr" ? "fences at Q1 − k·IQR and Q3 + k·IQR; 1.5 usual, 3 extreme" : "3 usual"}
                value={settings.threshold}
                fallback={method === "iqr" ? 1.5 : 3}
                onChange={(v) => onChange("threshold", v)}
            />
            {method === "ewma" && (
                <>
                    <NumberField label="Lambda" hint="weight of the newest sample: 0.05–0.25; smaller detects smaller shifts" value={settings.lambda} fallback={0.2} onChange={(v) => onChange("lambda", v)} />
                    <NumberField label="Baseline adaptation" hint="how fast the baseline follows normal samples; 0: frozen after the warm-up" value={settings.adapt} fallback={0} onChange={(v) => onChange("adapt", v)} />
                </>
            )}
            <NumberField label="Warm-up (samples)" hint="learnt before judging" value={settings.warmup} fallback={30} min={2} onChange={(v) => onChange("warmup", Math.round(v))} />
            <CheckLabel>
                <CheckboxInput type="checkbox" checked={!!settings.learnAnomalies} onChange={(e: { target: { checked: boolean } }) => onChange("learnAnomalies", e.target.checked)} />
                Let the anomalous samples into the baseline too
            </CheckLabel>
            <PathField label="Result field" hint="where the verdict goes in the payload" value={settings.resultField} placeholder="anomaly" onChange={(v) => onChange("resultField", v)} />
            <PathField label="Key" hint="one detector per value, e.g. per sensor; empty: one" value={settings.keyPath} placeholder="" onChange={(v) => onChange("keyPath", v)} />
            <CheckLabel>
                <CheckboxInput
                    type="checkbox"
                    checked={!!settings.anomaliesOutput}
                    onChange={(e: { target: { checked: boolean } }) => {
                        onChange("anomaliesOutput", e.target.checked);
                        onChange("numOutputs", anomalyNumOutputs({ anomaliesOutput: e.target.checked }));
                    }}
                />
                Second output (→ 1) with only the anomalies
            </CheckLabel>
            <Note style={{ marginTop: 10 }}>
                Output 0: every message, with payload.{settings.resultField || "anomaly"} = {"{ isAnomaly, score, lower, upper, baseline, message }"}.
                An Alarm node with "equals true" on its isAnomaly makes an alarm of it.
            </Note>
        </>
    );
};

// ---- Pose estimation ----

// A JSON setting edited as text: kept as typed (the node reads JSON text); a value imported as an object is shown formatted
const JsonField: FC<{ label: string; hint: string; value: unknown; placeholder: string; rows?: number; onChange: (v: string) => void }> = ({
    label,
    hint,
    value,
    placeholder,
    rows = 6,
    onChange,
}) => (
    <FormGroup>
        <Label>
            {label} <Hint>({hint})</Hint>
        </Label>
        <TextArea
            aria-label={label}
            rows={rows}
            spellCheck={false}
            value={typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value, null, 2)}
            placeholder={placeholder}
            onChange={(e: { target: { value: string } }) => onChange(e.target.value)}
        />
    </FormGroup>
);

export const PoseEstimationSettingsEditor: FC<{ settings: PoseEstimationSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const mode = settings.mode ?? "camera";
    const smoothing = settings.smoothing ?? true;
    const viewer = settings.viewerOutput ?? true;
    const calibrated = typeof settings.calibration === "string" ? settings.calibration.trim() !== "" : !!settings.calibration;
    return (
        <>
            <FormGroup>
                <Label>Mode</Label>
                <Select aria-label="Pose mode" value={mode} onChange={(e: { target: { value: string } }) => onChange("mode", e.target.value)}>
                    <option value="camera">Camera: the camera moves around a still object (a phone)</option>
                    <option value="object">Object: a still camera films a moving object</option>
                </Select>
            </FormGroup>

            <PathField label="Keypoints" hint="detections of YOLO-pose, or named keypoints" value={settings.inputPath} placeholder="payload.detections" onChange={(v) => onChange("inputPath", v)} />
            <FormGroup>
                <Label>
                    Keypoint names <Hint>(in the model's order, for detections without names)</Hint>
                </Label>
                <ListInput label="Keypoint names" value={settings.keypointNames} placeholder="Blade_1, Blade_2, Blade_3, Hub, ..." onChange={(v) => onChange("keypointNames", v)} />
            </FormGroup>
            <JsonField
                label="Keypoint names by class"
                hint="optional: an object detected as several classes"
                value={settings.keypointNamesByClass}
                placeholder={'{\n  "WindTurbine": ["pontoon_right_3", "pontoon_left_3", ...],\n  "Rotor": ["blade_red_1", "blade_red_2", ...]\n}'}
                rows={4}
                onChange={(v) => onChange("keypointNamesByClass", v)}
            />
            <Row>
                <PathField label="Class" hint="empty: any" value={settings.className} placeholder="" onChange={(v) => onChange("className", v)} />
                <NumberField label="Minimum confidence" value={settings.minConfidence} fallback={0.5} onChange={(v) => onChange("minConfidence", Math.min(1, v))} />
            </Row>

            <JsonField
                label="3D points"
                hint="{name: [x, y, z]} in metres"
                value={settings.points}
                placeholder={'{\n  "Hub": [0.001, 0.306, 1.145],\n  "pilar_center": [0.001, 0.194, 0.788],\n  ...\n}'}
                rows={8}
                onChange={(v) => onChange("points", v)}
            />
            <Row>
                <FormGroup style={{ flex: 1 }}>
                    <Label>Coordinates</Label>
                    <Select aria-label="Points frame" value={settings.pointsFrame ?? "gltf"} onChange={(e: { target: { value: string } }) => onChange("pointsFrame", e.target.value)}>
                        <option value="gltf">glb / viewer (Y up)</option>
                        <option value="blender">Blender (Z up)</option>
                    </Select>
                </FormGroup>
                <NumberField label="Scale" hint="to metres" value={settings.pointsScale} fallback={1} onChange={(v) => onChange("pointsScale", v)} />
            </Row>

            <JsonField
                label="Calibration"
                hint="OpenCV's calibration.json: camera_matrix, dist_coeffs, image size"
                value={settings.calibration}
                placeholder={'{\n  "camera_matrix": [[1000, 0, 640], [0, 1000, 360], [0, 0, 1]],\n  "dist_coeffs": [0.08, -0.15, 0, 0, 0.05],\n  "image_width": 1280,\n  "image_height": 720\n}'}
                onChange={(v) => onChange("calibration", v)}
            />
            {!calibrated && (
                <Row>
                    <NumberField label="Field of view (°)" hint="without calibration: rough" value={settings.fovDeg} fallback={60} onChange={(v) => onChange("fovDeg", v)} />
                    <FormGroup style={{ flex: 1 }}>
                        <Label>Measured on</Label>
                        <Select aria-label="Field of view side" value={settings.fovSide ?? "vertical"} onChange={(e: { target: { value: string } }) => onChange("fovSide", e.target.value)}>
                            <option value="vertical">the vertical side</option>
                            <option value="horizontal">the horizontal side</option>
                            <option value="long">the longer side (portrait or landscape)</option>
                        </Select>
                    </FormGroup>
                </Row>
            )}
            <Row>
                <PathField label="Image width" hint="path" value={settings.imageWidthPath} placeholder="payload.width" onChange={(v) => onChange("imageWidthPath", v)} />
                <PathField label="Image height" hint="path" value={settings.imageHeightPath} placeholder="payload.height" onChange={(v) => onChange("imageHeightPath", v)} />
            </Row>

            <JsonField
                label="Moving parts"
                hint="optional: rotors, sliding parts"
                value={settings.parts}
                placeholder={POSE_PARTS_EXAMPLE}
                rows={8}
                onChange={(v) => onChange("parts", v)}
            />
            <Note>
                A rotor of n alike blades must turn less than 180°/n between frames (60° for 3 blades); with its direction or expected speed (rad/s),
                less than 360°/n. At 2π rad/s and 3 blades: at least 6 frames per second, or 3 with the direction.
            </Note>

            <Row>
                <NumberField label="Inlier threshold (px)" value={settings.inlierThreshold} fallback={8} onChange={(v) => onChange("inlierThreshold", v)} />
                <NumberField label="Minimum points" value={settings.minPoints} fallback={6} min={4} onChange={(v) => onChange("minPoints", Math.round(v))} />
            </Row>

            <CheckLabel>
                <CheckboxInput type="checkbox" checked={smoothing} onChange={(e: { target: { checked: boolean } }) => onChange("smoothing", e.target.checked)} />
                Smooth the pose (Kalman filter)
            </CheckLabel>
            {smoothing && (
                <>
                    <Row>
                        <NumberField label="Position noise (m)" value={settings.positionNoise} fallback={0.01} onChange={(v) => onChange("positionNoise", v)} />
                        <NumberField label="+ × distance" hint="depth is less sure far away" value={settings.positionNoiseRelative} fallback={0.05} onChange={(v) => onChange("positionNoiseRelative", v)} />
                        <NumberField label="Angle noise (°)" value={settings.angleNoiseDeg} fallback={1} onChange={(v) => onChange("angleNoiseDeg", v)} />
                    </Row>
                    <Row>
                        <NumberField label="Max acceleration (m/s²)" value={settings.maxAcceleration} fallback={2} onChange={(v) => onChange("maxAcceleration", v)} />
                        <NumberField label="Max angular accel. (°/s²)" value={settings.maxAngularAccelerationDeg} fallback={180} onChange={(v) => onChange("maxAngularAccelerationDeg", v)} />
                    </Row>
                </>
            )}
            <NumberField label="Reset after (s)" hint="a longer gap without a pose starts the filters again" value={settings.resetAfter} fallback={2} onChange={(v) => onChange("resetAfter", v)} />
            <Row>
                <NumberField label="Max jump (°)" hint="0: no check" value={settings.maxJumpDeg} fallback={30} onChange={(v) => onChange("maxJumpDeg", v)} />
                <NumberField label="Max jump (× distance)" value={settings.maxJump} fallback={0.3} onChange={(v) => onChange("maxJump", v)} />
                <NumberField label="Frames to confirm" value={settings.confirmFrames} fallback={3} min={1} onChange={(v) => onChange("confirmFrames", Math.round(v))} />
            </Row>
            <Note>
                A pose further than that from the previous one is left out (output 1) until as many frames agree: a flipped pose (keypoints nearly on a
                plane have two) or a close-up where the detector bunches the keypoints up lasts a frame or a few. After a gap, the first pose waits for a
                second that agrees.
            </Note>

            <CheckLabel>
                <CheckboxInput type="checkbox" checked={viewer} onChange={(e: { target: { checked: boolean } }) => onChange("viewerOutput", e.target.checked)} />
                Outputs for the 3D viewer (payload.camera, payload.customAnimation)
            </CheckLabel>
            {viewer && mode === "camera" && (
                <CheckLabel>
                    <CheckboxInput type="checkbox" checked={settings.follow ?? true} onChange={(e: { target: { checked: boolean } }) => onChange("follow", e.target.checked)} />
                    The viewer's camera follows (the user's orbit controls are off meanwhile)
                </CheckLabel>
            )}
            {viewer && mode === "object" && (
                <PathField label="Object node" hint="name of the glb node moved like the object" value={settings.objectNodeName} placeholder="" onChange={(v) => onChange("objectNodeName", v)} />
            )}

            <PathField label="Result field" hint="where the pose goes in the payload" value={settings.resultField} placeholder="pose" onChange={(v) => onChange("resultField", v)} />
            <KeyAndTime settings={settings} onChange={onChange} keyHint="one pose per value, e.g. per camera; empty: one" />
            <Note style={{ marginTop: 10 }}>
                Output 0: the frames with a pose, payload.{settings.resultField || "pose"} = {"{ camera | object, parts, inliers, reprojectionError }"}; publish it to
                dtm2sim to move the viewer. Output 1: the frames without a pose, with the reason.
            </Note>
        </>
    );
};

// ---- message time (by default the timestamp that the Listen node adds) ----

const TimestampField: FC<{ value: string | undefined; onChange: OnChange; hint: string }> = ({ value, onChange, hint }) => (
    <PathField
        label="Timestamp field"
        hint={`${hint} (ISO 8601 or epoch ms/s); empty: arrival time`}
        value={value ?? "payload.timestamp"}
        placeholder="payload.timestamp"
        onChange={(v) => onChange("timePath", v)}
    />
);

const SummaryEveryField: FC<{ value: number | undefined; onChange: OnChange; period: string }> = ({ value, onChange, period }) => (
    <FormGroup>
        <Label>
            Summary every (min) <Hint>(besides the one at the end of each {period}; 0: only then)</Hint>
        </Label>
        <Input
            type="number"
            min="0"
            step="1"
            aria-label="Summary every"
            value={value ?? 0}
            onChange={(e: { target: { value: string } }) => onChange("summaryEveryMinutes", Math.max(0, num(e.target.value)))}
        />
    </FormGroup>
);

// ---- Totalizer ----

const TOTALIZER_MODES: { value: string; label: string }[] = [
    { value: "counter", label: "counter (cumulative reading)" },
    { value: "rate", label: "rate (integrated over time)" },
    { value: "events", label: "events (each message adds)" },
];

export const TotalizerSettingsEditor: FC<{ settings: TotalizerSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const items = settings.items ?? [];
    const setItems = (next: TotalizerItem[]) => onChange("items", next);
    const update = (i: number, change: Partial<TotalizerItem>) => setItems(items.map((it, j) => (j === i ? { ...it, ...change } : it)));
    return (
        <>
            <FormGroup>
                <Label>
                    Items <Hint>(each one adds up a field per day)</Hint>
                </Label>
                {items.map((it, i) => {
                    const mode = it.mode ?? "counter";
                    return (
                        <Card key={i}>
                            <Row>
                                <Input
                                    type="text"
                                    aria-label={`Item ${i + 1} name`}
                                    value={it.name ?? ""}
                                    placeholder="name, e.g. energy"
                                    onChange={(e: { target: { value: string } }) => update(i, { name: e.target.value })}
                                />
                                <Input
                                    type="text"
                                    aria-label={`Item ${i + 1} unit`}
                                    value={it.unit ?? ""}
                                    placeholder="unit"
                                    style={{ maxWidth: 80 }}
                                    onChange={(e: { target: { value: string } }) => update(i, { unit: e.target.value.trim() })}
                                />
                                <RemoveButton type="button" aria-label={`Remove item ${i + 1}`} onClick={() => setItems(items.filter((_, j) => j !== i))}>
                                    <Trash2 size={14} />
                                </RemoveButton>
                            </Row>
                            <Row>
                                <Select
                                    aria-label={`Item ${i + 1} mode`}
                                    value={mode}
                                    onChange={(e: { target: { value: string } }) => update(i, { mode: e.target.value as TotalizerItem["mode"] })}
                                >
                                    {TOTALIZER_MODES.map((m) => (
                                        <option key={m.value} value={m.value}>
                                            {m.label}
                                        </option>
                                    ))}
                                </Select>
                                <Input
                                    type="text"
                                    aria-label={`Item ${i + 1} field`}
                                    value={it.field ?? ""}
                                    placeholder={mode === "events" ? "empty: 1 per message" : "payload.value"}
                                    onChange={(e: { target: { value: string } }) => update(i, { field: e.target.value.trim() })}
                                />
                            </Row>
                            <Row style={{ marginBottom: 0 }}>
                                <Small>× factor</Small>
                                <Input
                                    type="number"
                                    step="any"
                                    aria-label={`Item ${i + 1} factor`}
                                    value={it.factor ?? 1}
                                    onChange={(e: { target: { value: string } }) => update(i, { factor: num(e.target.value, 1) })}
                                />
                                {mode === "counter" && (
                                    <>
                                        <Small>rollover at</Small>
                                        <Input
                                            type="number"
                                            min="0"
                                            step="any"
                                            aria-label={`Item ${i + 1} rollover`}
                                            title="the value after which the counter starts again from 0 (e.g. 4294967295); 0: none"
                                            value={it.rolloverAt ?? 0}
                                            onChange={(e: { target: { value: string } }) => update(i, { rolloverAt: Math.max(0, num(e.target.value)) })}
                                        />
                                        <Small>max step</Small>
                                        <Input
                                            type="number"
                                            min="0"
                                            step="any"
                                            aria-label={`Item ${i + 1} maximum step`}
                                            title="larger increases are a meter change or a spike and are not counted; 0: no limit"
                                            value={it.maxStep ?? 0}
                                            onChange={(e: { target: { value: string } }) => update(i, { maxStep: Math.max(0, num(e.target.value)) })}
                                        />
                                    </>
                                )}
                                {mode === "rate" && (
                                    <>
                                        <Small>per</Small>
                                        <Select
                                            aria-label={`Item ${i + 1} rate time unit`}
                                            value={it.rateTimeUnit ?? "h"}
                                            onChange={(e: { target: { value: string } }) => update(i, { rateTimeUnit: e.target.value as TotalizerItem["rateTimeUnit"] })}
                                        >
                                            <option value="s">second</option>
                                            <option value="min">minute</option>
                                            <option value="h">hour</option>
                                            <option value="d">day</option>
                                        </Select>
                                        <Small>max gap (s)</Small>
                                        <Input
                                            type="number"
                                            min="0"
                                            step="1"
                                            aria-label={`Item ${i + 1} maximum gap`}
                                            title="longer gaps between readings are not integrated; 0: no limit"
                                            value={it.maxGapSeconds ?? 0}
                                            onChange={(e: { target: { value: string } }) => update(i, { maxGapSeconds: Math.max(0, num(e.target.value)) })}
                                        />
                                    </>
                                )}
                            </Row>
                        </Card>
                    );
                })}
                <Button
                    variant="secondary"
                    onClick={() => setItems([...items, { name: "", field: "payload.value", mode: "counter", unit: "", factor: 1 }])}
                >
                    + Add item
                </Button>
            </FormGroup>
            <Note>
                Counter: the increase between readings (a decrease is a rollover or a counter that restarted). Rate: e.g. kW per
                hour gives kWh. Events: pieces, starts, cycles.
            </Note>
            <SummaryEveryField value={settings.summaryEveryMinutes} onChange={onChange} period="day" />
            <TimestampField value={settings.timePath} onChange={onChange} hint="places each message in its day" />
            <PathField label="Time zone" hint="of the days; empty: the group's" value={settings.timezone} placeholder="Atlantic/Canary" onChange={(v) => onChange("timezone", v)} />
            <PathField label="Key" hint="one total per value, e.g. per meter; empty: one" value={settings.keyPath} placeholder="" onChange={(v) => onChange("keyPath", v)} />
            <Note style={{ marginTop: 10 }}>
                Output 0: the amounts of each day and the totals since the start, per item (payload.values.&lt;name&gt;).
            </Note>
        </>
    );
};

// ---- OEE ----

const WEEK_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const OeeSettingsEditor: FC<{ settings: OeeSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const nonWorking = settings.nonWorkingDays ?? [];
    return (
        <>
            <FormGroup>
                <Label>
                    Machine state <Hint>(field and time of the state changes: those of a Machine state node by default)</Hint>
                </Label>
                <Row style={{ marginBottom: 0 }}>
                    <Input
                        type="text"
                        aria-label="State field"
                        value={settings.stateField ?? "payload.state"}
                        placeholder="payload.state"
                        onChange={(e: { target: { value: string } }) => onChange("stateField", e.target.value.trim())}
                    />
                    <Small>since</Small>
                    <Input
                        type="text"
                        aria-label="State time field"
                        value={settings.stateTimePath ?? "payload.since"}
                        placeholder="payload.since"
                        onChange={(e: { target: { value: string } }) => onChange("stateTimePath", e.target.value.trim())}
                    />
                </Row>
            </FormGroup>
            <FormGroup>
                <Label>
                    Production states <Hint>(run time; comma separated)</Hint>
                </Label>
                <ListInput label="Production states" value={settings.productionStates} placeholder="Running" onChange={(v) => onChange("productionStates", v)} />
            </FormGroup>
            <FormGroup>
                <Label>
                    Planned stop states <Hint>(left out of the planned time, e.g. Changeover, Cleaning)</Hint>
                </Label>
                <ListInput label="Planned stop states" value={settings.plannedStopStates} placeholder="Cleaning, Planned maintenance" onChange={(v) => onChange("plannedStopStates", v)} />
            </FormGroup>
            <CheckLabel style={{ marginBottom: 12 }}>
                <CheckboxInput type="checkbox" checked={!!settings.unknownExcluded} onChange={(e: { target: { checked: boolean } }) => onChange("unknownExcluded", e.target.checked)} />
                Leave the Unknown state out (instead of counting it as downtime)
            </CheckLabel>
            <FormGroup>
                <Label>
                    Pieces <Hint>(fields of the total, good and rejected pieces; the empty ones are derived)</Hint>
                </Label>
                <Row>
                    <Input type="text" aria-label="Total pieces field" value={settings.totalField ?? ""} placeholder="total: payload.pieces" onChange={(e: { target: { value: string } }) => onChange("totalField", e.target.value.trim())} />
                    <Input type="text" aria-label="Good pieces field" value={settings.goodField ?? ""} placeholder="good" onChange={(e: { target: { value: string } }) => onChange("goodField", e.target.value.trim())} />
                    <Input type="text" aria-label="Rejected pieces field" value={settings.rejectField ?? ""} placeholder="rejected" onChange={(e: { target: { value: string } }) => onChange("rejectField", e.target.value.trim())} />
                </Row>
                <Select aria-label="Count mode" value={settings.countMode ?? "increment"} onChange={(e: { target: { value: string } }) => onChange("countMode", e.target.value)}>
                    <option value="increment">each message brings the pieces made since the last one</option>
                    <option value="cumulative">the fields are cumulative counters</option>
                </Select>
            </FormGroup>
            <NumberField label="Ideal cycle time (s)" hint="per piece, at nominal speed" value={settings.idealCycleSeconds} fallback={60} onChange={(v) => onChange("idealCycleSeconds", v)} />
            <FormGroup>
                <Label>
                    Shifts <Hint>(start times HH:MM, comma separated; empty: the calendar day)</Hint>
                </Label>
                <ListInput label="Shifts" value={settings.shifts} placeholder="06:00, 14:00, 22:00" onChange={(v) => onChange("shifts", v)} />
            </FormGroup>
            <FormGroup>
                <Label>
                    Breaks <Hint>(every working day, HH:MM-HH:MM, comma separated)</Hint>
                </Label>
                <ListInput label="Breaks" value={settings.breaks} placeholder="10:00-10:15, 13:30-14:00" onChange={(v) => onChange("breaks", v)} />
            </FormGroup>
            <FormGroup>
                <Label>Non-working days</Label>
                <Checks>
                    {WEEK_DAYS.map((day, i) => (
                        <CheckLabel key={day}>
                            <CheckboxInput
                                type="checkbox"
                                checked={nonWorking.includes(i)}
                                onChange={(e: { target: { checked: boolean } }) =>
                                    onChange("nonWorkingDays", e.target.checked ? [...nonWorking, i].sort() : nonWorking.filter((d) => d !== i))
                                }
                            />
                            {day}
                        </CheckLabel>
                    ))}
                </Checks>
            </FormGroup>
            <FormGroup>
                <Label>
                    Holidays <Hint>(YYYY-MM-DD, comma separated)</Hint>
                </Label>
                <ListInput label="Holidays" value={settings.holidays} placeholder="2026-12-25, 2027-01-01" onChange={(v) => onChange("holidays", v)} />
            </FormGroup>
            <Note>
                In breaks, non-working days and holidays a stopped machine is not a loss; if it produces, that time counts as run
                time.
            </Note>
            <SummaryEveryField value={settings.summaryEveryMinutes} onChange={onChange} period="shift or day" />
            <TimestampField value={settings.timePath} onChange={onChange} hint="of the pieces" />
            <PathField label="Time zone" hint="of the days, shifts and calendar; empty: the group's" value={settings.timezone} placeholder="Atlantic/Canary" onChange={(v) => onChange("timezone", v)} />
            <PathField label="Key" hint="one machine per value; empty: a single machine" value={settings.keyPath} placeholder="" onChange={(v) => onChange("keyPath", v)} />
            <Note style={{ marginTop: 10 }}>
                Output 0: per shift or day, oee, availability, performance and quality (%), times (s), pieces and losses.
            </Note>
        </>
    );
};

// ---- Degradation ----

export const DegradationSettingsEditor: FC<{ settings: DegradationSettings; onChange: OnChange; topicRefs: string[] }> = ({
    settings,
    onChange,
    topicRefs,
}) => {
    // stored topics: the sensors' (dev2pdb_n), the computed sensors' (dtm2pdb_n) and the digital twin's (dtm2pdb)
    const historyRefs = Array.from(
        new Set([...topicRefs.filter((r) => r.startsWith("dev2pdb") || /^dtm2pdb_\d+$/.test(r)), "dtm2pdb"]),
    );
    const history = settings.historyTopicRef ?? "";
    return (
        <>
            <PathField
                label="Health indicator"
                hint="a number that gets worse with wear, e.g. the RMS of a Vibration node"
                value={settings.field}
                placeholder="payload.value"
                onChange={(v) => onChange("field", v)}
            />
            <FormGroup>
                <Label>Failure threshold</Label>
                <Row style={{ marginBottom: 0 }}>
                    <Select aria-label="Direction" value={settings.direction ?? "rising"} onChange={(e: { target: { value: string } }) => onChange("direction", e.target.value)}>
                        <option value="rising">rises towards</option>
                        <option value="falling">falls towards</option>
                    </Select>
                    <Input
                        type="number"
                        step="any"
                        aria-label="Failure threshold"
                        value={settings.threshold ?? ""}
                        onChange={(e: { target: { value: string } }) => onChange("threshold", e.target.value === "" ? "" : num(e.target.value))}
                    />
                </Row>
            </FormGroup>
            <FormGroup>
                <Label>
                    Healthy value <Hint>(100 % of the health index; empty: the oldest value kept)</Hint>
                </Label>
                <Input
                    type="number"
                    step="any"
                    aria-label="Healthy value"
                    value={settings.baseline ?? ""}
                    onChange={(e: { target: { value: string } }) => onChange("baseline", e.target.value === "" ? "" : num(e.target.value))}
                />
            </FormGroup>
            <FormGroup>
                <Label>Trend</Label>
                <Row style={{ marginBottom: 0 }}>
                    <Select aria-label="Model" value={settings.model ?? "linear"} onChange={(e: { target: { value: string } }) => onChange("model", e.target.value)}>
                        <option value="linear">linear</option>
                        <option value="exponential">exponential (values &gt; 0)</option>
                    </Select>
                    <Small>of the means per</Small>
                    <Select aria-label="Bucket" value={settings.bucket ?? "hour"} onChange={(e: { target: { value: string } }) => onChange("bucket", e.target.value)}>
                        <option value="hour">hour</option>
                        <option value="day">day</option>
                    </Select>
                </Row>
            </FormGroup>
            <NumberField label="Trend window (days)" hint="the latest days the trend is fitted on" value={settings.windowDays} fallback={30} onChange={(v) => onChange("windowDays", v)} />
            <NumberField label="Minimum points" hint="buckets needed for an estimate" value={settings.minPoints} fallback={10} min={3} onChange={(v) => onChange("minPoints", Math.round(v))} />
            <FormGroup>
                <Label>
                    History at start <Hint>(stored messages of a topic, loaded once from the IoT database)</Hint>
                </Label>
                <Row style={{ marginBottom: 0 }}>
                    <Select aria-label="History topic" value={history} onChange={(e: { target: { value: string } }) => onChange("historyTopicRef", e.target.value)}>
                        <option value="">none</option>
                        {historyRefs.map((ref) => (
                            <option key={ref} value={ref}>
                                {ref}
                            </option>
                        ))}
                    </Select>
                    {history !== "" && (
                        <Input
                            type="text"
                            aria-label="History field"
                            value={settings.historyField ?? ""}
                            placeholder={`field there: ${(settings.field || "payload.value").replace(/^payload\./, "")}`}
                            onChange={(e: { target: { value: string } }) => onChange("historyField", e.target.value.trim())}
                        />
                    )}
                </Row>
            </FormGroup>
            {history !== "" && (
                <Note>
                    Up to the trend window, never beyond the data retention of the IoT database. It is loaded once; after a reset
                    (e.g. the part was replaced) it is not loaded again.
                </Note>
            )}
            <TimestampField value={settings.timePath} onChange={onChange} hint="places each sample in its bucket" />
            <PathField label="Time zone" hint="of the buckets; empty: the group's" value={settings.timezone} placeholder="Atlantic/Canary" onChange={(v) => onChange("timezone", v)} />
            <PathField label="Key" hint="one trend per value, e.g. per bearing; empty: one" value={settings.keyPath} placeholder="" onChange={(v) => onChange("keyPath", v)} />
            <Note style={{ marginTop: 10 }}>
                Output 0: an estimate each time a bucket closes: status, rulDays (with rulLowDays–rulHighDays), failureDate and
                healthPercent.
            </Note>
        </>
    );
};

// ---- Approval ----

export const ApprovalSettingsEditor: FC<{ settings: ApprovalSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const channel = settings.channel ?? "viewer";
    return (
        <>
            <FormGroup>
                <Label>
                    Decided from <Hint>(only by the group's administrators)</Hint>
                </Label>
                <Select aria-label="Channel" value={channel} onChange={(e: { target: { value: string } }) => onChange("channel", e.target.value)}>
                    <option value="viewer">the Approvals page (home page)</option>
                    <option value="telegram">Telegram (Approve / Reject buttons)</option>
                    <option value="both">both</option>
                </Select>
            </FormGroup>
            {channel !== "viewer" && (
                <>
                    <PathField
                        label="Telegram chat id"
                        hint="where the requests are sent; negative for groups"
                        value={settings.chatId}
                        placeholder="-1001234567890"
                        onChange={(v) => onChange("chatId", v)}
                    />
                    <Note>
                        Only administrators whose Telegram account is linked in their profile can decide from Telegram.
                    </Note>
                </>
            )}
            <PathField label="Title" hint="what is asked" value={settings.title} placeholder="Approval request" onChange={(v) => onChange("title", v)} />
            <PathField
                label="Detail field"
                hint="shown with the request, e.g. the command to send"
                value={settings.detailField}
                placeholder="payload.command"
                onChange={(v) => onChange("detailField", v)}
            />
            <NumberField label="Expires after (min)" hint="0: never" value={settings.timeoutMinutes} fallback={60} onChange={(v) => onChange("timeoutMinutes", v)} />
            <PathField label="Time zone" hint="of the times in Telegram; empty: the group's" value={settings.timezone} placeholder="Atlantic/Canary" onChange={(v) => onChange("timezone", v)} />
            <Note style={{ marginTop: 10 }}>
                Outputs: 0 approved, 1 rejected, 2 expired (the original message, with payload.approval: decision, by, via,
                comment), 3 a notice of each new request (to wire to Email or Telegram).
            </Note>
        </>
    );
};

// ---- Weather ----

export const WeatherSettingsEditor: FC<{ settings: WeatherSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const variables = settings.variables ?? [];
    const center = settings.center ?? "asset";
    const model = settings.model ?? "best_match";
    const source = settings.source ?? "open-meteo";
    const warnings = source === "aemet-warnings";
    const forecast = source === "open-meteo";
    const ecmwf = source === "ecmwf-opendata";
    const era5 = source === "era5";
    const glofas = source === "glofas";
    // the sources of a point: no grid nor variables
    const pointOnly = warnings || glofas;
    const sourceHint = forecast || source === "glofas"
        ? "(free for non-commercial use; with the key of the account, commercial)"
        : ecmwf
          ? "(CC BY 4.0, without a key)"
          : era5
            ? "(with the key of CDS of the account, if the organization may use it)"
          : "(with the key of AEMET of the account, if the organization may use it)";
    return (
        <>
            <FormGroup>
                <Label>
                    Source <Hint>{sourceHint}</Hint>
                </Label>
                <Select
                    aria-label="Source"
                    value={source}
                    onChange={(e: { target: { value: string } }) => {
                        onChange("source", e.target.value);
                        // the variables the new source gives
                        const known = weatherVariablesOf(e.target.value);
                        onChange("variables", variables.filter((v) => known.some((k) => k.name === v)));
                    }}
                >
                    {WEATHER_SOURCES.map((s) => (
                        <option key={s.name} value={s.name}>
                            {s.label}
                        </option>
                    ))}
                </Select>
            </FormGroup>
            {forecast && (
                <FormGroup>
                    <Label>Model</Label>
                    <Select aria-label="Model" value={model} onChange={(e: { target: { value: string } }) => onChange("model", e.target.value)}>
                        {!WEATHER_MODELS.some((m) => m.name === model) && <option value={model}>{model}</option>}
                        {WEATHER_MODELS.map((m) => (
                            <option key={m.name} value={m.name}>
                                {m.label}
                            </option>
                        ))}
                    </Select>
                </FormGroup>
            )}
            {warnings && (
                <FormGroup>
                    <Label>Area of the warnings</Label>
                    <Select aria-label="Area" value={settings.area ?? "esp"} onChange={(e: { target: { value: string } }) => onChange("area", e.target.value)}>
                        {AEMET_AREAS.map((a) => (
                            <option key={a.code} value={a.code}>
                                {a.label}
                            </option>
                        ))}
                    </Select>
                </FormGroup>
            )}
            {!pointOnly && (
            <FormGroup>
                <Label>Variables</Label>
                <Checks>
                    {weatherVariablesOf(source).map((v) => (
                        <CheckLabel key={v.name}>
                            <CheckboxInput
                                type="checkbox"
                                aria-label={v.label}
                                checked={variables.includes(v.name)}
                                onChange={(e: { target: { checked: boolean } }) =>
                                    onChange("variables", e.target.checked ? [...variables, v.name] : variables.filter((x) => x !== v.name))
                                }
                            />
                            {v.label}
                        </CheckLabel>
                    ))}
                </Checks>
            </FormGroup>
            )}
            <FormGroup>
                <Label>Centre</Label>
                <Select aria-label="Centre" value={center} onChange={(e: { target: { value: string } }) => onChange("center", e.target.value)}>
                    <option value="asset">the asset of the digital twin</option>
                    <option value="point">a point</option>
                </Select>
            </FormGroup>
            {center === "point" && (
                <Row>
                    <NumberField label="Longitude" value={settings.lon} fallback={0} min={-180} onChange={(v) => onChange("lon", v)} />
                    <NumberField label="Latitude" value={settings.lat} fallback={0} min={-85} onChange={(v) => onChange("lat", v)} />
                </Row>
            )}
            {!pointOnly && (
                <Row>
                    <NumberField label="Radius (km)" hint={source === "aemet-observation" ? "to each side; the stations up to 25 km further" : "to each side"} value={settings.radiusKm} fallback={10} min={0.5} onChange={(v) => onChange("radiusKm", v)} />
                    <NumberField label="Points a side" hint="1–20" value={settings.cells} fallback={5} min={1} onChange={(v) => onChange("cells", Math.round(v))} />
                </Row>
            )}
            <Row>
                {(forecast || ecmwf) && (
                    <NumberField label="Forecast (h)" hint={ecmwf ? "to 360" : undefined} value={settings.hours} fallback={48} min={1} onChange={(v) => onChange("hours", Math.round(v))} />
                )}
                {forecast && <NumberField label="Past (h)" hint="before now" value={settings.pastHours} fallback={0} onChange={(v) => onChange("pastHours", Math.round(v))} />}
                {era5 && (
                    <NumberField label="Hours" hint="without dates: up to 5 days ago" value={settings.pastHours} fallback={48} min={1} onChange={(v) => onChange("pastHours", Math.round(v))} />
                )}
                {glofas && <NumberField label="Forecast (days)" hint="1–210" value={settings.forecastDays} fallback={30} min={1} onChange={(v) => onChange("forecastDays", Math.round(v))} />}
                {glofas && <NumberField label="Past (days)" hint="0–92" value={settings.pastDays} fallback={7} onChange={(v) => onChange("pastDays", Math.round(v))} />}
                {era5 && <NumberField label="Step (h)" hint="1, 2, 3, 6, 12, 24" value={settings.stepHours} fallback={1} min={1} onChange={(v) => onChange("stepHours", Math.round(v))} />}
                <NumberField label="Every (min)" value={settings.everyMinutes} fallback={60} min={15} onChange={(v) => onChange("everyMinutes", v)} />
            </Row>
            {!pointOnly && (
                <Row>
                    <PathField label="Slide" hint="its id: where the Map panels show it; empty: only the message" value={settings.slide} placeholder="slide-1" onChange={(v) => onChange("slide", v)} />
                    <PathField label="Geo set" hint="its name in the slide" value={settings.set} placeholder="weather" onChange={(v) => onChange("set", v)} />
                </Row>
            )}
            {era5 && (
                <Row>
                    <PathField label="From" hint="yyyy-mm-dd (from 1940); empty: the last hours" value={settings.from} placeholder="2024-10-28" onChange={(v) => onChange("from", v)} />
                    <PathField label="To" hint="yyyy-mm-dd, at most 31 days" value={settings.to} placeholder="2024-10-31" onChange={(v) => onChange("to", v)} />
                </Row>
            )}
            {glofas && (
                <Note style={{ marginTop: 10 }}>
                    The daily river discharge of GloFAS (Copernicus) at the cell of the river nearest the centre (some 5 km: check that payload.lon and
                    payload.lat fall on the river and that its discharge is of its size), by the Flood API of Open-Meteo: the median, quartiles and extremes of
                    its 50 members, the discharges of the return periods of 2 to 100 years fitted to the reanalysis since 1984, the probability that each is
                    exceeded, and payload.levelNumber (1 from 2 years, 2 from 5, 3 from 20) for an Alarm node.
                </Note>
            )}
            {era5 && (
                <Note style={{ marginTop: 10 }}>
                    The hourly reanalysis ERA5 of Copernicus at 0.25° (from 1940 to some 5 days ago), from the Climate Data Store with the key of CDS of the
                    organization; the user of that key accepts the licence of ERA5 (single levels) once on its page. CDS answers the requests from a queue: the
                    node waits up to 10 minutes, and else asks again at the next period. A past period does not change: ask seldom (a day, a week).
                    Contains modified Copernicus Climate Change Service information.
                </Note>
            )}
            {ecmwf && (
                <Note style={{ marginTop: 10 }}>
                    The last run of the IFS model of ECMWF (00 or 12 UTC, published some 8 hours later) from its open data, every 3 hours to 144 h and then every
                    6 h, at 0.25° (some 25 km): its GRIB fields are read in pipelines and interpolated on the grid. For a few km, use a regional model of
                    Open-Meteo. Forecast by ECMWF, CC BY 4.0.
                </Note>
            )}
            {source === "aemet-observation" && (
                <Note style={{ marginTop: 10 }}>
                    The last 12 hours of the AEMET stations near the centre: payload.stations (each with its last hour, the nearest first; a Points layer of a
                    Map panel shows them with the path stations) and, with 3 stations or more, a field of each hour by inverse distance, saved as a geo set of
                    the slide, and its series at the centre. © AEMET.
                </Note>
            )}
            {warnings && (
                <Note style={{ marginTop: 10 }}>
                    The warnings of adverse weather of the area in force (yellow, orange and red): payload.warnings, payload.atCenter (those whose zone has the
                    centre), payload.level and payload.levelNumber (0 to 3, for an Alarm node) and payload.geojson, their zones with the colour of their level
                    (a GeoJSON layer of a Map panel with the path geojson). © AEMET.
                </Note>
            )}
            {forecast && (
            <Note style={{ marginTop: 10 }}>
                The leader replica asks Open-Meteo every period, and any message asks again (at most once a minute). The forecast on the grid is saved
                as a geo set of the slide (its Map panels draw it as a field or as particles) and the output sends its series at the centre:
                payload.series.time, a list for each variable (a vector as its _speed and _direction, where it comes from). Weather data by
                Open-Meteo.com (CC BY 4.0).
            </Note>
            )}
        </>
    );
};

// ---- Sensor field ----

// ---- Raster ----

export const RasterSettingsEditor: FC<{ settings: RasterSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const source = settings.source ?? "copernicus-dem";
    const center = settings.center ?? "asset";
    const fallback = RASTER_SOURCES.find((r) => r.name === source)?.resolution ?? 30;
    const cells = Math.round((2 * (settings.radiusKm ?? 1) * 1000) / (settings.resolutionM ?? fallback));
    return (
        <>
            <FormGroup>
                <Label>Source</Label>
                <Select
                    aria-label="Source"
                    value={source}
                    onChange={(e: { target: { value: string } }) => {
                        onChange("source", e.target.value);
                        onChange("resolutionM", RASTER_SOURCES.find((r) => r.name === e.target.value)?.resolution ?? 30);
                    }}
                >
                    {RASTER_SOURCES.map((r) => (
                        <option key={r.name} value={r.name}>
                            {r.label}
                        </option>
                    ))}
                </Select>
            </FormGroup>
            {source === "url" && (
                <>
                    <PathField label="Address" hint="a GeoTIFF or COG over https; byte ranges read only what is needed" value={settings.url} placeholder="https://…/depth_T100.tif" onChange={(v) => onChange("url", v)} />
                    <Row>
                        <PathField label="Attribution" hint="its source and licence" value={settings.attribution} placeholder="© …" onChange={(v) => onChange("attribution", v)} />
                    </Row>
                </>
            )}
            <FormGroup>
                <Label>Centre</Label>
                <Select aria-label="Centre" value={center} onChange={(e: { target: { value: string } }) => onChange("center", e.target.value)}>
                    <option value="asset">the asset of the digital twin</option>
                    <option value="point">a point</option>
                </Select>
            </FormGroup>
            {center === "point" && (
                <Row>
                    <NumberField label="Longitude" value={settings.lon} fallback={0} min={-180} onChange={(v) => onChange("lon", v)} />
                    <NumberField label="Latitude" value={settings.lat} fallback={0} min={-84} onChange={(v) => onChange("lat", v)} />
                </Row>
            )}
            <Row>
                <NumberField label="Radius (km)" hint="to each side" value={settings.radiusKm} fallback={1} min={0.05} onChange={(v) => onChange("radiusKm", v)} />
                <NumberField label="Resolution (m)" hint={`${cells} × ${cells} cells, at most 1000`} value={settings.resolutionM} fallback={fallback} min={0.5} onChange={(v) => onChange("resolutionM", v)} />
            </Row>
            <Row>
                <PathField label="Variable" hint="its name in the set" value={settings.variable} placeholder="elevation" onChange={(v) => onChange("variable", v)} />
                <PathField label="Units" hint="of its values" value={settings.units} placeholder="m" onChange={(v) => onChange("units", v)} />
            </Row>
            <Row>
                <FormGroup>
                    <Label>
                        <CheckboxInput type="checkbox" aria-label="Read at the start" checked={settings.atStart ?? true} onChange={(e: { target: { checked: boolean } }) => onChange("atStart", e.target.checked)} />{" "}
                        Read at the start
                    </Label>
                </FormGroup>
                <NumberField label="Every (h)" hint="0: only at the start and with messages" value={settings.everyHours} fallback={0} onChange={(v) => onChange("everyHours", v)} />
            </Row>
            <Row>
                <PathField label="Slide" hint="its id: where the Map panels show it; empty: only the message" value={settings.slide} placeholder="slide-1" onChange={(v) => onChange("slide", v)} />
                <PathField label="Geo set" hint="its name in the slide" value={settings.set} placeholder="terrain" onChange={(v) => onChange("set", v)} />
            </Row>
            <Note style={{ marginTop: 10 }}>
                {source === "copernicus-dem" &&
                    "Copernicus DEM GLO-30 is a model of the surface: it has the buildings and the trees (some metres over the ground in a city). Its 1° tiles are read by ranges from AWS Open Data; the sea, where there are none, is 0."}
                {source === "ign-mdt" &&
                    "The MDT of the IGN is the bare ground of Spain (Canary Islands included), from LiDAR: 5 m, or 25, 200 and 500 m for coarser grids, from its WCS service."}
                {source === "url" &&
                    "Any GeoTIFF of one band in EPSG:4326, 4258, 3857 or a UTM zone (a flood map of depths of the JRC or SNCZI, an own LiDAR): only the overview and the tiles under the grid are read when it is a COG and the server gives byte ranges; otherwise the whole file, up to 256 MB."}{" "}
                The grid is in metres (the UTM zone of the centre). A Map panel shows the set with a Field layer, or as the relief of its terrain.
            </Note>
        </>
    );
};

export const SensorFieldSettingsEditor: FC<{ settings: SensorFieldSettings; onChange: OnChange }> = ({ settings, onChange }) => {
    const variables = settings.variables ?? [];
    const center = settings.center ?? "points";
    const update = (i: number, change: Partial<SensorFieldVariable>) =>
        onChange(
            "variables",
            variables.map((v, j) => (j === i ? { ...v, ...change } : v)),
        );
    return (
        <>
            <PathField
                label="List of points"
                hint="the path of a list in the message; empty: the message is one point"
                value={settings.listPath}
                placeholder="payload.stations"
                onChange={(v) => onChange("listPath", v)}
            />
            <Row>
                <PathField label="Id" hint="of a point; without it, the topic (or its position)" value={settings.idPath} placeholder="id" onChange={(v) => onChange("idPath", v)} />
                <PathField label="Longitude" hint="degrees" value={settings.lonPath} placeholder="lon" onChange={(v) => onChange("lonPath", v)} />
                <PathField label="Latitude" hint="degrees" value={settings.latPath} placeholder="lat" onChange={(v) => onChange("latPath", v)} />
            </Row>
            <FormGroup>
                <Label>Variables</Label>
                {variables.map((v, i) => (
                    <Card key={i}>
                        <Row>
                            <Input type="text" aria-label={`Name of variable ${i + 1}`} value={v.name} placeholder="temperature" onChange={(e: { target: { value: string } }) => update(i, { name: e.target.value })} />
                            <Input type="text" aria-label={`Path of variable ${i + 1}`} value={v.path} placeholder="t (a vector: its speed)" onChange={(e: { target: { value: string } }) => update(i, { path: e.target.value })} />
                            <Input type="text" aria-label={`Units of variable ${i + 1}`} value={v.units ?? ""} placeholder="°C" style={{ maxWidth: 70 }} onChange={(e: { target: { value: string } }) => update(i, { units: e.target.value })} />
                            <RemoveButton type="button" aria-label={`Remove variable ${i + 1}`} onClick={() => onChange("variables", variables.filter((_, j) => j !== i))}>
                                <Trash2 size={14} />
                            </RemoveButton>
                        </Row>
                        <Input
                            type="text"
                            aria-label={`Direction of variable ${i + 1}`}
                            value={v.directionPath ?? ""}
                            placeholder="A vector (the wind): the path of the direction it comes from, in degrees"
                            onChange={(e: { target: { value: string } }) => update(i, { directionPath: e.target.value || undefined })}
                        />
                    </Card>
                ))}
                {variables.length < 8 && (
                    <Button variant="secondary" onClick={() => onChange("variables", [...variables, { name: "", path: "" }])}>
                        + Add variable
                    </Button>
                )}
            </FormGroup>
            <FormGroup>
                <Label>Grid</Label>
                <Select aria-label="Grid" value={center} onChange={(e: { target: { value: string } }) => onChange("center", e.target.value)}>
                    <option value="points">over the points (their box, a tenth wider)</option>
                    <option value="asset">around the asset of the digital twin</option>
                    <option value="point">around a point</option>
                </Select>
            </FormGroup>
            {center === "point" && (
                <Row>
                    <NumberField label="Longitude" value={settings.lon} fallback={0} min={-180} onChange={(v) => onChange("lon", v)} />
                    <NumberField label="Latitude" value={settings.lat} fallback={0} min={-85} onChange={(v) => onChange("lat", v)} />
                </Row>
            )}
            <Row>
                {center !== "points" && <NumberField label="Radius (km)" hint="to each side" value={settings.radiusKm} fallback={5} min={0.05} onChange={(v) => onChange("radiusKm", v)} />}
                <NumberField label="Cells a side" hint="2–100" value={settings.cells} fallback={40} min={2} onChange={(v) => onChange("cells", Math.round(v))} />
            </Row>
            <Row>
                <NumberField label="Power" hint="of the inverse distance; 2 usual" value={settings.power} fallback={2} min={0.1} onChange={(v) => onChange("power", v)} />
                <NumberField label="Influence (km)" hint="0: every point everywhere" value={settings.influenceKm} fallback={0} onChange={(v) => onChange("influenceKm", v)} />
            </Row>
            <Row>
                <NumberField label="Snapshot every (min)" value={settings.everyMinutes} fallback={10} min={1} onChange={(v) => onChange("everyMinutes", v)} />
                <NumberField label="Old after (min)" hint="a point without news" value={settings.maxAgeMinutes} fallback={60} min={1} onChange={(v) => onChange("maxAgeMinutes", v)} />
                <NumberField label="Snapshots kept" hint="the times of the set" value={settings.keepTimes} fallback={48} min={1} onChange={(v) => onChange("keepTimes", Math.round(v))} />
            </Row>
            <Row>
                <PathField label="Slide" hint="its id: where the Map panels show it; empty: only the message" value={settings.slide} placeholder="slide-1" onChange={(v) => onChange("slide", v)} />
                <PathField label="Geo set" hint="its name in the slide" value={settings.set} placeholder="sensors" onChange={(v) => onChange("set", v)} />
            </Row>
            <Note style={{ marginTop: 10 }}>
                The last value of each point is kept in the digital twin's key-value store; every period the leader replica takes a snapshot of the points
                that are not old, makes the field of each snapshot kept by inverse distance and saves it as a geo set of the slide (a Field or Vectors layer
                of a Map panel draws it, and its time bar goes through the snapshots). The output sends a summary: the time, the points, the snapshots and
                the series at the centre of the grid. A message with payload.reset = true forgets the points and the snapshots.
            </Note>
        </>
    );
};

// ---- FEM Runner ----

export interface TwinIds {
    groupId: Id;
    digitalTwinId: Id;
}

export const FemRunnerSettingsEditor: FC<{
    settings: FemRunnerSettings;
    onChange: OnChange;
    topicRefs?: string[];
    twin?: TwinIds;
}> = ({ settings, onChange, topicRefs = [], twin }) => {
    const ofTwin = settings.modelSource === "twin";
    const inNode = (settings.modelSource ?? "message") === "node" || ofTwin;
    const flood = settings.kind === "flood";
    const wind = settings.kind === "wind";
    const cfd = settings.kind === "cfd_wind";
    const terrainJob = flood || wind;
    const geoJob = terrainJob || cfd;
    const cfdSource = settings.cfdSource ?? "osm";
    const cfdLes = cfd && settings.cfdMethod === "les";
    return (
        <>
            <FormGroup>
                <Label>
                    Type <Hint>{inNode ? "(of the model: viewer or solve)" : "(when payload.fem_runner_type does not say it)"}</Hint>
                </Label>
                <Select
                    aria-label="Type"
                    value={settings.kind ?? "viewer"}
                    onChange={(e: { target: { value: string } }) => onChange("kind", e.target.value)}
                >
                    <option value="viewer">viewer: a model and its results for the viewer</option>
                    <option value="solve">solve: the numbers of a model (output 2)</option>
                    <option value="parametric" disabled={inNode}>
                        parametric: a study (payload.study and payload.points)
                    </option>
                    <option value="reduced" disabled={inNode}>
                        reduced: a reduced order model (payload.cases)
                    </option>
                    <option value="flood" disabled={inNode}>
                        flood: a flood on the terrain of the slide (payload.flood)
                    </option>
                    <option value="wind" disabled={inNode}>
                        wind: the wind of a forecast adjusted to the terrain of the slide
                    </option>
                    <option value="cfd_wind" disabled={inNode}>
                        cfd_wind: the wind of a forecast around the buildings (OpenFOAM)
                    </option>
                </Select>
            </FormGroup>
            {terrainJob && (
                <>
                    <PathField
                        label="Terrain"
                        hint="a geo set of the slide with the elevation in metres, on a grid in metres (a Raster node saves one)"
                        value={settings.terrainSet}
                        placeholder="terrain"
                        onChange={(v) => onChange("terrainSet", v)}
                    />
                    <PathField
                        label="Variable of the terrain"
                        hint="its elevation"
                        value={settings.terrainVariable}
                        placeholder="elevation"
                        onChange={(v) => onChange("terrainVariable", v)}
                    />
                </>
            )}
            {flood && (
                <>
                    <PathField
                        label="Geo sets of the flood"
                        hint="the name of the results in the slide: <name> (depth, velocity) and <name>_max (greatest depth and speed, arrival)"
                        value={settings.floodSet}
                        placeholder="flood"
                        onChange={(v) => onChange("floodSet", v)}
                    />
                    <NumberField
                        label="Manning's n"
                        hint="the roughness of the terrain: 0.015 a street, 0.03 a field, 0.05 a wood, 0.1 a town of cells of 5 m and more"
                        value={settings.manning}
                        fallback={0.04}
                        onChange={(v) => onChange("manning", v)}
                    />
                    <NumberField
                        label="Duration (h)"
                        hint="the time simulated"
                        value={settings.durationHours}
                        fallback={6}
                        onChange={(v) => onChange("durationHours", v)}
                    />
                    <NumberField
                        label="A state every (min)"
                        hint="the times of the geo set of the depth: fewer for large terrains (a set has at most 50 million values)"
                        value={settings.outputMinutes}
                        fallback={30}
                        onChange={(v) => onChange("outputMinutes", v)}
                    />
                    <FormGroup>
                        <Label>
                            Edges of the terrain <Hint>(unless payload.flood.boundaries says them)</Hint>
                        </Label>
                        <Select
                            aria-label="Edges"
                            value={settings.edges ?? "free"}
                            onChange={(e: { target: { value: string } }) => onChange("edges", e.target.value)}
                        >
                            <option value="free">free: the water leaves the terrain down its slope</option>
                            <option value="closed">closed: a wall all round</option>
                        </Select>
                    </FormGroup>
                    <Note>
                        The message brings the water: payload.flood = {"{"}inflows: [{"{"}lon, lat, name, discharge{"}"}], rain, boundaries, start,
                        durationHours, probes: [{"{"}name, lon, lat{"}"}]…{"}"}; the end message tells the water at the probes. A discharge (m³/s), the rain (mm/h) and a level (m) are a number, [{"{"}t, v{"}"}] (seconds from the start) or a
                        series [{"{"}time, value{"}"}] (the series of the Weather node&apos;s glofas fits: its median is the value). The node reads the terrain
                        of the slide, puts the water on its cells and sends the job; the Map panel shows its sets with a Flood layer.
                    </Note>
                </>
            )}
            {wind && (
                <>
                    <PathField
                        label="Geo set of the wind"
                        hint="the name of the results in the slide: a vector wind_<h>m for each height"
                        value={settings.windSet}
                        placeholder="wind"
                        onChange={(v) => onChange("windSet", v)}
                    />
                    <NumberField
                        label="Roughness length z0 (m)"
                        hint="0.0002 water, 0.03 open land, 0.1 crops, 0.5 a town, 1 a forest"
                        value={settings.roughness}
                        fallback={0.1}
                        onChange={(v) => onChange("roughness", v)}
                    />
                    <PathField
                        label="Heights above the ground (m)"
                        hint="of the results, growing: 10, 50"
                        value={settings.windHeights}
                        placeholder="10"
                        onChange={(v) => onChange("windHeights", v)}
                    />
                    <NumberField
                        label="Layers of the mesh"
                        hint="from 4 to 60, thin near the ground; cells × (layers + 1) at most 3 million"
                        value={settings.layers}
                        fallback={20}
                        onChange={(v) => onChange("layers", v)}
                    />
                    <NumberField
                        label="Vertical weight"
                        hint="1: neutral air; more (2 to 5): a stable air, that goes round the hills more than over them"
                        value={settings.verticalWeight}
                        fallback={1}
                        onChange={(v) => onChange("verticalWeight", v)}
                    />
                    <NumberField
                        label="Hours of a forecast"
                        hint="the times kept, from the hour before now"
                        value={settings.windHours}
                        fallback={48}
                        onChange={(v) => onChange("windHours", v)}
                    />
                    <NumberField
                        label="Minimum interval between jobs (s)"
                        hint="a forecast that comes sooner is not sent; 0: each one"
                        value={settings.minInterval}
                        fallback={0}
                        onChange={(v) => onChange("minInterval", v)}
                    />
                    <CheckLabel>
                        <CheckboxInput
                            type="checkbox"
                            checked={settings.onlyOnChange ?? true}
                            onChange={(e: { target: { checked: boolean } }) => onChange("onlyOnChange", e.target.checked)}
                        />
                        Only when the winds change
                    </CheckLabel>
                    <Note>
                        Connect a Weather node with the variable wind_10m: the node takes its forecast at the centre (payload.series), reads the terrain of
                        the slide and adjusts the wind to it (a mass-consistent model, as WindNinja: the speed-up over the crests and the channelling in
                        the valleys, not the wakes). Own anemometers: payload.wind = {"{"}times: [{"{"}time, stations: [{"{"}lon, lat, height, speed,
                        direction{"}"}]{"}"}]{"}"}. With payload.wind.probes = [{"{"}name, lon, lat{"}"}] the end message carries the wind at those points
                        (payload.result.probes), for the alarms. The Map panel shows the set with a Field or Vectors layer.
                    </Note>
                </>
            )}
            {cfd && (
                <>
                    <FormGroup>
                        <Label>
                            Buildings <Hint>(payload.cfd.buildings, a GeoJSON, replaces them)</Hint>
                        </Label>
                        <Select
                            aria-label="Buildings"
                            value={cfdSource}
                            onChange={(e: { target: { value: string } }) => onChange("cfdSource", e.target.value)}
                        >
                            <option value="osm">OpenStreetMap: the buildings around the centre</option>
                            <option value="geojson">GeoJSON: polygons with their heights, written here</option>
                            <option value="scene">Scene: the 3D scene of a slide, placed on the map</option>
                        </Select>
                    </FormGroup>
                    {cfdSource === "osm" && (
                        <NumberField
                            label="Radius of the buildings (m)"
                            hint="around the centre; their height from height, or building:levels × 3 m, or the Catastro, or 9 m"
                            value={settings.cfdOsmRadius}
                            fallback={300}
                            onChange={(v) => onChange("cfdOsmRadius", v)}
                        />
                    )}
                    {cfdSource === "osm" && (
                        <CheckLabel>
                            <CheckboxInput
                                type="checkbox"
                                checked={!!settings.cfdCatastro}
                                onChange={(e: { target: { checked: boolean } }) => onChange("cfdCatastro", e.target.checked)}
                            />
                            Heights and missing buildings from the Catastro (Spain, except the Basque Country and Navarre)
                        </CheckLabel>
                    )}
                    <PathField
                        label="Slide of the calculation model"
                        hint="optional: its 3D model is replaced by the geometry that OpenFOAM receives, the buildings analysed in red and the others in collections by where their height comes from, inside the domain of the wind; payload.cfd.draw = true leaves it without calculating, and payload.cfd.mesh = true leaves the mesh that OpenFOAM makes of it. The slide needs a 3D model panel"
                        value={settings.cfdModelSlide}
                        placeholder="not drawn"
                        onChange={(v) => onChange("cfdModelSlide", v)}
                    />
                    <JsonField
                        label={cfdSource === "geojson" ? "GeoJSON of the buildings" : "GeoJSON of more buildings"}
                        hint={
                            cfdSource === "geojson"
                                ? "a FeatureCollection of polygons in longitude and latitude, the height in metres in properties.height (or building:levels); the roof as in OpenStreetMap: roof:shape (gabled, hipped, pyramidal, skillion, gambrel, mansard, dome, round), roof:height or roof:angle, roof:direction, roof:orientation"
                                : "optional: polygons with their heights added to the others; those of OpenStreetMap they overlap are left out (a building as it will be)"
                        }
                        value={settings.cfdGeojson}
                        placeholder={'{"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"height": 12}, "geometry": {"type": "Polygon", "coordinates": [[[lon, lat], ...]]}}]}'}
                        onChange={(v) => onChange("cfdGeojson", v)}
                    />
                    <JsonField
                        label={cfdSource === "scene" ? "Scenes" : "Scenes of more buildings"}
                        hint={
                            "a list of 3D scenes of slides placed on the map: the longitude and latitude of the origin of each, the bearing of its y axis (° from the north) and, optionally, z: the elevation of its origin; without z each object stands on the terrain under it. " +
                            (cfdSource === "scene"
                                ? "Empty: the one scene below"
                                : "Added to the other buildings; those of OpenStreetMap under them are left out")
                        }
                        value={settings.cfdScenes}
                        placeholder={'[{"slide": "warehouse", "lon": -0.4186, "lat": 39.4266, "bearing": 0}, {"slide": "tanks", "lon": -0.4179, "lat": 39.4271, "bearing": 30, "z": 52}]'}
                        onChange={(v) => onChange("cfdScenes", v)}
                    />
                    {cfdSource === "scene" && (settings.cfdScenes ?? "").trim() === "" && (
                        <>
                            <PathField
                                label="Slide of the scene"
                                hint="its 3D scene in metres with z up; empty: the node's slide. Flat objects and those with fem_role or cfd = ignore are left out"
                                value={settings.cfdSceneSlide}
                                placeholder="the node's slide"
                                onChange={(v) => onChange("cfdSceneSlide", v)}
                            />
                            <NumberField
                                label="Longitude of the origin of the scene"
                                value={settings.cfdSceneLon}
                                fallback={0}
                                onChange={(v) => onChange("cfdSceneLon", v)}
                            />
                            <NumberField
                                label="Latitude of the origin of the scene"
                                value={settings.cfdSceneLat}
                                fallback={0}
                                onChange={(v) => onChange("cfdSceneLat", v)}
                            />
                            <NumberField
                                label="Bearing of the y axis of the scene (°)"
                                hint="from the north, clockwise: 0 the y axis to the north, 90 to the east"
                                value={settings.cfdSceneBearing}
                                fallback={0}
                                onChange={(v) => onChange("cfdSceneBearing", v)}
                            />
                        </>
                    )}
                    <PathField
                        label="Terrain"
                        hint="optional: a geo set of the slide with the elevation in metres (a Raster node saves one); the buildings and scenes stand on it. Objects of the scenes with cfd = ground are laid over it. Empty: a flat ground"
                        value={settings.cfdTerrainSet}
                        placeholder="flat"
                        onChange={(v) => onChange("cfdTerrainSet", v)}
                    />
                    {(settings.cfdTerrainSet ?? "").trim() !== "" && (
                        <PathField
                            label="Variable of the terrain"
                            hint="its elevation"
                            value={settings.cfdTerrainVariable}
                            placeholder="elevation"
                            onChange={(v) => onChange("cfdTerrainVariable", v)}
                        />
                    )}
                    <NumberField
                        label="Longitude of the centre"
                        hint="of the area of the results; 0 and 0: that of the Weather message"
                        value={settings.cfdLon}
                        fallback={0}
                        onChange={(v) => onChange("cfdLon", v)}
                    />
                    <NumberField label="Latitude of the centre" value={settings.cfdLat} fallback={0} onChange={(v) => onChange("cfdLat", v)} />
                    <NumberField
                        label="Half side of the area (m)"
                        hint="the results cover a square twice as wide around the centre"
                        value={settings.cfdRadius}
                        fallback={200}
                        onChange={(v) => onChange("cfdRadius", v)}
                    />
                    <NumberField
                        label="Cells of the results (m)"
                        hint="a million at most"
                        value={settings.cfdResolution}
                        fallback={5}
                        onChange={(v) => onChange("cfdResolution", v)}
                    />
                    <PathField
                        label="Heights above the ground (m)"
                        hint="of the results, growing: 1.75 (a pedestrian), 10"
                        value={settings.cfdHeights}
                        placeholder="1.75, 10"
                        onChange={(v) => onChange("cfdHeights", v)}
                    />
                    <NumberField
                        label="Directions"
                        hint="one case of OpenFOAM each, from the north every 360/n degrees; a forecast mixes the two next to its own"
                        value={settings.cfdDirections}
                        fallback={12}
                        onChange={(v) => onChange("cfdDirections", Math.round(v))}
                    />
                    <PathField
                        label="Only these directions"
                        hint="some of them, in degrees (payload.cfd.only); empty: all. The winds must blow from them, or between two that are next to each other; the others may be calculated later"
                        value={settings.cfdOnly}
                        placeholder="270, 300"
                        onChange={(v) => onChange("cfdOnly", v)}
                    />
                    <NumberField
                        label="Roughness length z0 (m)"
                        hint="of the ground around, in the profile that comes: 0.03 open land, 0.3 suburbs, 1 a city"
                        value={settings.cfdRoughness}
                        fallback={0.3}
                        onChange={(v) => onChange("cfdRoughness", v)}
                    />
                    <NumberField
                        label="Roughness z0 between the buildings (m)"
                        hint="of the ground of the site, whose buildings are drawn: 0.01 to 0.05 streets and yards; 0, that of the ground around"
                        value={settings.cfdGroundRoughness}
                        fallback={0}
                        onChange={(v) => onChange("cfdGroundRoughness", v)}
                    />
                    <NumberField
                        label="Cells on the buildings (m)"
                        hint="the finest cells of the mesh, on their faces and edges"
                        value={settings.cfdCellSize}
                        fallback={1}
                        onChange={(v) => onChange("cfdCellSize", v)}
                    />
                    <NumberField
                        label="Most cells of a case"
                        hint="only a limit: a mesh that reaches it is less fine than asked for, and a warning says so. About 2 kB of memory each"
                        value={settings.cfdMaxCells}
                        fallback={10000000}
                        onChange={(v) => onChange("cfdMaxCells", Math.round(v))}
                    />
                    <FormGroup>
                        <Label>
                            Method <Hint>(payload.cfd.method: steady or les)</Hint>
                        </Label>
                        <Select
                            aria-label="Method"
                            value={settings.cfdMethod ?? "steady"}
                            onChange={(e: { target: { value: string } }) => onChange("cfdMethod", e.target.value)}
                        >
                            <option value="steady">Steady (RANS): minutes for each direction</option>
                            <option value="les">Transient (LES): some hours, a better mean wind behind the buildings</option>
                        </Select>
                    </FormGroup>
                    {cfdLes ? (
                        <>
                            <Note>
                                About an hour or more of 8 CPUs for each direction, one after another: 12 directions are 8 to 12 hours. If it is
                                interrupted, the directions already calculated are kept: choose the one or two that matter, with the steady
                                method for all. The pressures on the buildings have their mean, how much they swing and
                                their peaks. Neither the peaks nor the gusts near the ground are validated, nor the comfort that takes them.
                            </Note>
                            <PathField
                                label="Turbulence of the wind that arrives"
                                hint="if it was measured: its rms along the wind, across it and vertical, by the mean speed at 10 m; empty: that of the roughness of the ground around"
                                value={settings.cfdInletTurbulence}
                                placeholder="0.2, 0.15, 0.12"
                                onChange={(v) => onChange("cfdInletTurbulence", v)}
                            />
                        </>
                    ) : (
                        <NumberField
                            label="Iterations"
                            hint="the most of simpleFoam; it stops before when it converges"
                            value={settings.cfdIterations}
                            fallback={1500}
                            onChange={(v) => onChange("cfdIterations", Math.round(v))}
                        />
                    )}
                    <PathField
                        label="Geo set of the wind"
                        hint="the name of the results in the slide: a vector wind_<h>m for each height"
                        value={settings.cfdSet}
                        placeholder="cfd_wind"
                        onChange={(v) => onChange("cfdSet", v)}
                    />
                    <PathField
                        label="Buildings of the pressures"
                        hint="names (properties.name), ids of OpenStreetMap (way/123) names of objects of the scenes (scene:<slide>: all those of a scene), separated by commas: their walls and roofs (or the triangles of the objects, curved ones too) keep Cp for the loads of FEM models; empty: the building at the centre, or the nearest"
                        value={settings.cfdLoadBuildings}
                        placeholder="the building at the centre"
                        onChange={(v) => onChange("cfdLoadBuildings", v)}
                    />
                    <NumberField
                        label="Hours of a forecast"
                        hint="the times kept, from the hour before now"
                        value={settings.cfdHours}
                        fallback={48}
                        onChange={(v) => onChange("cfdHours", v)}
                    />
                    <FormGroup>
                        <Label>
                            Comfort criteria <Hint>(a message with payload.cfd.comfort: the wind climate of ERA5 instead of a forecast)</Hint>
                        </Label>
                        <Select
                            aria-label="Comfort criteria"
                            value={settings.cfdComfortCriteria ?? "lawson"}
                            onChange={(e: { target: { value: string } }) => onChange("cfdComfortCriteria", e.target.value)}
                        >
                            <option value="lawson">Lawson (LDDC): sitting, standing, strolling, walking, uncomfortable; with the gusts</option>
                            <option value="nen8100">NEN 8100: A to E by the time above 5 m/s</option>
                        </Select>
                    </FormGroup>
                    <NumberField
                        label="Years of the climate"
                        hint="the last whole years of ERA5 at the centre (Open-Meteo), kept in the twin's store"
                        value={settings.cfdComfortYears}
                        fallback={10}
                        onChange={(v) => onChange("cfdComfortYears", Math.round(v))}
                    />
                    <NumberField
                        label="Roughness of the climate z0 (m)"
                        hint="the ground under ERA5's winds: 0.03 open land; they are taken to the roughness of the site"
                        value={settings.cfdComfortRoughness}
                        fallback={0.03}
                        onChange={(v) => onChange("cfdComfortRoughness", v)}
                    />
                    <PathField
                        label="Geo set of the comfort"
                        hint="comfort_<h>m (class 1–5), safety_<h>m (0–2), speed5_<h>m and over5_<h>m for each height"
                        value={settings.cfdComfortSet}
                        placeholder="cfd_comfort"
                        onChange={(v) => onChange("cfdComfortSet", v)}
                    />
                    <NumberField
                        label="Minimum interval between jobs (s)"
                        hint="a forecast that comes sooner is not sent; 0: each one"
                        value={settings.minInterval}
                        fallback={0}
                        onChange={(v) => onChange("minInterval", v)}
                    />
                    <CheckLabel>
                        <CheckboxInput
                            type="checkbox"
                            checked={settings.onlyOnChange ?? true}
                            onChange={(e: { target: { checked: boolean } }) => onChange("onlyOnChange", e.target.checked)}
                        />
                        Only when the buildings or the winds change
                    </CheckLabel>
                    <Note>
                        Connect a Weather node with the variable wind_10m, or send payload.cfd = {"{"}times: [{"{"}time, speed, direction{"}"}]{"}"}. The
                        node gathers the buildings, puts them in metres around the centre and sends the job to fem_runner, which calculates a steady
                        case of OpenFOAM for each direction (the wakes, the corners, the channels between buildings) and keeps it: a new forecast over the
                        same buildings only mixes them, in seconds. With payload.cfd.probes = [{"{"}name, lon, lat{"}"}] the end message carries the wind
                        at those points (payload.result.probes). The Map panel shows the set with a Field or Vectors layer. The group
                        needs Wind around buildings (OpenFOAM) enabled, which an administrator of its organization does in the settings of the group.
                    </Note>
                </>
            )}
            {!geoJob && (
                <FormGroup>
                    <Label>Model</Label>
                    <Select
                        aria-label="Model"
                        value={settings.modelSource ?? "message"}
                        onChange={(e: { target: { value: string } }) => {
                            onChange("modelSource", e.target.value);
                            if (e.target.value !== "message" && settings.kind !== "solve") onChange("kind", "viewer");
                            // (a button that calculates the model of the twin does it each time it is pressed)
                            if (e.target.value !== "message") onChange("onlyOnChange", e.target.value === "node");
                            if (e.target.value === "twin") onChange("cfdLoads", false);
                            // (it is calculated now and then: one at a time; a model of the messages, as a simulator)
                            if (e.target.value === "twin" && (settings.onNew ?? "cancel") === "cancel") onChange("onNew", "skip");
                        }}
                    >
                        <option value="message">from the message (payload.model, payload.study…)</option>
                        <option value="node">FEM JSON in the node (its own tab, with {"{{…}}"} values from the topics)</option>
                        <option value="twin">a FEM model of the twin (its tab FEM Models), with its parameters</option>
                    </Select>
                </FormGroup>
            )}
            {!geoJob && ofTwin && twin && (
                <FemRunnerTwinModel
                    {...twin}
                    model={settings.twinModel ?? ""}
                    version={settings.twinVersion ?? 0}
                    values={settings.twinParameters ?? {}}
                    topicRefs={topicRefs}
                    onChange={onChange}
                />
            )}
            {!geoJob && !ofTwin && ["viewer", "solve"].includes(settings.kind ?? "viewer") && (
                <FormGroup>
                    <Label>
                        Keep as FEM model <Hint>(its name in the tab FEM Models; empty: it is not kept)</Hint>
                    </Label>
                    <Input
                        type="text"
                        aria-label="Keep as FEM model"
                        value={settings.keepModel ?? ""}
                        placeholder="warehouse"
                        onChange={(e: { target: { value: string } }) => onChange("keepModel", e.target.value)}
                    />
                    {(settings.keepModel ?? "").trim() !== "" && (
                        <Note>
                            The model of each message is seen in the tab FEM Models, where it is only read. A version is made when the model is another one, and the last 10 are kept.
                            {!inNode && " With parameters in the model and their values in payload.parameters, the calculations of a simulator are of the same version."}
                        </Note>
                    )}
                </FormGroup>
            )}
            {!geoJob && !ofTwin && ["viewer", "solve"].includes(settings.kind ?? "viewer") && (
                <CheckLabel>
                    <CheckboxInput
                        type="checkbox"
                        checked={!!settings.cfdLoads}
                        onChange={(e: { target: { checked: boolean } }) => onChange("cfdLoads", e.target.checked)}
                    />
                    Loads of the wind of OpenFOAM (the pressures of a cfd_wind node of the twin)
                </CheckLabel>
            )}
            {!geoJob && settings.cfdLoads && ["viewer", "solve"].includes(settings.kind ?? "viewer") && (
                <>
                    <NumberField
                        label="Longitude of the origin of the model"
                        hint="where its (0, 0, 0) is; the model in metres with z up"
                        value={settings.cfdLoadLon}
                        fallback={0}
                        onChange={(v) => onChange("cfdLoadLon", v)}
                    />
                    <NumberField
                        label="Latitude of the origin of the model"
                        value={settings.cfdLoadLat}
                        fallback={0}
                        onChange={(v) => onChange("cfdLoadLat", v)}
                    />
                    <NumberField
                        label="Bearing of its y axis (°)"
                        hint="degrees from the north, clockwise"
                        value={settings.cfdLoadBearing}
                        fallback={0}
                        onChange={(v) => onChange("cfdLoadBearing", v)}
                    />
                    <NumberField
                        label="Height of its origin (m)"
                        hint="above the ground of the wind"
                        value={settings.cfdLoadZ}
                        fallback={0}
                        onChange={(v) => onChange("cfdLoadZ", v)}
                    />
                    <NumberField
                        label="Gust factor"
                        hint="over the speed of payload.windLoad when it does not say it (1.5 to 1.8 for a peak)"
                        value={settings.cfdLoadGust}
                        fallback={1}
                        onChange={(v) => onChange("cfdLoadGust", v)}
                    />
                    <NumberField
                        label="Cp inside"
                        hint="on the side of the shells towards the building (+0.2 or -0.3 by the codes)"
                        value={settings.cfdLoadInternal}
                        fallback={0}
                        onChange={(v) => onChange("cfdLoadInternal", v)}
                    />
                    <PathField
                        label="Elements loaded"
                        hint="a set of the model, or a selector in JSON; empty: all the shells, membranes and faces of solids near the walls and roofs"
                        value={settings.cfdLoadElements}
                        placeholder="all"
                        onChange={(v) => onChange("cfdLoadElements", v)}
                    />
                    <PathField
                        label="Key of the cases"
                        hint="16 hexadecimal characters of cfd_cache/; empty: the newest cases with pressures"
                        value={settings.cfdLoadKey}
                        placeholder="the newest"
                        onChange={(v) => onChange("cfdLoadKey", v)}
                    />
                    <PathField
                        label="Scene of the model"
                        hint="the slide whose 3D scene the model is in, as fem.FromScene gives it; the origin above, where that scene is in the wind (its lon, lat and bearing in the node cfd_wind): its objects keep their heights. Empty: the model is in its own metres"
                        value={settings.cfdLoadScene}
                        placeholder="none"
                        onChange={(v) => onChange("cfdLoadScene", v)}
                    />
                </>
            )}
            {inNode && (
                <>
                    <NumberField
                        label="Minimum interval between jobs (s)"
                        hint="the values that come sooner wait, and the last ones are sent after it; 0: at once"
                        value={settings.minInterval}
                        fallback={0}
                        onChange={(v) => onChange("minInterval", v)}
                    />
                    <CheckLabel>
                        <CheckboxInput
                            type="checkbox"
                            checked={settings.onlyOnChange ?? !ofTwin}
                            onChange={(e: { target: { checked: boolean } }) => onChange("onlyOnChange", e.target.checked)}
                        />
                        Only when a value used by the model changes
                    </CheckLabel>
                </>
            )}
            <PathField
                label="Slide"
                hint="where the results are shown, or <slide>:<frame>; empty: they stay in the job's folder"
                value={settings.slide}
                placeholder="slide_1"
                onChange={(v) => onChange("slide", v)}
            />
            {!geoJob && (
                <PathField
                    label="FEM model"
                    hint="its name in the slide; empty: the default"
                    value={settings.fem}
                    placeholder="fem"
                    onChange={(v) => onChange("fem", v)}
                />
            )}
            <NumberField
                label="Maximum time (s)"
                hint="0: that of the pool"
                value={settings.maxSeconds}
                fallback={0}
                onChange={(v) => onChange("maxSeconds", Math.round(v))}
            />
            <FormGroup>
                <Label>
                    A new message while a job runs <Hint>(jobs of this node)</Hint>
                </Label>
                <Select
                    aria-label="On a new message"
                    value={settings.onNew ?? "cancel"}
                    onChange={(e: { target: { value: string } }) => onChange("onNew", e.target.value)}
                >
                    <option value="cancel">cancels the previous one (a simulator)</option>
                    <option value="queue">waits for its turn (studies)</option>
                    <option value="skip">is not calculated (periodic calculations)</option>
                </Select>
            </FormGroup>
            <CheckLabel>
                <CheckboxInput
                    type="checkbox"
                    checked={!!settings.progress}
                    onChange={(e: { target: { checked: boolean } }) => onChange("progress", e.target.checked)}
                />
                Progress messages (output 1)
            </CheckLabel>
            <Note style={{ marginTop: 10 }}>
                Outputs: 0 accepted (payload.jobId, or payload.error when it was refused), 1 progress, 2 end (state, CPU and, for solve, reduced,
                flood and wind, payload.result), each with payload.fem_runner_type. A message with payload.cancel = true cancels the node's jobs.
            </Note>
        </>
    );
};

// ---- Link in, Link out ----

const LinkSettingsEditor: FC<{ settings: Record<string, any>; onChange: OnChange; isIn: boolean; links: string[] }> = ({
    settings,
    onChange,
    isIn,
    links,
}) => {
    const name = settings.linkName ?? "";
    return (
        <FormGroup>
            <Label htmlFor="link-name">{isIn ? "Name of the link" : "Link"}</Label>
            {isIn ? (
                <Input id="link-name" type="text" value={name} onChange={(e: { target: { value: string } }) => onChange("linkName", e.target.value)} />
            ) : (
                <Select id="link-name" value={name} onChange={(e: { target: { value: string } }) => onChange("linkName", e.target.value)}>
                    {!links.includes(name) && <option value={name}>{name} (no Link in node)</option>}
                    {links.map((link) => (
                        <option key={link} value={link}>
                            {link}
                        </option>
                    ))}
                </Select>
            )}
        </FormGroup>
    );
};

// ---- the Settings tab content of a signal node ----

export const SignalNodeSettings: FC<{
    type: SignalNodeType;
    formData: Record<string, any>;
    onChange: OnChange;
    topicRefs: string[];
    // the names of the Link in nodes of the pipeline
    links?: string[];
    // the names of the other actions of the pipeline
    otherActions?: string[];
    twin?: TwinIds;
}> = ({ type, formData, onChange, topicRefs, links = [], otherActions = [], twin }) => {
    const problems = [...signalProblems(type, formData)];
    if (type === "Action" && otherActions.includes(`${formData.actionName ?? ""}`.trim())) {
        problems.push(`Another Action node of this pipeline is named ${formData.actionName}: each one needs its own name.`);
    }
    return (
        <>
            {problems.length > 0 && (
                <Problems role="alert">
                    {problems.map((p) => (
                        <div key={p}>{p}</div>
                    ))}
                </Problems>
            )}
            {type === "Switch" && <SwitchSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Deadband" && <DeadbandSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Window" && <WindowSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Join" && <JoinSettingsEditor settings={formData} onChange={onChange} topicRefs={topicRefs} />}
            {type === "Watchdog" && <WatchdogSettingsEditor settings={formData} onChange={onChange} topicRefs={topicRefs} />}
            {type === "Alarm" && <AlarmSettingsEditor settings={formData} onChange={onChange} />}
            {type === "MachineState" && <MachineStateSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Rainflow" && <RainflowSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Vibration" && <VibrationSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Anomaly" && <AnomalySettingsEditor settings={formData} onChange={onChange} />}
            {type === "PoseEstimation" && <PoseEstimationSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Totalizer" && <TotalizerSettingsEditor settings={formData} onChange={onChange} />}
            {type === "OEE" && <OeeSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Degradation" && <DegradationSettingsEditor settings={formData} onChange={onChange} topicRefs={topicRefs} />}
            {type === "Approval" && <ApprovalSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Action" && <ActionSettingsEditor settings={formData} onChange={onChange} />}
            {type === "FemRunner" && <FemRunnerSettingsEditor settings={formData} onChange={onChange} topicRefs={topicRefs} twin={twin} />}
            {type === "FemResults" && <FemResultsSettingsEditor settings={formData} onChange={onChange} twin={twin} />}
            {type === "Weather" && <WeatherSettingsEditor settings={formData} onChange={onChange} />}
            {type === "SensorField" && <SensorFieldSettingsEditor settings={formData} onChange={onChange} />}
            {type === "Raster" && <RasterSettingsEditor settings={formData} onChange={onChange} />}
            {(type === "LinkIn" || type === "LinkOut") && (
                <LinkSettingsEditor settings={formData} onChange={onChange} isIn={type === "LinkIn"} links={links} />
            )}
            <Note style={{ marginTop: 14 }}>
                {type !== "LinkIn" && type !== "LinkOut" && type !== "Switch" && type !== "Approval" && type !== "Action" && type !== "FemRunner" && type !== "FemResults" && type !== "Weather" && type !== "SensorField" && type !== "Raster" && 'A message with payload.reset = true clears the node\'s state (a text: only that key\'s).'}
            </Note>
        </>
    );
};

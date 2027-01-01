// Signal nodes (Switch, Deadband, Window, Join): default settings, number of outputs and the checks that
// pipelines does when deploying (nodes/*Logic.go), so that the editor shows the problems before.

import { ACTION_DEFAULT_SETTINGS, actionProblems } from "./actionNode";

export const SIGNAL_NODE_TYPES = [
    "Switch",
    "Deadband",
    "Window",
    "Join",
    "Watchdog",
    "Alarm",
    "MachineState",
    "Rainflow",
    "Vibration",
    "Anomaly",
    "PoseEstimation",
    "Totalizer",
    "OEE",
    "Degradation",
    "Approval",
    "Action",
    "FemRunner",
    "FemResults",
    "Weather",
    "SensorField",
    "Raster",
    "LinkIn",
    "LinkOut",
] as const;
export type SignalNodeType = (typeof SIGNAL_NODE_TYPES)[number];

export const isSignalNode = (type: string | undefined): type is SignalNodeType =>
    !!type && (SIGNAL_NODE_TYPES as readonly string[]).includes(type);

// ---- Switch ----

export type SwitchOperator =
    | "eq"
    | "neq"
    | "lt"
    | "lte"
    | "gt"
    | "gte"
    | "between"
    | "contains"
    | "regex"
    | "true"
    | "false"
    | "exists"
    | "notExists"
    | "isNumber"
    | "isString";

export const SWITCH_OPERATORS: { value: SwitchOperator; label: string; values: 0 | 1 | 2; numeric?: boolean }[] = [
    { value: "eq", label: "==", values: 1 },
    { value: "neq", label: "!=", values: 1 },
    { value: "lt", label: "<", values: 1, numeric: true },
    { value: "lte", label: "<=", values: 1, numeric: true },
    { value: "gt", label: ">", values: 1, numeric: true },
    { value: "gte", label: ">=", values: 1, numeric: true },
    { value: "between", label: "between", values: 2, numeric: true },
    { value: "contains", label: "contains", values: 1 },
    { value: "regex", label: "matches regex", values: 1 },
    { value: "true", label: "is true", values: 0 },
    { value: "false", label: "is false", values: 0 },
    { value: "exists", label: "exists", values: 0 },
    { value: "notExists", label: "does not exist", values: 0 },
    { value: "isNumber", label: "is a number", values: 0 },
    { value: "isString", label: "is a text", values: 0 },
];

export interface SwitchRule {
    operator: SwitchOperator;
    value?: string;
    value2?: string;
}

export interface SwitchSettings {
    property?: string;
    checkMode?: "first" | "all";
    otherwise?: boolean;
    rules?: SwitchRule[];
}

export const switchNumOutputs = (s: SwitchSettings) => (s.rules?.length ?? 0) + (s.otherwise ? 1 : 0);

const isNumberText = (v: string | undefined) => v !== undefined && v.trim() !== "" && Number.isFinite(Number(v));

export const switchProblems = (s: SwitchSettings): string[] => {
    const problems: string[] = [];
    const rules = s.rules ?? [];
    if (rules.length === 0) problems.push("At least one rule is required.");
    rules.forEach((rule, i) => {
        const op = SWITCH_OPERATORS.find((o) => o.value === rule.operator);
        if (!op) {
            problems.push(`Rule ${i + 1}: choose an operator.`);
            return;
        }
        if (op.value === "between") {
            if (!isNumberText(rule.value) || !isNumberText(rule.value2))
                problems.push(`Rule ${i + 1}: between needs two numbers.`);
        } else if (op.numeric && !isNumberText(rule.value)) {
            problems.push(`Rule ${i + 1}: "${rule.value ?? ""}" is not a number.`);
        } else if (op.value === "regex") {
            try {
                new RegExp(rule.value ?? "");
            } catch {
                problems.push(`Rule ${i + 1}: invalid regular expression.`);
            }
        }
    });
    return problems;
};

// ---- Deadband ----

export interface DeadbandSettings {
    fields?: string[];
    bandType?: "absolute" | "percent";
    band?: number;
    maxIntervalSeconds?: number;
    keyPath?: string;
    timePath?: string;
    blockedOutput?: boolean;
}

export const deadbandNumOutputs = (s: DeadbandSettings) => (s.blockedOutput ? 2 : 1);

export const deadbandProblems = (s: DeadbandSettings): string[] => {
    const problems: string[] = [];
    if (!(s.fields ?? []).some((f) => f.trim() !== "")) problems.push("At least one field is required.");
    if ((s.band ?? 0) < 0) problems.push("The band cannot be negative.");
    if ((s.maxIntervalSeconds ?? 0) < 0) problems.push("The maximum interval cannot be negative.");
    return problems;
};

// ---- Window ----

export const WINDOW_MAX_SAMPLES = 5000;

export const WINDOW_STATS: { value: string; label: string; samples?: boolean }[] = [
    { value: "count", label: "count" },
    { value: "sum", label: "sum" },
    { value: "mean", label: "mean" },
    { value: "min", label: "min" },
    { value: "max", label: "max" },
    { value: "first", label: "first" },
    { value: "last", label: "last" },
    { value: "range", label: "range" },
    { value: "rms", label: "RMS" },
    { value: "std", label: "std. dev." },
    { value: "p50", label: "p50", samples: true },
    { value: "p90", label: "p90", samples: true },
    { value: "p95", label: "p95", samples: true },
    { value: "p99", label: "p99", samples: true },
];

export interface WindowSettings {
    fields?: string[];
    windowType?: "count" | "time";
    size?: number;
    durationSeconds?: number;
    mode?: "tumbling" | "sliding";
    stats?: string[];
    keyPath?: string;
    timePath?: string;
}

// Whether the window keeps its samples (sliding, percentiles): capped at WINDOW_MAX_SAMPLES per key.
export const windowKeepsSamples = (s: WindowSettings) =>
    s.mode === "sliding" || (s.stats ?? []).some((st) => WINDOW_STATS.find((w) => w.value === st)?.samples);

export const windowProblems = (s: WindowSettings): string[] => {
    const problems: string[] = [];
    if (!(s.fields ?? []).some((f) => f.trim() !== "")) problems.push("At least one numeric field is required.");
    if ((s.windowType ?? "count") === "count") {
        if (!Number.isInteger(s.size) || (s.size ?? 0) < 1) problems.push("The window size must be at least 1.");
        if (s.mode === "sliding" && (s.size ?? 0) > WINDOW_MAX_SAMPLES)
            problems.push(`A sliding window keeps at most ${WINDOW_MAX_SAMPLES} messages.`);
    } else if ((s.durationSeconds ?? 0) < 1) {
        problems.push("The window duration must be at least 1 second.");
    }
    if ((s.stats ?? []).length === 0) problems.push("Choose at least one statistic.");
    return problems;
};

// ---- Join ----

export interface JoinSource {
    topicRef?: string; // a topic of the digital twin (resolved by pipelines)
    key?: string; // or the raw value of the key path
    alias?: string;
}

export interface JoinSettings {
    keyPath?: string;
    valuePath?: string;
    sources?: JoinSource[];
    mode?: "latest" | "all" | "set";
    maxAgeSeconds?: number;
    timeoutSeconds?: number;
    output?: "nested" | "flat";
    timePath?: string;
}

export const joinSourceAlias = (s: JoinSource) => (s.alias?.trim() || s.topicRef || s.key || "").trim();

export const joinProblems = (s: JoinSettings): string[] => {
    const problems: string[] = [];
    const sources = s.sources ?? [];
    const keys = new Set<string>();
    const aliases = new Set<string>();
    sources.forEach((src, i) => {
        const id = src.topicRef ? `topic:${src.topicRef}` : (src.key ?? "").trim();
        if (!id) {
            problems.push(`Source ${i + 1}: choose a topic or write a source id.`);
            return;
        }
        if (keys.has(id)) problems.push(`Source ${i + 1}: repeated.`);
        keys.add(id);
        const alias = joinSourceAlias(src);
        if (aliases.has(alias)) problems.push(`Source ${i + 1}: the name "${alias}" is repeated.`);
        aliases.add(alias);
    });
    // pipelines takes an empty key path as "topic"
    if (sources.some((src) => src.topicRef) && ((s.keyPath ?? "").trim() || "topic") !== "topic")
        problems.push('Sources given by topic need the key path "topic".');
    if ((s.mode === "all" || s.mode === "set") && sources.length === 0)
        problems.push("This mode needs the list of sources.");
    if ((s.maxAgeSeconds ?? 0) < 0 || (s.timeoutSeconds ?? 0) < 0) problems.push("Times cannot be negative.");
    return problems;
};

// ---- Watchdog ----

export interface WatchdogSettings {
    keyPath?: string;
    timeoutSeconds?: number;
    repeatSeconds?: number;
    sources?: JoinSource[];
    passThrough?: boolean;
}

export const watchdogNumOutputs = (s: WatchdogSettings) => (s.passThrough ? 3 : 2);

export const watchdogProblems = (s: WatchdogSettings): string[] => {
    const problems: string[] = [];
    if ((s.timeoutSeconds ?? 0) < 1) problems.push("The timeout must be at least 1 second.");
    if ((s.repeatSeconds ?? 0) < 0) problems.push("The repeat interval cannot be negative.");
    const sources = s.sources ?? [];
    if (sources.length > 0 && !(s.keyPath ?? "").trim()) problems.push("The expected sources need a key (e.g. topic).");
    problems.push(...joinProblems({ keyPath: s.keyPath || "topic", sources }).filter((p) => !p.includes("mode")));
    return problems;
};

// ---- Alarm ----

export interface AlarmSettings {
    property?: string;
    condition?: "high" | "low" | "equals";
    warning?: string | number;
    alarm?: string | number;
    hysteresis?: number;
    onDelaySeconds?: number;
    offDelaySeconds?: number;
    units?: string;
    description?: string;
    keyPath?: string;
    statusOutput?: boolean;
    updateAssetStatus?: boolean;
    latched?: boolean;
}

export const alarmNumOutputs = (s: AlarmSettings) => (s.statusOutput ? 2 : 1);

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());

export const alarmProblems = (s: AlarmSettings): string[] => {
    const problems: string[] = [];
    const warning = text(s.warning);
    const alarm = text(s.alarm);
    if (!warning && !alarm) problems.push("Set the Warning level, the Alarm level or both.");
    const condition = s.condition ?? "high";
    if (condition !== "equals") {
        if (warning && !isNumberText(warning)) problems.push(`The Warning level "${warning}" is not a number.`);
        if (alarm && !isNumberText(alarm)) problems.push(`The Alarm level "${alarm}" is not a number.`);
        if (isNumberText(warning) && isNumberText(alarm)) {
            if (condition === "high" && Number(alarm) < Number(warning))
                problems.push("For a high alarm, the Alarm level must be above the Warning level.");
            if (condition === "low" && Number(alarm) > Number(warning))
                problems.push("For a low alarm, the Alarm level must be below the Warning level.");
        }
    }
    if ((s.hysteresis ?? 0) < 0 || (s.onDelaySeconds ?? 0) < 0 || (s.offDelaySeconds ?? 0) < 0)
        problems.push("Hysteresis and delays cannot be negative.");
    return problems;
};

// ---- Machine state ----

export interface MachineRule extends SwitchRule {
    state: string;
    property?: string;
}

export interface MachineStateSettings {
    rules?: MachineRule[];
    defaultState?: string;
    minDurationSeconds?: number;
    unknownAfterSeconds?: number;
    keyPath?: string;
    timezone?: string;
    shifts?: string[];
    summaryEveryMinutes?: number;
    updateAssetState?: boolean;
}

export const machineStateProblems = (s: MachineStateSettings): string[] => {
    const rules = s.rules ?? [];
    const problems = rules.length === 0 ? ["At least one rule is required."] : [];
    rules.forEach((r, i) => {
        if (!(r.state ?? "").trim()) problems.push(`Rule ${i + 1}: the state name is required.`);
    });
    problems.push(...switchProblems({ rules }).filter((p) => !p.startsWith("At least")));
    const shifts = s.shifts ?? [];
    shifts.forEach((sh) => {
        const m = /^(\d{1,2}):(\d{2})$/.exec(sh);
        if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) problems.push(`Shift start "${sh}" is not a time HH:MM.`);
    });
    if (new Set(shifts).size !== shifts.length) problems.push("Shift starts are repeated.");
    if ((s.minDurationSeconds ?? 0) < 0 || (s.unknownAfterSeconds ?? 0) < 0 || (s.summaryEveryMinutes ?? 0) < 0)
        problems.push("Times cannot be negative.");
    return problems;
};

// ---- Rainflow ----

// DNV-RP-C203 categories (pipelines' dsp/rainflow.go has their parameters)
// Table 2-1 (air) of DNV-RP-C203, as in pipelines' dsp/rainflow.go: m1, log a1 (N <= 1e7), log a2 (m2 = 5)
// and the thickness exponent k. In seawater with cathodic protection log a1 is 0.2 lower for m1 = 4 and 0.4
// for m1 = 3 (knee at 1e6 cycles).
const DNV_AIR: Record<string, [number, number, number, number]> = {
    B1: [4, 15.117, 17.146, 0],
    B2: [4, 14.885, 16.856, 0],
    C: [3, 12.592, 16.32, 0.05],
    C1: [3, 12.449, 16.081, 0.1],
    C2: [3, 12.301, 15.835, 0.15],
    D: [3, 12.164, 15.606, 0.2],
    E: [3, 12.01, 15.35, 0.2],
    F: [3, 11.855, 15.091, 0.25],
    F1: [3, 11.699, 14.832, 0.25],
    F3: [3, 11.546, 14.576, 0.25],
    G: [3, 11.398, 14.33, 0.25],
    W1: [3, 11.261, 14.101, 0.25],
    W2: [3, 11.107, 13.845, 0.25],
    W3: [3, 10.97, 13.617, 0.25],
};

export const DNV_CATEGORIES = Object.keys(DNV_AIR);

export interface DnvCurveParams {
    lines: { m: number; logA: number }[];
    k: number;
    kneeCycles: number;
    kneeRange: number; // MPa
}

export const dnvCurve = (category: string, environment: string): DnvCurveParams | undefined => {
    const c = DNV_AIR[category];
    if (!c) return undefined;
    const [m1, airA1, a2, k] = c;
    const seawater = environment === "seawater_cp";
    const a1 = Math.round((airA1 - (seawater ? (m1 === 4 ? 0.2 : 0.4) : 0)) * 1000) / 1000;
    const kneeCycles = seawater ? 1e6 : 1e7;
    return {
        lines: [
            { m: m1, logA: a1 },
            { m: 5, logA: a2 },
        ],
        k,
        kneeCycles,
        kneeRange: Math.pow(10, (a1 - Math.log10(kneeCycles)) / m1),
    };
};

export interface SNLineSetting {
    m?: number | string;
    logA?: number | string;
}

export interface RainflowSettings {
    field?: string;
    scale?: number;
    gate?: number;
    units?: string;
    curveSource?: "dnv" | "custom";
    dnvCategory?: string;
    dnvEnvironment?: "air" | "seawater_cp";
    lines?: SNLineSetting[];
    cutoff?: number;
    scf?: number;
    thickness?: number;
    tRef?: number;
    k?: number | string;
    dff?: number;
    binWidth?: number;
    designLifeYears?: number;
    summaryEveryMinutes?: number;
    timezone?: string;
    keyPath?: string;
    timePath?: string;
}

export const rainflowProblems = (s: RainflowSettings): string[] => {
    const problems: string[] = [];
    if (!(s.field ?? "").trim()) problems.push("The field is required.");
    if (!s.scale) problems.push("The scale cannot be 0.");
    if ((s.binWidth ?? 10) <= 0) problems.push("The bin width must be positive.");
    if ((s.curveSource ?? "dnv") === "custom") {
        const lines = s.lines ?? [];
        if (lines.length === 0) problems.push("The S-N curve needs at least one line (m, log a).");
        lines.forEach((l, i) => {
            if (!(Number(l.m) > 0) || !Number.isFinite(Number(l.logA)) || text(l.logA) === "")
                problems.push(`Line ${i + 1}: m must be positive and log a a number.`);
        });
    } else if (!DNV_CATEGORIES.includes(s.dnvCategory ?? "D")) {
        problems.push("Choose a DNV-RP-C203 category.");
    }
    for (const [name, v] of [
        ["gate", s.gate],
        ["cutoff", s.cutoff],
        ["SCF", s.scf],
        ["thickness", s.thickness],
        ["reference thickness", s.tRef],
        ["DFF", s.dff],
        ["design life", s.designLifeYears],
        ["summary interval", s.summaryEveryMinutes],
    ] as [string, number | undefined][]) {
        if ((v ?? 0) < 0) problems.push(`The ${name} cannot be negative.`);
    }
    return problems;
};

// ---- Vibration ----

export interface VibrationBand {
    name?: string;
    from?: number;
    to?: number;
}

export interface VibrationSettings {
    field?: string;
    mode?: "stream" | "block";
    fs?: number;
    fsPath?: string;
    windowSamples?: number;
    hopSamples?: number;
    segmentLength?: number;
    bands?: VibrationBand[];
    velocity?: boolean;
    velocityFrom?: number;
    velocityTo?: number;
    accelUnit?: "m/s2" | "g";
    minFreq?: number;
    maxFreq?: number;
    includePeaks?: boolean;
    keyPath?: string;
}

export const VIBRATION_MAX_BUFFER = 32768;

export const vibrationProblems = (s: VibrationSettings): string[] => {
    const problems: string[] = [];
    const mode = s.mode ?? "stream";
    if (!((s.fs ?? 0) > 0) && !(mode === "block" && (s.fsPath ?? "").trim()))
        problems.push(mode === "block" ? "Give the sampling rate or the field that carries it." : "The sampling rate is required.");
    if (mode === "stream") {
        const w = s.windowSamples ?? 256;
        if (w < 16 || w > VIBRATION_MAX_BUFFER) problems.push(`The window must have 16 to ${VIBRATION_MAX_BUFFER} samples.`);
        if ((s.hopSamples ?? 0) > w) problems.push("The step cannot be longer than the window.");
    }
    (s.bands ?? []).forEach((b, i) => {
        if (!((b.to ?? 0) > (b.from ?? 0)) || (b.from ?? 0) < 0) problems.push(`Band ${i + 1}: from must be below to.`);
    });
    if (s.velocity && !((s.velocityTo ?? 1000) > (s.velocityFrom ?? 10))) problems.push("The velocity band is empty.");
    return problems;
};

// ---- Totalizer ----

export type TotalizerMode = "counter" | "rate" | "events";

export interface TotalizerItem {
    name: string;
    field?: string;
    mode?: TotalizerMode;
    unit?: string;
    factor?: number;
    rolloverAt?: number;
    maxStep?: number;
    rateTimeUnit?: "s" | "min" | "h" | "d";
    maxGapSeconds?: number;
}

export interface TotalizerSettings {
    items?: TotalizerItem[];
    keyPath?: string;
    timePath?: string;
    timezone?: string;
    summaryEveryMinutes?: number;
}

export const totalizerProblems = (s: TotalizerSettings): string[] => {
    const items = s.items ?? [];
    const problems = items.length === 0 ? ["At least one item is required."] : [];
    const names = new Set<string>();
    items.forEach((it, i) => {
        const where = it.name?.trim() ? `"${it.name.trim()}"` : `Item ${i + 1}`;
        if (!(it.name ?? "").trim()) problems.push(`Item ${i + 1}: the name is required.`);
        else if (names.has(it.name.trim())) problems.push(`${where}: the name is repeated.`);
        names.add((it.name ?? "").trim());
        if ((it.mode ?? "counter") !== "events" && !(it.field ?? "").trim()) problems.push(`${where}: the field is required.`);
        if (it.factor === 0) problems.push(`${where}: the factor cannot be 0.`);
        if ((it.rolloverAt ?? 0) < 0 || (it.maxStep ?? 0) < 0 || (it.maxGapSeconds ?? 0) < 0)
            problems.push(`${where}: rollover, maximum step and maximum gap cannot be negative.`);
    });
    if ((s.summaryEveryMinutes ?? 0) < 0) problems.push("The summary interval cannot be negative.");
    return problems;
};

// ---- OEE ----

export interface OeeSettings {
    stateField?: string;
    stateTimePath?: string;
    productionStates?: string[];
    plannedStopStates?: string[];
    unknownExcluded?: boolean;
    totalField?: string;
    goodField?: string;
    rejectField?: string;
    countMode?: "increment" | "cumulative";
    idealCycleSeconds?: number;
    shifts?: string[];
    breaks?: string[];
    nonWorkingDays?: number[];
    holidays?: string[];
    keyPath?: string;
    timePath?: string;
    timezone?: string;
    summaryEveryMinutes?: number;
}

const clockMinutes = (text: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
    return h * 60 + min;
};

export const oeeProblems = (s: OeeSettings): string[] => {
    const problems: string[] = [];
    const production = s.productionStates ?? [];
    if (production.length === 0) problems.push("At least one production state is required.");
    for (const state of s.plannedStopStates ?? []) {
        if (production.includes(state)) problems.push(`"${state}" cannot be both a production state and a planned stop.`);
    }
    if (!((s.idealCycleSeconds ?? 0) > 0)) problems.push("The ideal cycle time must be greater than 0.");
    const total = (s.totalField ?? "").trim();
    const good = (s.goodField ?? "").trim();
    const reject = (s.rejectField ?? "").trim();
    if (!total && !good) problems.push("The field of the total pieces or of the good pieces is required.");
    else if (!total && !reject) problems.push("With only good pieces, the total or the rejected pieces are needed too.");
    const shifts = s.shifts ?? [];
    shifts.forEach((sh) => {
        const m = clockMinutes(sh);
        if (m === null || m >= 24 * 60) problems.push(`Shift start "${sh}" is not a time HH:MM.`);
    });
    if (new Set(shifts).size !== shifts.length) problems.push("Shift starts are repeated.");
    for (const br of s.breaks ?? []) {
        const [from, to] = br.split("-");
        const a = from === undefined ? null : clockMinutes(from);
        const b = to === undefined ? null : clockMinutes(to);
        if (a === null || b === null || b <= a) problems.push(`Break "${br}" is not a range HH:MM-HH:MM within a day.`);
    }
    for (const day of s.holidays ?? []) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) problems.push(`Holiday "${day}" is not a date YYYY-MM-DD.`);
    }
    if ((s.summaryEveryMinutes ?? 0) < 0) problems.push("The summary interval cannot be negative.");
    return problems;
};

// ---- Degradation ----

export interface DegradationSettings {
    field?: string;
    bucket?: "hour" | "day";
    windowDays?: number;
    model?: "linear" | "exponential";
    threshold?: number | string;
    direction?: "rising" | "falling";
    baseline?: number | string;
    minPoints?: number;
    historyTopicRef?: string;
    historyField?: string;
    keyPath?: string;
    timePath?: string;
    timezone?: string;
}

export const degradationProblems = (s: DegradationSettings): string[] => {
    const problems: string[] = [];
    const threshold = text(s.threshold) === "" ? NaN : Number(s.threshold);
    if (!Number.isFinite(threshold)) problems.push("The failure threshold is required.");
    if (!((s.windowDays ?? 30) > 0)) problems.push("The trend window must be greater than 0 days.");
    const minPoints = s.minPoints ?? 10;
    if (minPoints < 3) problems.push("At least 3 points are needed for a trend.");
    const bucketDays = (s.bucket ?? "hour") === "day" ? 1 : 1 / 24;
    if ((s.windowDays ?? 30) / bucketDays < minPoints) problems.push("The trend window holds fewer buckets than the minimum points.");
    if ((s.model ?? "linear") === "exponential" && Number.isFinite(threshold) && threshold <= 0)
        problems.push("The exponential model needs a threshold greater than 0.");
    if (text(s.baseline) !== "" && Number(s.baseline) === threshold) problems.push("The baseline cannot be the threshold.");
    if (text(s.baseline) !== "" && !Number.isFinite(Number(s.baseline))) problems.push("The baseline must be a number.");
    return problems;
};

// ---- FEM Runner ----

// windHeightsOf reads the heights of a wind ("10, 50"), or null when they are not from 1 to 1000 m, growing, 8 at most
export const windHeightsOf = (text: string): number[] | null => {
    const parts = text.split(/[\s,;]+/).filter((p) => p !== "");
    const heights = parts.map(Number);
    if (heights.length === 0 || heights.length > 8) return null;
    for (let k = 0; k < heights.length; k++) {
        const h = heights[k];
        if (!(h >= 1 && h <= 1000) || (k > 0 && h <= heights[k - 1])) return null;
    }
    return heights;
};

// cfdHeightsOf reads the heights of a wind around buildings ("1.75, 10"), or null when they are not from 0 to 500 m,
// growing, 8 at most
export const cfdHeightsOf = (text: string): number[] | null => {
    const parts = text.split(/[\s,;]+/).filter((p) => p !== "");
    const heights = parts.map(Number);
    if (heights.length === 0 || heights.length > 8) return null;
    for (let k = 0; k < heights.length; k++) {
        const h = heights[k];
        if (!(h > 0 && h <= 500) || (k > 0 && h <= heights[k - 1])) return null;
    }
    return heights;
};

export interface FemRunnerSettings {
    // the type of the job, when payload.fem_runner_type does not say it
    kind?: "viewer" | "solve" | "parametric" | "reduced" | "flood" | "wind" | "cfd_wind";
    slide?: string;
    fem?: string;
    // a flood (images/pipelines/nodes/femRunnerFlood.go): the terrain, a geo set of the slide, the name of the geo sets
    // of the results, and what the messages do not say
    terrainSet?: string;
    terrainVariable?: string;
    floodSet?: string;
    manning?: number;
    durationHours?: number;
    outputMinutes?: number;
    edges?: "free" | "closed";
    // a wind (images/pipelines/nodes/femRunnerWind.go): the same terrain, the name of the geo set of the results, the
    // roughness length z0 (m), the heights above the ground ("10, 50"), the layers of the mesh, the vertical weight and
    // the hours of a forecast
    windSet?: string;
    roughness?: number;
    windHeights?: string;
    layers?: number;
    verticalWeight?: number;
    windHours?: number;
    // a wind around buildings (images/pipelines/nodes/femRunnerCfd.go, docs/cfd_viento.md): where the buildings come
    // from (a GeoJSON in the node, OpenStreetMap around the centre, the 3D scene of a slide placed by its origin and
    // bearing), the area of the results (its centre, half side and cells), the directions, heights, roughness, the
    // cells on the buildings, the most cells of a case, the iterations, the geo set and the hours of a forecast
    cfdSource?: "geojson" | "osm" | "scene";
    cfdGeojson?: string;
    cfdOsmRadius?: number;
    // the buildings of OpenStreetMap without a height take that of the floors of the Spanish Catastro, and
    // the buildings that it lacks are added
    cfdCatastro?: boolean;
    // the slide whose 3D model is the geometry that is calculated (empty: it is not drawn)
    cfdModelSlide?: string;
    cfdSceneSlide?: string;
    cfdSceneLon?: number;
    cfdSceneLat?: number;
    cfdSceneBearing?: number;
    cfdScenes?: string;
    cfdTerrainSet?: string;
    cfdTerrainVariable?: string;
    cfdLon?: number;
    cfdLat?: number;
    cfdRadius?: number;
    cfdResolution?: number;
    cfdDirections?: number;
    cfdHeights?: string;
    cfdRoughness?: number;
    cfdGroundRoughness?: number;
    cfdCellSize?: number;
    cfdMaxCells?: number;
    cfdIterations?: number;
    // steady (RANS), or les: transient, some hours for each direction, with the turbulence of the wind that arrives, its
    // rms along, across and vertical by the mean speed at 10 m ("0.2, 0.15, 0.12"; empty: that of the roughness)
    cfdMethod?: "steady" | "les";
    cfdInletTurbulence?: string;
    // only these of the directions ("270, 300"; empty: all of them)
    cfdOnly?: string;
    cfdSet?: string;
    cfdHours?: number;
    // the comfort of the pedestrians (payload.cfd.comfort; femRunnerCfdComfort.go): the criteria, the years of ERA5,
    // the roughness length of the ground of its winds and the geo set of the classes
    cfdComfortCriteria?: "lawson" | "nen8100";
    cfdComfortYears?: number;
    cfdComfortRoughness?: number;
    cfdComfortSet?: string;
    // the buildings whose pressures are kept (names or OSM ids, separated by commas; empty: the one at the centre)
    cfdLoadBuildings?: string;
    // the loads of those pressures on the model of a job viewer or solve (femRunnerCfdLoads.go)
    cfdLoads?: boolean;
    cfdLoadLon?: number;
    cfdLoadLat?: number;
    cfdLoadBearing?: number;
    cfdLoadZ?: number;
    cfdLoadGust?: number;
    cfdLoadInternal?: number;
    cfdLoadElements?: string;
    cfdLoadKey?: string;
    cfdLoadScene?: string;
    maxSeconds?: number;
    onNew?: "cancel" | "queue" | "skip";
    progress?: boolean;
    // where the model comes from: payload.model, the FEM JSON written in the node (its FEM JSON tab), or a FEM model of the twin
    modelSource?: "message" | "node" | "twin";
    twinModel?: string;
    twinVersion?: number; // 0: the latest without errors
    // of each parameter: JSON, or the field of a topic ({{dev2pdb_1.speed|0}})
    twinParameters?: Record<string, string>;
    // the name of the FEM model of the twin where the model that is sent is kept ("": nowhere)
    keepModel?: string;
    femJson?: string;
    minInterval?: number;
    onlyOnChange?: boolean;
}

// whether the model that the node sends is kept in the tab FEM Models
export const keepsModel = (s: FemRunnerSettings): boolean =>
    (s.keepModel ?? "").trim() !== "" && s.modelSource !== "twin" && ["viewer", "solve"].includes(s.kind ?? "viewer");

export const FEM_JSON_EXAMPLE = `{
    "problem": "structural",
    "mesh": { "brick": { "lx": 0.2, "ly": 0.2, "lz": 2, "nx": 2, "ny": 2, "nz": 10, "elemType": "HEXA8" } },
    "materials": { "steel": { "E": 2.1e11, "nu": 0.3, "rho": 7850 } },
    "properties": [{ "elements": "all", "material": "steel" }],
    "supports": [{ "nodes": "bottom", "fix": "fixed" }],
    "loads": [{ "nodes": "top", "fx": "{{dev2pdb_1.force|1000}}" }],
    "analysis": { "type": "static" }
}`;

// A placeholder of a FEM JSON: {{<source><path>|<default>}} (images/pipelines/nodes/femRunnerTemplate.go)
export interface FemPlaceholder {
    text: string;
    source: string;
    path: string;
    hasDefault: boolean;
    defaultValue?: unknown;
}

const FEM_SOURCE = /^[A-Za-z][A-Za-z0-9_]*$/;

export const parseFemPlaceholders = (template: string): { placeholders: FemPlaceholder[]; error?: string } => {
    const placeholders: FemPlaceholder[] = [];
    let rest = template;
    for (;;) {
        const start = rest.indexOf("{{");
        if (start < 0) return { placeholders };
        const end = rest.indexOf("}}", start + 2);
        if (end < 0) return { placeholders, error: "A {{ without its }}." };
        const text = rest.slice(start + 2, end);
        const bar = text.indexOf("|");
        const spec = (bar >= 0 ? text.slice(0, bar) : text).trim();
        const cut = spec.search(/[./]/);
        const source = cut >= 0 ? spec.slice(0, cut) : spec;
        const path = cut >= 0 ? spec.slice(cut) : "";
        if (!FEM_SOURCE.test(source))
            return {
                placeholders,
                error: `{{${text}}}: it must start with payload or a topic reference of the digital twin.`,
            };
        if (
            path.startsWith(".") &&
            path
                .slice(1)
                .split(".")
                .some((level) => level === "")
        )
            return {
                placeholders,
                error: `{{${text}}}: an empty level in the path.`,
            };
        let defaultValue: unknown;
        if (bar >= 0) {
            const raw = text.slice(bar + 1).trim();
            try {
                defaultValue = JSON.parse(raw);
            } catch {
                defaultValue = raw;
            }
        }
        placeholders.push({
            text,
            source,
            path,
            hasDefault: bar >= 0,
            defaultValue,
        });
        rest = rest.slice(end + 2);
    }
};

// femJsonProblems: what is wrong in a FEM JSON, as the node will see it when it starts. topicRefs: those of the twin.
export const femJsonProblems = (template: string, topicRefs: string[]): string[] => {
    if (template.trim() === "") return ["The FEM JSON is empty: write the model in its tab."];
    const { placeholders, error } = parseFemPlaceholders(template);
    if (error) return [error];
    const problems: string[] = [];
    for (const p of placeholders)
        if (p.source !== "payload" && !topicRefs.includes(p.source))
            problems.push(`{{${p.text}}}: ${p.source} is not a topic reference of the digital twin.`);
    // any value will do to see that it is JSON: each placeholder becomes 0 (the whole of a text: 0 without its quotes)
    const probe = template.replace(/"\{\{[^}]*\}\}"/g, "0").replace(/\{\{[^}]*\}\}/g, "0");
    try {
        const value = JSON.parse(probe);
        if (value === null || typeof value !== "object" || Array.isArray(value)) problems.push("The FEM JSON must be a JSON object: a FEM model.");
    } catch (e) {
        problems.push("The FEM JSON is not JSON: " + (e instanceof Error ? e.message : String(e)));
    }
    return problems;
};

// what is wrong in the value of a parameter of a FEM model of the twin
export const twinParameterProblem = (name: string, text: string, topicRefs: string[]): string => {
    const problem = femJsonProblems(`{"v": ${text}}`, topicRefs)[0] ?? "";
    return problem.startsWith("The FEM JSON") ? `${name}: write a number, several ([10, 20]) or the field of a topic ({{dev2pdb_1.speed|0}}).` : problem;
};

export const FEM_RUNNER_NUM_OUTPUTS = 3;

// ---- FEM Results ----

export type FemStatistic = "max" | "min" | "abs" | "series";
export const FEM_STATISTICS: { value: FemStatistic; label: string }[] = [
    { value: "max", label: "the highest" },
    { value: "min", label: "the lowest" },
    { value: "abs", label: "the largest, without sign" },
    { value: "series", label: "its history (transient)" },
];
export const FEM_CHECKS = ["<", "<=", ">", ">="];

// the results that a calculation may have, as its report names them (fem_go_lib, FORMAT.md 7.9)
export const FEM_RESULT_FIELDS: { value: string; label: string }[] = [
    { value: "ux", label: "displacement along x" },
    { value: "uy", label: "displacement along y" },
    { value: "uz", label: "displacement along z" },
    { value: "vonMises", label: "von Mises stress, of solids and shells" },
    { value: "N", label: "axial force of the bars" },
    { value: "Vy", label: "shear of the bars" },
    { value: "Vz", label: "shear of the bars" },
    { value: "T", label: "torsion of the bars; temperature in a thermal model" },
    { value: "My", label: "bending moment of the bars" },
    { value: "Mz", label: "bending moment of the bars" },
    { value: "shell Mx", label: "moment of the shells, per length" },
    { value: "shell My", label: "moment of the shells, per length" },
    { value: "shell Nx", label: "force of the shells, per length" },
    { value: "shell Ny", label: "force of the shells, per length" },
    { value: "reaction fx", label: "reaction" },
    { value: "reaction fy", label: "reaction" },
    { value: "reaction fz", label: "reaction" },
    { value: "reaction mx", label: "moment of the reactions, of a group" },
    { value: "reaction my", label: "moment of the reactions, of a group" },
    { value: "reaction mz", label: "moment of the reactions, of a group" },
    { value: "contactPressure", label: "pressure of the contact" },
    { value: "plasticStrain", label: "plastic strain" },
];

export interface FemResultValue {
    name: string;
    field: string;
    group?: string;
    statistic?: FemStatistic;
    scale?: number | string;
    check?: string;
    limit?: number | string;
}

export interface FemResultsSettings {
    source?: "message" | "model";
    model?: string;
    version?: number;
    values?: FemResultValue[];
}

export const FEM_RESULTS_NUM_OUTPUTS = 2;

// As pipelines checks them (femResultsLogic.go, parseFemResultsConfig)
export const femResultsProblems = (s: FemResultsSettings): string[] => {
    const problems: string[] = [];
    if (s.source === "model" && !s.model) problems.push("Choose the FEM model of the digital twin (its tab FEM Models).");
    const names = new Set<string>();
    (s.values ?? []).forEach((v, i) => {
        const name = (v.name ?? "").trim();
        const at = name ? `The value ${name}` : `The value ${i + 1}`;
        if (name === "" || name.includes(".")) problems.push(`${at} needs a name, without points: it is read in payload.values.`);
        else if (names.has(name)) problems.push(`There are two values with the name ${name}.`);
        names.add(name);
        if ((v.field ?? "").trim() === "") problems.push(`${at} needs its result (uz, vonMises, My…).`);
        const scale = `${v.scale ?? 1}`.trim();
        if (scale === "" || !Number.isFinite(Number(scale)) || Number(scale) === 0) problems.push(`${at}: the scale must be a number, not 0.`);
        if (v.check) {
            const limit = `${v.limit ?? ""}`.trim();
            if (v.statistic === "series") problems.push(`${at} is a history: check its greatest value.`);
            else if (limit === "" || !Number.isFinite(Number(limit))) problems.push(`${at} needs the number that it is compared with.`);
        }
    });
    return problems;
};

// The scenes of a wind around buildings, as pipelines reads them (femRunnerCfdTerrain.go, parseCfdScenes): a JSON list
// of {slide, lon, lat, bearing?, z?}
export const cfdScenesProblems = (text: string): { count: number; problems: string[] } => {
    if (text.trim() === "") return { count: 0, problems: [] };
    let list: unknown;
    try {
        list = JSON.parse(text);
    } catch {
        return { count: 0, problems: ["The scenes are not JSON: a list of {slide, lon, lat, bearing, z}."] };
    }
    if (!Array.isArray(list)) return { count: 0, problems: ["The scenes are a list of {slide, lon, lat, bearing, z}."] };
    const problems: string[] = [];
    if (list.length > 20) problems.push("At most 20 scenes.");
    list.forEach((item: unknown, k: number) => {
        const scene = (item ?? {}) as Record<string, unknown>;
        const unknown = Object.keys(scene).filter((key) => !["slide", "lon", "lat", "bearing", "z"].includes(key));
        if (typeof item !== "object" || Array.isArray(item)) problems.push(`The scene ${k + 1} is {slide, lon, lat, bearing, z}.`);
        else if (unknown.length > 0) problems.push(`The scene ${k + 1}: ${unknown.join(", ")} is not known (slide, lon, lat, bearing, z).`);
        else if (typeof scene.slide !== "string" || scene.slide.trim() === "" || typeof scene.lon !== "number" || typeof scene.lat !== "number")
            problems.push(`The scene ${k + 1} needs its slide, lon and lat.`);
        else if (!(scene.lon >= -180 && scene.lon <= 180 && scene.lat >= -85 && scene.lat <= 85))
            problems.push(`The origin of the scene ${k + 1} is a longitude and a latitude.`);
        else if (scene.bearing != null && typeof scene.bearing !== "number") problems.push(`The bearing of the scene ${k + 1} is a number of degrees.`);
        else if (scene.z != null && !(typeof scene.z === "number" && scene.z >= -1000 && scene.z <= 10000))
            problems.push(`The elevation of the origin of the scene ${k + 1} is from −1000 to 10 000 m.`);
    });
    return { count: list.length, problems };
};

// the slides whose 3D scenes are buildings of the wind (an empty slide: the node's)
const cfdSceneSlides = (s: FemRunnerSettings): string[] => {
    const own = (s.slide ?? "").trim();
    let list: unknown = [];
    try {
        list = JSON.parse((s.cfdScenes ?? "").trim() || "[]");
    } catch {
        // cfdScenesProblems says it
    }
    const slides = (Array.isArray(list) ? list : []).map((x) => String((x as { slide?: unknown } | null)?.slide ?? "").trim() || own);
    if (slides.length === 0 && s.cfdSource === "scene") slides.push((s.cfdSceneSlide ?? "").trim() || own);
    return slides;
};

// The checks of a wind around buildings, as pipelines makes them (femRunnerCfd.go, cfdConfig.check)
const cfdWindProblems = (s: FemRunnerSettings, fem: string): string[] => {
    const problems: string[] = [];
    if ((s.slide ?? "").trim() === "" || (s.slide ?? "").includes(":"))
        problems.push("A wind around buildings needs the slide: its results go there.");
    if (fem !== "") problems.push("A wind around buildings leaves a geo set, not a FEM model: leave the FEM model empty.");
    const source = s.cfdSource ?? "osm";
    const geojson = (s.cfdGeojson ?? "").trim();
    if (source === "geojson" && geojson === "") problems.push("Write the GeoJSON of the buildings, or take them from OpenStreetMap or the scene.");
    if (geojson !== "") {
        try {
            JSON.parse(geojson);
        } catch {
            problems.push("The GeoJSON of the buildings is not JSON.");
        }
    }
    const loadBuildings = (s.cfdLoadBuildings ?? "").split(",").filter((b) => b.trim() !== "");
    if (loadBuildings.length > 100) problems.push("The pressures are kept on 100 buildings at most.");
    const radiusOsm = s.cfdOsmRadius ?? 300;
    if (source === "osm" && !(radiusOsm >= 20 && radiusOsm <= 2000)) problems.push("The buildings of OpenStreetMap are taken from 20 to 2000 m around the centre.");
    const scenes = cfdScenesProblems(s.cfdScenes ?? "");
    problems.push(...scenes.problems);
    const modelSlide = (s.cfdModelSlide ?? "").trim();
    if (modelSlide.includes(":")) problems.push("The slide of the calculation model is a slide, not a frame.");
    if (modelSlide !== "" && cfdSceneSlides(s).includes(modelSlide))
        problems.push("The slide of the calculation model has a scene of the buildings, which the model would replace: take another slide.");
    if (source === "scene" && scenes.count === 0) {
        const lon = s.cfdSceneLon ?? 0;
        const lat = s.cfdSceneLat ?? 0;
        if (!(lon >= -180 && lon <= 180 && lat >= -85 && lat <= 85) || (lon === 0 && lat === 0))
            problems.push("Say where the origin of the scene is: its longitude and latitude.");
    }
    const terrainSet = (s.cfdTerrainSet ?? "").trim();
    if (terrainSet !== "" && !/^[A-Za-z0-9_-]{1,40}$/.test(terrainSet)) problems.push("The terrain is the name of a geo set of the slide.");
    if (terrainSet !== "" && (s.cfdTerrainVariable ?? "elevation").trim() === "") problems.push("Say the variable of the terrain's elevation.");
    const lon = s.cfdLon ?? 0;
    const lat = s.cfdLat ?? 0;
    if (!(lon >= -180 && lon <= 180 && lat >= -85 && lat <= 85)) problems.push("The centre of the area is a longitude and a latitude.");
    const radius = s.cfdRadius ?? 200;
    const cell = s.cfdResolution ?? 5;
    if (!(radius >= 10 && radius <= 5000)) problems.push("The half side of the area is from 10 to 5000 m.");
    if (!(cell >= 0.5 && cell <= 100)) problems.push("The cells of the results are from 0.5 to 100 m.");
    else if (Math.ceil((2 * radius) / cell) ** 2 > 1_000_000) problems.push("The area has more than a million cells: larger cells or a smaller area.");
    const directions = s.cfdDirections ?? 12;
    if (!(Number.isInteger(directions) && directions >= 1 && directions <= 36)) problems.push("From 1 to 36 directions of the wind.");
    const only = (s.cfdOnly ?? "").split(",").filter((x) => x.trim() !== "").map(Number);
    const ofTheCases = (x: number) => Math.abs((x * directions) / 360 - Math.round((x * directions) / 360)) < 1e-6 && x >= 0 && x < 360;
    if (!only.every(ofTheCases) || new Set(only).size !== only.length)
        problems.push(`Only these directions: some of those of the node, each once (every ${Math.round(3600 / directions) / 10}° from the north).`);
    if (cfdHeightsOf(s.cfdHeights ?? "1.75, 10") === null) problems.push("The heights of the wind are from 0 to 500 m above the ground, growing, 8 at most (\"1.75, 10\").");
    const z0 = s.cfdRoughness ?? 0.3;
    if (!(z0 > 0 && z0 <= 5)) problems.push("The roughness length z0 of the ground around is from 0 to 5 m (0.03 open land, 0.3 suburbs, 1 a city).");
    const groundZ0 = s.cfdGroundRoughness ?? 0;
    if (!(groundZ0 >= 0 && groundZ0 <= 5)) problems.push("The roughness length z0 of the ground between the buildings is from 0 to 5 m (0: that of the ground around; 0.01 to 0.05 streets and yards).");
    const size = s.cfdCellSize ?? 1;
    if (!(size >= 0.1 && size <= 50)) problems.push("The cells on the buildings are from 0.1 to 50 m.");
    const maxCells = s.cfdMaxCells ?? 10_000_000;
    if (!(Number.isInteger(maxCells) && maxCells >= 10_000 && maxCells <= 10_000_000)) problems.push("A case has from 10 000 to 10 million cells.");
    const method = s.cfdMethod ?? "steady";
    if (!["steady", "les"].includes(method)) problems.push("The method is steady or les.");
    if (method === "les") {
        const turbulence = (s.cfdInletTurbulence ?? "").trim();
        const rms = turbulence.split(",").map((x) => (x.trim() === "" ? NaN : Number(x)));
        if (turbulence !== "" && !(rms.length === 3 && rms.every((x) => x > 0 && x <= 1)))
            problems.push("The turbulence of the wind that arrives is three numbers over 0 and up to 1 (0.2, 0.15, 0.12).");
    }
    const iterations = s.cfdIterations ?? 1500;
    if (!(Number.isInteger(iterations) && iterations >= 10 && iterations <= 20_000)) problems.push("From 10 to 20 000 iterations.");
    if (!/^[A-Za-z0-9_-]{1,36}$/.test(s.cfdSet ?? "cfd_wind")) problems.push("The name of the geo set of the wind has letters, digits, _ and - (36 at most).");
    const hours = s.cfdHours ?? 48;
    if (!(hours >= 1 && hours <= 384)) problems.push("The hours of a forecast are from 1 to 384.");
    if (!["lawson", "nen8100"].includes(s.cfdComfortCriteria ?? "lawson")) problems.push("The criteria of comfort are lawson or nen8100.");
    const years = s.cfdComfortYears ?? 10;
    if (!(Number.isInteger(years) && years >= 1 && years <= 30)) problems.push("The climate of the comfort takes from 1 to 30 years of ERA5.");
    const z0c = s.cfdComfortRoughness ?? 0.03;
    if (!(z0c > 0 && z0c <= 5)) problems.push("The roughness length of the ground of ERA5's winds is from 0 to 5 m (0.03 open land).");
    if (!/^[A-Za-z0-9_-]{1,36}$/.test(s.cfdComfortSet ?? "cfd_comfort")) problems.push("The name of the geo set of the comfort has letters, digits, _ and - (36 at most).");
    if ((s.modelSource ?? "message") === "node") problems.push("A wind around buildings takes its winds from the message: the model is not a FEM JSON.");
    return problems;
};

// The checks of the loads of the wind of OpenFOAM, as pipelines makes them (femRunnerCfdLoads.go, parseCfdLoadConfig)
const cfdLoadProblems = (s: FemRunnerSettings): string[] => {
    const problems: string[] = [];
    const lon = s.cfdLoadLon ?? 0;
    const lat = s.cfdLoadLat ?? 0;
    if (!(lon >= -180 && lon <= 180 && lat >= -85 && lat <= 85) || (lon === 0 && lat === 0))
        problems.push("The loads of the wind need the origin of the model: its longitude and latitude.");
    const gust = s.cfdLoadGust ?? 1;
    if (!(gust > 0 && gust <= 5)) problems.push("The gust factor of the loads is from 0 to 5.");
    if (!(Math.abs(s.cfdLoadInternal ?? 0) <= 2)) problems.push("The Cp inside the building is from -2 to 2.");
    const key = (s.cfdLoadKey ?? "").trim();
    if (key !== "" && !/^[0-9a-f]{16}$/.test(key)) problems.push("The key of the cases is 16 hexadecimal characters (empty: the newest).");
    const scene = (s.cfdLoadScene ?? "").trim();
    if (scene !== "" && !/^[A-Za-z0-9_-]{1,40}(:[A-Za-z0-9_-]{1,40})?$/.test(scene)) problems.push("The scene of the model is the id of a slide.");
    const elements = (s.cfdLoadElements ?? "").trim();
    if (elements !== "" && /^[[{0-9]/.test(elements)) {
        try {
            JSON.parse(elements);
        } catch {
            problems.push("The elements of the loads are a set or a selector in JSON.");
        }
    }
    return problems;
};

export const femRunnerProblems = (s: FemRunnerSettings): string[] => {
    const problems: string[] = [];
    const fem = (s.fem ?? "").trim();
    if (fem !== "" && !/^[A-Za-z0-9_-]{1,40}$/.test(fem)) problems.push("The FEM model name has letters, digits, _ and - (40 at most).");
    if (fem !== "" && (s.slide ?? "").trim() === "") problems.push("A FEM model name needs the slide.");
    if ((s.maxSeconds ?? 0) < 0) problems.push("The maximum time cannot be negative.");
    if ((s.kind ?? "viewer") === "solve" && (s.slide ?? "").trim() !== "")
        problems.push("The results of solve are numbers (output 2): they do not go to a slide.");
    if (s.kind === "flood") {
        const geoName = /^[A-Za-z0-9_-]{1,40}$/;
        if ((s.slide ?? "").trim() === "" || (s.slide ?? "").includes(":"))
            problems.push("A flood needs the slide: its terrain is a geo set there, and its results go there.");
        if (fem !== "") problems.push("A flood leaves geo sets, not a FEM model: leave the FEM model empty.");
        if (!geoName.test(s.terrainSet ?? "terrain")) problems.push("The terrain is the name of a geo set of the slide.");
        if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(s.terrainVariable ?? "elevation")) problems.push("The variable of the terrain has letters, digits and _.");
        if (!/^[A-Za-z0-9_-]{1,36}$/.test(s.floodSet ?? "flood")) problems.push("The name of the geo sets of the flood has letters, digits, _ and - (36 at most).");
        const manning = s.manning ?? 0.04;
        if (!(manning > 0 && manning < 1)) problems.push("Manning's n is from 0 to 1 (0.03 a field, 0.05 a wood, 0.015 a street).");
        const hours = s.durationHours ?? 6;
        if (!(hours > 0 && hours <= 720)) problems.push("The flood lasts from a moment to 30 days.");
        if (!((s.outputMinutes ?? 30) >= 1)) problems.push("A state is kept every minute at least.");
        if ((s.modelSource ?? "message") === "node") problems.push("A flood takes its water from the message: the model is not a FEM JSON.");
    }
    if (s.kind === "wind") {
        if ((s.slide ?? "").trim() === "" || (s.slide ?? "").includes(":"))
            problems.push("A wind needs the slide: its terrain is a geo set there, and its results go there.");
        if (fem !== "") problems.push("A wind leaves a geo set, not a FEM model: leave the FEM model empty.");
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(s.terrainSet ?? "terrain")) problems.push("The terrain is the name of a geo set of the slide.");
        if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(s.terrainVariable ?? "elevation")) problems.push("The variable of the terrain has letters, digits and _.");
        if (!/^[A-Za-z0-9_-]{1,36}$/.test(s.windSet ?? "wind")) problems.push("The name of the geo set of the wind has letters, digits, _ and - (36 at most).");
        const z0 = s.roughness ?? 0.1;
        if (!(z0 > 0 && z0 <= 3)) problems.push("The roughness length z0 is from 0 to 3 m (0.03 open land, 0.1 crops, 0.5 town, 1 forest).");
        const heights = windHeightsOf(s.windHeights ?? "10");
        if (heights === null) problems.push("The heights of the wind are from 1 to 1000 m above the ground, growing, 8 at most (\"10, 50\").");
        const layers = s.layers ?? 20;
        if (!(Number.isInteger(layers) && layers >= 4 && layers <= 60)) problems.push("The mesh of the wind has from 4 to 60 layers.");
        const weight = s.verticalWeight ?? 1;
        if (!(weight >= 0.1 && weight <= 10)) problems.push("The vertical weight is from 0.1 to 10 (1: neutral).");
        const hours = s.windHours ?? 48;
        if (!(hours >= 1 && hours <= 384)) problems.push("The hours of a forecast are from 1 to 384.");
        if ((s.modelSource ?? "message") === "node") problems.push("A wind takes its winds from the message: the model is not a FEM JSON.");
    }
    if (s.kind === "cfd_wind") problems.push(...cfdWindProblems(s, fem));
    if (s.cfdLoads && ["viewer", "solve"].includes(s.kind ?? "viewer")) problems.push(...cfdLoadProblems(s));
    if ((s.modelSource ?? "message") === "node") {
        if (s.kind === "parametric" || s.kind === "reduced") problems.push("A FEM JSON in the node is a model: the type must be viewer or solve.");
        if ((s.femJson ?? "").trim() === "") problems.push("Write the model in the FEM JSON tab.");
    }
    if (s.modelSource === "twin" && ["viewer", "solve", "parametric", "reduced"].includes(s.kind ?? "viewer")) {
        if (s.kind === "parametric" || s.kind === "reduced") problems.push("With a FEM model of the twin the type is viewer or solve: several values of a parameter make a study.");
        if ((s.twinModel ?? "") === "") problems.push("Choose the FEM model of the twin.");
    }
    if (keepsModel(s) && !/^[A-Za-z0-9_-]{1,40}$/.test((s.keepModel ?? "").trim())) problems.push("Keep as FEM model is a name: letters, digits, _ and - (40 at most).");
    if ((s.minInterval ?? 0) < 0) problems.push("The minimum interval cannot be negative.");
    return problems;
};

// ---- Weather ----

// the variables the Weather node asks Open-Meteo for (pipelines nodes/weatherLogic.go)
export const WEATHER_VARIABLES: { name: string; label: string }[] = [
    { name: "temperature_2m", label: "Temperature (°C)" },
    { name: "apparent_temperature", label: "Apparent temperature (°C)" },
    { name: "dew_point_2m", label: "Dew point (°C)" },
    { name: "relative_humidity_2m", label: "Relative humidity (%)" },
    { name: "precipitation", label: "Precipitation (mm/h)" },
    { name: "rain", label: "Rain (mm/h)" },
    { name: "snowfall", label: "Snowfall (cm/h)" },
    { name: "precipitation_probability", label: "Probability of precipitation (%)" },
    { name: "cloud_cover", label: "Cloud cover (%)" },
    { name: "pressure_msl", label: "Pressure at sea level (hPa)" },
    { name: "shortwave_radiation", label: "Solar radiation (W/m²)" },
    { name: "wind_10m", label: "Wind at 10 m (vector, m/s)" },
    { name: "wind_100m", label: "Wind at 100 m (vector, m/s)" },
    { name: "wind_gusts_10m", label: "Gusts at 10 m (m/s)" },
];

// the variables of the stations of AEMET (pipelines nodes/weatherAemet.go)
export const AEMET_VARIABLES: { name: string; label: string }[] = [
    { name: "temperature_2m", label: "Temperature (°C)" },
    { name: "dew_point_2m", label: "Dew point (°C)" },
    { name: "relative_humidity_2m", label: "Relative humidity (%)" },
    { name: "precipitation", label: "Precipitation of the hour (mm)" },
    { name: "pressure", label: "Pressure at the station (hPa)" },
    { name: "pressure_msl", label: "Pressure at sea level (hPa)" },
    { name: "wind_10m", label: "Wind (vector, m/s)" },
    { name: "wind_gusts_10m", label: "Gust of the hour (m/s)" },
    { name: "snow_depth", label: "Snow depth (cm)" },
];

// the variables of the open data of ECMWF (pipelines nodes/weatherEcmwf.go): every 3 hours, the accumulated ones in
// the 3 (or 6) hours before
export const ECMWF_VARIABLES: { name: string; label: string }[] = [
    { name: "temperature_2m", label: "Temperature (°C)" },
    { name: "dew_point_2m", label: "Dew point (°C)" },
    { name: "relative_humidity_2m", label: "Relative humidity (%)" },
    { name: "precipitation", label: "Precipitation of the step (mm)" },
    { name: "snowfall", label: "Snowfall of the step (cm)" },
    { name: "cloud_cover", label: "Cloud cover (%)" },
    { name: "pressure_msl", label: "Pressure at sea level (hPa)" },
    { name: "shortwave_radiation", label: "Solar radiation, mean of the step (W/m²)" },
    { name: "wind_10m", label: "Wind at 10 m (vector, m/s)" },
    { name: "wind_100m", label: "Wind at 100 m (vector, m/s)" },
    { name: "wind_gusts_10m", label: "Gusts at 10 m, max of the step (m/s)" },
];

export const WEATHER_SOURCES: { name: string; label: string }[] = [
    { name: "open-meteo", label: "Forecast of Open-Meteo" },
    { name: "ecmwf-opendata", label: "Forecast of ECMWF, open data (GRIB)" },
    { name: "era5", label: "Reanalysis ERA5 of Copernicus (past, GRIB)" },
    { name: "glofas", label: "River discharge of GloFAS (forecast, return periods)" },
    { name: "aemet-observation", label: "Observation of the AEMET stations (Spain)" },
    { name: "aemet-warnings", label: "Warnings of AEMET (Spain)" },
];

// the areas of the warnings of AEMET
export const AEMET_AREAS: { code: string; label: string }[] = [
    { code: "esp", label: "Spain" },
    { code: "61", label: "Andalucía" },
    { code: "62", label: "Aragón" },
    { code: "63", label: "Asturias" },
    { code: "64", label: "Illes Balears" },
    { code: "65", label: "Canarias" },
    { code: "66", label: "Cantabria" },
    { code: "67", label: "Castilla y León" },
    { code: "68", label: "Castilla-La Mancha" },
    { code: "69", label: "Cataluña" },
    { code: "70", label: "Extremadura" },
    { code: "71", label: "Galicia" },
    { code: "72", label: "Madrid" },
    { code: "73", label: "Murcia" },
    { code: "74", label: "Navarra" },
    { code: "75", label: "País Vasco" },
    { code: "76", label: "La Rioja" },
    { code: "77", label: "Comunitat Valenciana" },
    { code: "78", label: "Ceuta" },
    { code: "79", label: "Melilla" },
];

export const weatherVariablesOf = (source: string | undefined) =>
    source === "aemet-observation"
        ? AEMET_VARIABLES
        : source === "ecmwf-opendata"
          ? ECMWF_VARIABLES
          : source === "era5"
            ? ERA5_VARIABLES
            : WEATHER_VARIABLES;

// those of ERA5: hourly, the accumulated ones in the hour before
export const ERA5_VARIABLES = ECMWF_VARIABLES.map((v) => ({ ...v, label: v.label.replace("of the step", "of the hour") }));

// some models of Open-Meteo (any of its names is taken)
export const WEATHER_MODELS: { name: string; label: string }[] = [
    { name: "best_match", label: "Best match (the best models for the place)" },
    { name: "ecmwf_ifs025", label: "ECMWF IFS 0.25° (global)" },
    { name: "ecmwf_aifs025_single", label: "ECMWF AIFS 0.25° (global, AI)" },
    { name: "icon_seamless", label: "DWD ICON seamless" },
    { name: "icon_d2", label: "DWD ICON-D2 2 km (central Europe)" },
    { name: "icon_eu", label: "DWD ICON-EU 7 km (Europe)" },
    { name: "meteofrance_seamless", label: "Météo-France seamless (AROME, ARPEGE)" },
    { name: "meteofrance_arome_france_hd", label: "Météo-France AROME HD 1.5 km (France)" },
    { name: "gfs_seamless", label: "NOAA GFS seamless (global)" },
    { name: "ukmo_seamless", label: "UK Met Office seamless" },
];

export interface WeatherSettings {
    source?: string;
    area?: string;
    model?: string;
    variables?: string[];
    center?: "asset" | "point";
    lon?: number;
    lat?: number;
    radiusKm?: number;
    cells?: number;
    hours?: number;
    pastHours?: number;
    everyMinutes?: number;
    slide?: string;
    set?: string;
    // GloFAS: the days of the forecast and before today
    forecastDays?: number;
    pastDays?: number;
    // ERA5: its days (yyyy-mm-dd) and every how many hours
    from?: string;
    to?: string;
    stepHours?: number;
}

const ERA5_DAY = /^\d{4}-\d{2}-\d{2}$/;

// the period of ERA5: both dates or none (the last hours up to 5 days ago), at most 31 days
export const era5Problems = (s: WeatherSettings): string[] => {
    const problems: string[] = [];
    if (![1, 2, 3, 6, 12, 24].includes(s.stepHours ?? 1)) problems.push("The step of ERA5 is 1, 2, 3, 6, 12 or 24 hours.");
    const from = (s.from ?? "").trim();
    const to = (s.to ?? "").trim();
    if (!from && !to) {
        if ((s.pastHours ?? 0) > 31 * 24) problems.push("ERA5 asks for 31 days at most.");
        return problems;
    }
    if (!ERA5_DAY.test(from) || !ERA5_DAY.test(to)) return [...problems, "The dates of ERA5 are yyyy-mm-dd, both (or none)."];
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0) || from < "1940") problems.push("The dates of ERA5 go from 1940, the first before the last.");
    else if (days >= 31) problems.push("ERA5 asks for 31 days at most.");
    return problems;
};

export const weatherProblems = (s: WeatherSettings): string[] => {
    const problems: string[] = [];
    const source = s.source ?? "open-meteo";
    if (!WEATHER_SOURCES.some((w) => w.name === source)) problems.push("The source is not one of the node.");
    if (source === "aemet-warnings" && !AEMET_AREAS.some((a) => a.code === (s.area ?? "esp"))) problems.push("The area is not one of AEMET.");
    if (!/^[a-z0-9_]{1,40}$/.test(s.model ?? "best_match")) problems.push("The model is a name of Open-Meteo (best_match, icon_d2…).");
    const variables = s.variables ?? [];
    if (source !== "aemet-warnings" && source !== "glofas") {
        if (variables.length === 0) problems.push("Choose at least one variable.");
        const known = weatherVariablesOf(source);
        if (variables.some((v) => !known.some((w) => w.name === v))) problems.push("A variable is not one the source gives.");
    }
    if ((s.center ?? "asset") === "point") {
        if (!Number.isFinite(s.lon) || Math.abs(s.lon!) > 180 || !Number.isFinite(s.lat) || Math.abs(s.lat!) > 85) problems.push("The point needs its longitude and latitude.");
    }
    const radius = s.radiusKm ?? 10;
    if (!(radius >= 0.5 && radius <= 500)) problems.push("The radius is from 0.5 to 500 km.");
    const cells = s.cells ?? 5;
    if (!Number.isInteger(cells) || cells < 1 || cells > 20) problems.push("The grid has from 1 to 20 points a side.");
    const hours = s.hours ?? 48;
    if (!Number.isInteger(hours) || hours < 1 || hours > 384) problems.push("The forecast is of 1 to 384 hours.");
    else if (source === "ecmwf-opendata" && hours > 360) problems.push("The forecast of ECMWF goes to 360 hours.");
    const past = s.pastHours ?? 0;
    if (!Number.isInteger(past) || past < 0 || past > 2208) problems.push("The past is of 0 to 2208 hours (92 days).");
    if (source === "era5") problems.push(...era5Problems(s));
    if (source === "glofas") {
        const days = s.forecastDays ?? 30;
        const past = s.pastDays ?? 7;
        if (!Number.isInteger(days) || days < 1 || days > 210 || !Number.isInteger(past) || past < 0 || past > 92)
            problems.push("The forecast of GloFAS is of 1 to 210 days, and the past of 0 to 92.");
    }
    const every = s.everyMinutes ?? 60;
    if (!(every >= 15 && every <= 10080)) problems.push("It asks every 15 minutes at least, and every week at most.");
    const slide = (s.slide ?? "").trim();
    if (slide !== "" && !/^[A-Za-z0-9_-]{1,40}$/.test(slide)) problems.push("The slide is the id of a slide of the Viewer.");
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(s.set ?? "weather")) problems.push("The name of the set has letters, digits, _ and - (40 at most).");
    return problems;
};

// ---- Sensor field ----

export interface SensorFieldVariable {
    name: string;
    path: string;
    directionPath?: string;
    units?: string;
}

export interface SensorFieldSettings {
    listPath?: string;
    idPath?: string;
    lonPath?: string;
    latPath?: string;
    variables?: SensorFieldVariable[];
    center?: "points" | "asset" | "point";
    lon?: number;
    lat?: number;
    radiusKm?: number;
    cells?: number;
    power?: number;
    influenceKm?: number;
    maxAgeMinutes?: number;
    everyMinutes?: number;
    keepTimes?: number;
    slide?: string;
    set?: string;
}

// ---- Raster ----

export const RASTER_SOURCES: { name: string; label: string; resolution: number }[] = [
    { name: "copernicus-dem", label: "Copernicus DEM GLO-30 (world, 30 m, surface)", resolution: 30 },
    { name: "ign-mdt", label: "MDT of the IGN (Spain, from 5 m, ground)", resolution: 5 },
    { name: "url", label: "A GeoTIFF or COG over https", resolution: 10 },
];

export interface RasterSettings {
    source?: string;
    url?: string;
    center?: "asset" | "point";
    lon?: number;
    lat?: number;
    radiusKm?: number;
    resolutionM?: number;
    variable?: string;
    units?: string;
    attribution?: string;
    atStart?: boolean;
    everyHours?: number;
    slide?: string;
    set?: string;
}

// the checks of pipelines (nodes/rasterLogic.go)
export const rasterProblems = (s: RasterSettings): string[] => {
    const problems: string[] = [];
    const source = s.source ?? "copernicus-dem";
    if (!RASTER_SOURCES.some((r) => r.name === source)) problems.push("The source is not one of the node.");
    if (source === "url" && !/^https:\/\/[^\s/]+\/\S*$/.test((s.url ?? "").trim())) problems.push("The address of the GeoTIFF begins with https://.");
    if ((s.center ?? "asset") === "point" && (!Number.isFinite(s.lon) || Math.abs(s.lon!) > 180 || !Number.isFinite(s.lat) || Math.abs(s.lat!) > 84))
        problems.push("The point needs its longitude and latitude.");
    const radius = s.radiusKm ?? 1;
    const resolution = s.resolutionM ?? RASTER_SOURCES.find((r) => r.name === source)?.resolution ?? 30;
    if (!(radius >= 0.05 && radius <= 100)) problems.push("The radius is from 0.05 to 100 km.");
    if (!(resolution >= 0.5 && resolution <= 5000)) problems.push("The resolution is from 0.5 to 5000 m.");
    else if (Math.round((2 * radius * 1000) / resolution) > 1000) problems.push("The grid would have more than 1000 cells a side: a coarser resolution or a smaller radius.");
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(s.variable ?? "elevation")) problems.push("The variable is a name of letters, digits and _.");
    const every = s.everyHours ?? 0;
    if (!(every === 0 || (every >= 1 && every <= 8760))) problems.push("It reads every hour at least (0: only at the start and with messages).");
    const slide = (s.slide ?? "").trim();
    if (slide !== "" && !/^[A-Za-z0-9_-]{1,40}$/.test(slide)) problems.push("The slide is the id of a slide of the Viewer.");
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(s.set ?? "terrain")) problems.push("The name of the set has letters, digits, _ and - (40 at most).");
    return problems;
};

// the checks of pipelines (nodes/sensorFieldLogic.go)
export const sensorFieldProblems = (s: SensorFieldSettings): string[] => {
    const problems: string[] = [];
    const variables = s.variables ?? [];
    if (variables.length === 0 || variables.length > 8) problems.push("From 1 to 8 variables.");
    const names = new Set<string>();
    variables.forEach((v, i) => {
        const name = (v.name ?? "").trim();
        if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || names.has(name)) problems.push(`Variable ${i + 1}: a name of its own (a letter, then letters, digits and _).`);
        names.add(name);
        if (!(v.path ?? "").trim()) problems.push(`Variable ${i + 1}: the path of its value.`);
        if ((v.units ?? "").length > 20) problems.push(`Variable ${i + 1}: units of 20 characters at most.`);
    });
    if (!(s.lonPath ?? "lon").trim() || !(s.latPath ?? "lat").trim()) problems.push("The paths of the longitude and the latitude are needed.");
    const center = s.center ?? "points";
    if (center === "point" && (!Number.isFinite(s.lon) || Math.abs(s.lon!) > 180 || !Number.isFinite(s.lat) || Math.abs(s.lat!) > 85))
        problems.push("The point needs its longitude and latitude.");
    if (center !== "points" && !((s.radiusKm ?? 5) >= 0.05 && (s.radiusKm ?? 5) <= 500)) problems.push("The radius is from 0.05 to 500 km.");
    const cells = s.cells ?? 40;
    if (!Number.isInteger(cells) || cells < 2 || cells > 100) problems.push("The grid has from 2 to 100 cells a side.");
    const power = s.power ?? 2;
    if (!(power > 0 && power <= 10)) problems.push("The power is from 0 to 10.");
    if (!((s.influenceKm ?? 0) >= 0 && (s.influenceKm ?? 0) <= 1000)) problems.push("The radius of influence is from 0 (all the points) to 1000 km.");
    if (!((s.maxAgeMinutes ?? 60) >= 1 && (s.maxAgeMinutes ?? 60) <= 43200)) problems.push("A point is old after 1 minute to 30 days.");
    if (!((s.everyMinutes ?? 10) >= 1 && (s.everyMinutes ?? 10) <= 10080)) problems.push("A snapshot every minute at least, and every week at most.");
    const keep = s.keepTimes ?? 48;
    if (!Number.isInteger(keep) || keep < 1 || keep > 500) problems.push("It keeps from 1 to 500 snapshots.");
    const slide = (s.slide ?? "").trim();
    if (slide !== "" && !/^[A-Za-z0-9_-]{1,40}$/.test(slide)) problems.push("The slide is the id of a slide of the Viewer.");
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(s.set ?? "sensors")) problems.push("The name of the set has letters, digits, _ and - (40 at most).");
    return problems;
};

// ---- Approval ----

export interface ApprovalSettings {
    channel?: "viewer" | "telegram" | "both";
    title?: string;
    detailField?: string;
    timeoutMinutes?: number;
    chatId?: string;
    timezone?: string;
}

export const APPROVAL_NUM_OUTPUTS = 4;

export const approvalProblems = (s: ApprovalSettings): string[] => {
    const problems: string[] = [];
    const channel = s.channel ?? "viewer";
    if (channel !== "viewer" && !/^-?\d+$/.test((s.chatId ?? "").trim())) problems.push("The Telegram chat id is required (a number).");
    if ((s.timeoutMinutes ?? 60) < 0) problems.push("The timeout cannot be negative.");
    return problems;
};

// ---- Anomaly ----

export interface AnomalySettings {
    field?: string;
    method?: "zscore" | "ewma" | "iqr";
    window?: number;
    threshold?: number;
    lambda?: number;
    warmup?: number;
    adapt?: number;
    learnAnomalies?: boolean;
    resultField?: string;
    anomaliesOutput?: boolean;
    keyPath?: string;
}

export const ANOMALY_MAX_WINDOW = 5000;

export const anomalyNumOutputs = (s: AnomalySettings) => (s.anomaliesOutput ? 2 : 1);

export const anomalyProblems = (s: AnomalySettings): string[] => {
    const problems: string[] = [];
    const method = s.method ?? "zscore";
    if (method !== "ewma") {
        const w = s.window || 100;
        if (w < 4 || w > ANOMALY_MAX_WINDOW) problems.push(`The window must have 4 to ${ANOMALY_MAX_WINDOW} samples.`);
        if ((s.warmup || 0) > w) problems.push("The warm-up cannot be longer than the window.");
    } else if (s.lambda !== undefined && s.lambda !== 0 && !(s.lambda > 0 && s.lambda <= 1)) {
        problems.push("Lambda must be in (0, 1].");
    }
    if (s.warmup !== undefined && s.warmup !== 0 && s.warmup < 2) problems.push("The warm-up needs at least 2 samples.");
    if ((s.threshold ?? 0) < 0) problems.push("The threshold must be positive.");
    if ((s.adapt ?? 0) < 0 || (s.adapt ?? 0) >= 1) problems.push("The adaptation must be in [0, 1).");
    if (!(s.resultField ?? "anomaly").trim()) problems.push("The result field is required.");
    return problems;
};

// ---- Pose estimation ----

export interface PoseEstimationSettings {
    mode?: "camera" | "object";
    inputPath?: string;
    keypointNames?: string[];
    // JSON: {class: [names in the model's order]}, for objects detected as several classes
    keypointNamesByClass?: string | Record<string, unknown>;
    className?: string;
    minConfidence?: number;
    // JSON texts (or values): {name: [x, y, z]}, OpenCV's calibration, the moving parts
    points?: string | Record<string, unknown> | unknown[];
    pointsFrame?: "gltf" | "blender";
    pointsScale?: number;
    calibration?: string | Record<string, unknown>;
    fovDeg?: number;
    // side the field of view is measured on: vertical, horizontal or long (the longer side, the same in portrait and landscape)
    fovSide?: "vertical" | "horizontal" | "long";
    imageWidthPath?: string;
    imageHeightPath?: string;
    parts?: string | unknown[];
    inlierThreshold?: number;
    minPoints?: number;
    smoothing?: boolean;
    positionNoise?: number;
    // added to positionNoise as a fraction of the camera distance (a far camera is less sure of its depth)
    positionNoiseRelative?: number;
    angleNoiseDeg?: number;
    maxAcceleration?: number;
    maxAngularAccelerationDeg?: number;
    resetAfter?: number;
    // a pose further than this from the previous one (degrees, fraction of the distance) is left out until
    // confirmFrames frames agree; maxJumpDeg 0: no check
    maxJumpDeg?: number;
    maxJump?: number;
    confirmFrames?: number;
    viewerOutput?: boolean;
    follow?: boolean;
    objectNodeName?: string;
    resultField?: string;
    keyPath?: string;
    timePath?: string;
}

// A JSON setting: its value, or why it is not valid ("" when empty)
export const parseJsonSetting = (v: unknown): { value?: unknown; error?: string } => {
    if (v === undefined || v === null) return {};
    if (typeof v !== "string") return { value: v };
    if (!v.trim()) return {};
    try {
        return { value: JSON.parse(v) };
    } catch (e) {
        return { error: (e as Error).message };
    }
};

export const POSE_PARTS_EXAMPLE = `[
  {
    "name": "rotor",
    "type": "rotation",
    "keypoints": ["Blade_1", "Blade_2", "Blade_3"],
    "axisOrigin": "Hub",
    "axisDirection": [0, 1, 0],
    "symmetry": 3,
    "direction": "positive",
    "expectedSpeed": 6.283,
    "nodeName": "Rotor"
  }
]`;

export const poseEstimationProblems = (s: PoseEstimationSettings): string[] => {
    const problems: string[] = [];
    const points = parseJsonSetting(s.points);
    let names: string[] = [];
    if (points.error) problems.push(`The 3D points are not valid JSON: ${points.error}`);
    else if (points.value === undefined) problems.push("The 3D points of the object are required.");
    else if (Array.isArray(points.value)) names = points.value.map((p) => String((p as { name?: unknown })?.name ?? ""));
    else if (typeof points.value === "object") names = Object.keys(points.value as object);
    else problems.push("The 3D points must be an object {name: [x, y, z]} or a list of {name, x, y, z}.");
    const parts = parseJsonSetting(s.parts);
    const moving = new Set<string>();
    if (parts.error) problems.push(`The moving parts are not valid JSON: ${parts.error}`);
    else if (parts.value !== undefined && !Array.isArray(parts.value)) problems.push("The moving parts must be a list.");
    else if (Array.isArray(parts.value)) {
        parts.value.forEach((p, i) => {
            const part = p as { name?: unknown; keypoints?: unknown; axisDirection?: unknown; type?: unknown; restAngles?: unknown; zeroDirection?: unknown };
            if (!part || typeof part !== "object") return problems.push(`Part ${i + 1} is not an object.`);
            if (typeof part.name !== "string" || !part.name) problems.push(`Part ${i + 1} needs a name.`);
            if (!Array.isArray(part.keypoints) || part.keypoints.length === 0) problems.push(`Part ${i + 1} needs keypoints.`);
            else part.keypoints.forEach((k) => moving.add(String(k)));
            if (!Array.isArray(part.axisDirection)) problems.push(`Part ${i + 1} needs an axisDirection [x, y, z].`);
            if (part.type !== undefined && part.type !== "rotation" && part.type !== "translation")
                problems.push(`Part ${i + 1}: type must be rotation or translation.`);
            if (part.restAngles !== undefined && !Array.isArray(part.zeroDirection))
                problems.push(`Part ${i + 1}: restAngles need zeroDirection (where 0° is).`);
            return undefined;
        });
    }
    const rigid = names.filter((n) => !moving.has(n)).length;
    if (points.value !== undefined && !points.error && rigid < 4) problems.push("The rigid body needs at least 4 points (not in a moving part).");
    const byClass = parseJsonSetting(s.keypointNamesByClass);
    if (byClass.error) problems.push(`The keypoint names by class are not valid JSON: ${byClass.error}`);
    else if (byClass.value !== undefined && (typeof byClass.value !== "object" || Array.isArray(byClass.value)))
        problems.push("The keypoint names by class must be an object {class: [names in the model's order]}.");
    const calibration = parseJsonSetting(s.calibration);
    if (calibration.error) problems.push(`The calibration is not valid JSON: ${calibration.error}`);
    else if (calibration.value !== undefined && (typeof calibration.value !== "object" || Array.isArray(calibration.value)))
        problems.push("The calibration must be a JSON object (camera_matrix, dist_coeffs...).");
    const fov = s.fovDeg ?? 60;
    if (!(fov > 1 && fov < 170)) problems.push("The field of view must be between 1° and 170°.");
    if (s.fovSide !== undefined && !["vertical", "horizontal", "long"].includes(s.fovSide))
        problems.push("The field of view side must be vertical, horizontal or long.");
    const conf = s.minConfidence ?? 0.5;
    if (conf < 0 || conf > 1) problems.push("The minimum confidence must be between 0 and 1.");
    if ((s.inlierThreshold ?? 8) <= 0) problems.push("The inlier threshold must be positive.");
    if ((s.maxJumpDeg ?? 30) < 0 || (s.maxJump ?? 0.3) < 0) problems.push("The jump limits cannot be negative.");
    if ((s.positionNoiseRelative ?? 0.05) < 0) problems.push("The relative position noise cannot be negative.");
    if (rigid > 0 && (s.minPoints ?? 6) > rigid) problems.push("Minimum points is more than the rigid body has.");
    if (!(s.resultField ?? "pose").trim()) problems.push("The result field is required.");
    return problems;
};

// ---- defaults (palette) ----

export const SIGNAL_DEFAULT_SETTINGS: Record<SignalNodeType, Record<string, unknown>> = {
    Watchdog: {
        keyPath: "topic",
        timeoutSeconds: 60,
        repeatSeconds: 0,
        sources: [],
        passThrough: false,
    },
    Alarm: {
        property: "payload.value",
        condition: "high",
        warning: "",
        alarm: "",
        hysteresis: 0,
        onDelaySeconds: 0,
        offDelaySeconds: 0,
        units: "",
        description: "",
        keyPath: "",
        statusOutput: false,
        updateAssetStatus: false,
        latched: false,
    },
    Rainflow: {
        field: "payload.value",
        scale: 1,
        gate: 0,
        units: "MPa",
        curveSource: "dnv",
        dnvCategory: "D",
        dnvEnvironment: "air",
        lines: [
            { m: 3, logA: 12.164 },
            { m: 5, logA: 15.606 },
        ],
        cutoff: 0,
        scf: 1,
        thickness: 0,
        tRef: 25,
        k: "",
        dff: 1,
        binWidth: 10,
        designLifeYears: 0,
        summaryEveryMinutes: 0,
        timezone: "",
        keyPath: "",
        timePath: "payload.timestamp",
    },
    Vibration: {
        field: "payload.value",
        mode: "stream",
        fs: 1,
        fsPath: "",
        windowSamples: 256,
        hopSamples: 0,
        segmentLength: 0,
        bands: [],
        velocity: false,
        velocityFrom: 10,
        velocityTo: 1000,
        accelUnit: "m/s2",
        minFreq: 0,
        maxFreq: 0,
        includePeaks: false,
        keyPath: "",
    },
    Totalizer: {
        items: [{ name: "energy", field: "payload.value", mode: "counter", unit: "kWh", factor: 1, rolloverAt: 0, maxStep: 0 }],
        keyPath: "",
        timePath: "payload.timestamp",
        timezone: "",
        summaryEveryMinutes: 0,
    },
    OEE: {
        stateField: "payload.state",
        stateTimePath: "payload.since",
        productionStates: ["Running"],
        plannedStopStates: [],
        unknownExcluded: false,
        totalField: "payload.pieces",
        goodField: "",
        rejectField: "",
        countMode: "increment",
        idealCycleSeconds: 60,
        shifts: [],
        breaks: [],
        nonWorkingDays: [],
        holidays: [],
        keyPath: "",
        timePath: "payload.timestamp",
        timezone: "",
        summaryEveryMinutes: 0,
    },
    Degradation: {
        field: "payload.value",
        bucket: "hour",
        windowDays: 30,
        model: "linear",
        threshold: "",
        direction: "rising",
        baseline: "",
        minPoints: 10,
        historyTopicRef: "",
        historyField: "",
        keyPath: "",
        timePath: "payload.timestamp",
        timezone: "",
    },
    FemRunner: {
        kind: "viewer",
        slide: "",
        fem: "",
        maxSeconds: 0,
        onNew: "cancel",
        progress: false,
        modelSource: "message",
        femJson: "",
        keepModel: "",
        twinModel: "",
        twinVersion: 0,
        twinParameters: {},
        minInterval: 0,
        onlyOnChange: true,
        terrainSet: "terrain",
        terrainVariable: "elevation",
        floodSet: "flood",
        manning: 0.04,
        durationHours: 6,
        outputMinutes: 30,
        edges: "free",
        windSet: "wind",
        roughness: 0.1,
        windHeights: "10",
        layers: 20,
        verticalWeight: 1,
        windHours: 48,
        cfdSource: "osm",
        cfdGeojson: "",
        cfdOsmRadius: 300,
        cfdCatastro: true,
        cfdModelSlide: "",
        cfdSceneSlide: "",
        cfdSceneLon: 0,
        cfdSceneLat: 0,
        cfdSceneBearing: 0,
        cfdScenes: "",
        cfdTerrainSet: "",
        cfdTerrainVariable: "elevation",
        cfdLon: 0,
        cfdLat: 0,
        cfdRadius: 200,
        cfdResolution: 5,
        cfdDirections: 12,
        cfdHeights: "1.75, 10",
        cfdRoughness: 0.3,
        cfdGroundRoughness: 0,
        cfdCellSize: 1,
        cfdMaxCells: 10000000,
        cfdIterations: 1500,
        cfdMethod: "steady",
        cfdInletTurbulence: "",
        cfdOnly: "",
        cfdSet: "cfd_wind",
        cfdHours: 48,
        cfdComfortCriteria: "lawson",
        cfdComfortYears: 10,
        cfdComfortRoughness: 0.03,
        cfdComfortSet: "cfd_comfort",
    },
    Weather: {
        source: "open-meteo",
        area: "esp",
        model: "best_match",
        variables: ["temperature_2m", "precipitation", "wind_10m"],
        center: "asset",
        radiusKm: 10,
        cells: 5,
        hours: 48,
        pastHours: 0,
        everyMinutes: 60,
        slide: "",
        set: "weather",
    },
    Raster: {
        source: "copernicus-dem",
        url: "",
        center: "asset",
        radiusKm: 1,
        resolutionM: 30,
        variable: "elevation",
        units: "m",
        atStart: true,
        everyHours: 0,
        slide: "",
        set: "terrain",
    },
    SensorField: {
        listPath: "",
        idPath: "id",
        lonPath: "lon",
        latPath: "lat",
        variables: [{ name: "temperature", path: "temperature", units: "°C" }],
        center: "points",
        radiusKm: 5,
        cells: 40,
        power: 2,
        influenceKm: 0,
        maxAgeMinutes: 60,
        everyMinutes: 10,
        keepTimes: 48,
        slide: "",
        set: "sensors",
    },
    FemResults: {
        source: "message",
        model: "",
        version: 0,
        values: [{ name: "displacement", field: "uz", group: "", statistic: "abs", scale: 1, check: "", limit: "" }],
    },
    Action: ACTION_DEFAULT_SETTINGS,
    Approval: {
        channel: "viewer",
        title: "Approval request",
        detailField: "",
        timeoutMinutes: 60,
        chatId: "",
        timezone: "",
    },
    PoseEstimation: {
        mode: "camera",
        inputPath: "payload.detections",
        keypointNames: [],
        keypointNamesByClass: "",
        className: "",
        minConfidence: 0.5,
        points: "",
        pointsFrame: "gltf",
        pointsScale: 1,
        calibration: "",
        fovDeg: 60,
        fovSide: "vertical",
        imageWidthPath: "payload.width",
        imageHeightPath: "payload.height",
        parts: "",
        inlierThreshold: 8,
        minPoints: 6,
        smoothing: true,
        positionNoise: 0.01,
        positionNoiseRelative: 0.05,
        angleNoiseDeg: 1,
        maxAcceleration: 2,
        maxAngularAccelerationDeg: 180,
        resetAfter: 2,
        maxJumpDeg: 30,
        maxJump: 0.3,
        confirmFrames: 3,
        viewerOutput: true,
        follow: true,
        objectNodeName: "",
        resultField: "pose",
        keyPath: "",
        timePath: "payload.timestamp",
    },
    Anomaly: {
        field: "payload.value",
        method: "zscore",
        window: 100,
        threshold: 3,
        lambda: 0.2,
        warmup: 30,
        adapt: 0,
        learnAnomalies: false,
        resultField: "anomaly",
        anomaliesOutput: false,
        keyPath: "",
    },
    MachineState: {
        rules: [{ state: "Running", property: "payload.value", operator: "gt", value: "0" }],
        defaultState: "Stopped",
        minDurationSeconds: 0,
        unknownAfterSeconds: 0,
        keyPath: "",
        timezone: "",
        shifts: [],
        summaryEveryMinutes: 0,
        updateAssetState: false,
    },
    LinkIn: { linkName: "link 1" },
    LinkOut: { linkName: "link 1" },
    Switch: {
        property: "payload.value",
        checkMode: "first",
        otherwise: true,
        rules: [{ operator: "gt", value: "0", value2: "" }],
    },
    Deadband: {
        fields: ["payload.value"],
        bandType: "absolute",
        band: 0,
        maxIntervalSeconds: 0,
        keyPath: "topic",
        timePath: "",
        blockedOutput: false,
    },
    Window: {
        fields: ["payload.value"],
        windowType: "count",
        size: 10,
        durationSeconds: 60,
        mode: "tumbling",
        stats: ["count", "mean", "min", "max"],
        keyPath: "topic",
        timePath: "",
    },
    Join: {
        keyPath: "topic",
        valuePath: "payload",
        sources: [],
        mode: "latest",
        maxAgeSeconds: 0,
        timeoutSeconds: 0,
        output: "nested",
        timePath: "",
    },
};

export const signalProblems = (type: SignalNodeType, settings: Record<string, any>): string[] => {
    switch (type) {
        case "Switch":
            return switchProblems(settings);
        case "Deadband":
            return deadbandProblems(settings);
        case "Window":
            return windowProblems(settings);
        case "Join":
            return joinProblems(settings);
        case "Watchdog":
            return watchdogProblems(settings);
        case "Alarm":
            return alarmProblems(settings);
        case "MachineState":
            return machineStateProblems(settings);
        case "Rainflow":
            return rainflowProblems(settings);
        case "Vibration":
            return vibrationProblems(settings);
        case "Anomaly":
            return anomalyProblems(settings);
        case "PoseEstimation":
            return poseEstimationProblems(settings);
        case "Totalizer":
            return totalizerProblems(settings);
        case "OEE":
            return oeeProblems(settings);
        case "Degradation":
            return degradationProblems(settings);
        case "Approval":
            return approvalProblems(settings);
        case "Action":
            return actionProblems(settings);
        case "FemRunner":
            return femRunnerProblems(settings);
        case "FemResults":
            return femResultsProblems(settings);
        case "Weather":
            return weatherProblems(settings);
        case "SensorField":
            return sensorFieldProblems(settings);
        case "Raster":
            return rasterProblems(settings);
        case "LinkIn":
        case "LinkOut":
            return `${settings.linkName ?? ""}`.trim() === "" ? ["The link needs a name"] : [];
    }
};

// Text lists edited as "a, b, c"
export const parseList = (text: string) =>
    text
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");

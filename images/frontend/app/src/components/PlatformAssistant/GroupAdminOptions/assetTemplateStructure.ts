// The structure of an asset template (stage G3b, admin_api template/templateStructure.ts): the topics, sensors and
// devices an asset made with it gets. Create asset fills its topic and sensor files with them when the template has
// any, and sends the template's devices with the asset.

export interface TemplateDevice {
    name: string;
    topicsRef: string[];
}

export interface TemplateStructure {
    topicsRef: Record<string, unknown>[];
    sensorsRef: Record<string, unknown>[];
    devices: TemplateDevice[];
    // its subtree (stage G3e)
    folders: { path: string[] }[];
    subassets: { name: string; folder: string[] }[];
}

// the name shown for the topic and sensor files taken from the template
export const TEMPLATE_FILE_NAME = "From the template";

export const structureOf = (template: { structure?: unknown } | null | undefined): TemplateStructure => {
    let raw = template?.structure;
    if (typeof raw === "string") {
        try {
            raw = JSON.parse(raw);
        } catch {
            raw = {};
        }
    }
    const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
    return {
        topicsRef: list(o.topicsRef),
        sensorsRef: list(o.sensorsRef),
        devices: list(o.devices).map((d) => ({
            name: String(d.name ?? ""),
            topicsRef: Array.isArray(d.topicsRef) ? d.topicsRef.map(String) : [],
        })),
        folders: list(o.folders).map((f) => ({ path: Array.isArray(f.path) ? f.path.map(String) : [] })),
        subassets: list(o.subassets).map((a) => ({
            name: String(a.name ?? ""),
            folder: Array.isArray(a.folder) ? a.folder.map(String) : [],
        })),
    };
};

// what the subtree of a template gives an asset ("2 folders · 12 subassets"), or "" when it has none
export const subtreeSummaryText = (template: { structure?: unknown } | null | undefined): string => {
    const s = structureOf(template);
    const n = (k: number, what: string) => `${k} ${what}${k === 1 ? "" : "s"}`;
    return [...(s.folders.length ? [n(s.folders.length, "folder")] : []), ...(s.subassets.length ? [n(s.subassets.length, "subasset")] : [])].join(" · ");
};

// whether a template gives its assets topics (then Create asset takes them)
export const hasStructure = (template: { structure?: unknown } | null | undefined): boolean => structureOf(template).topicsRef.length > 0;

// the topic and sensor files of Create asset from a template
export const templateFiles = (template: { structure?: unknown }): { topicsRef: string; sensorsRef: string } => {
    const s = structureOf(template);
    return { topicsRef: JSON.stringify(s.topicsRef, null, 4), sensorsRef: JSON.stringify(s.sensorsRef, null, 4) };
};

// the template's devices for the topics the new asset finally has (the user may have edited the files)
export const templateDevices = (template: { structure?: unknown }, topicsRef: { topicRef?: unknown }[]): TemplateDevice[] => {
    const refs = new Set(topicsRef.map((t) => String(t.topicRef ?? "")));
    return structureOf(template)
        .devices.map((d) => ({ name: d.name, topicsRef: d.topicsRef.filter((r) => refs.has(r)) }))
        .filter((d) => d.name !== "");
};

// a short summary for the template table: "3 topics · 4 sensors · 2 devices"
// its digital twin's viewer data (stage G3c), as admin_api summarizes it; null when it has none
export interface TemplateTwinSummary {
    files: number;
    savedFrom: string;
    savedAt: string;
    description: string;
    slides: number;
    // false while the files of a template loaded from a .zip are being uploaded (stage G3c2)
    complete?: boolean;
}

export const twinSummaryOf = (template: { twinSummary?: unknown } | null | undefined): TemplateTwinSummary | null => {
    const t = template?.twinSummary;
    return t && typeof t === "object" ? (t as TemplateTwinSummary) : null;
};

// "Twin of Pump 1 · 2 slide models · 14 files"
export const twinSummaryText = (template: { twinSummary?: unknown } | null | undefined): string => {
    const t = twinSummaryOf(template);
    if (!t) return "";
    const n = (k: number, what: string) => `${k} ${what}${k === 1 ? "" : "s"}`;
    const parts = [t.description ? `Twin of ${t.description}` : "Digital twin", n(Number(t.slides) || 0, "slide model"), n(Number(t.files) || 0, "file")];
    return [...parts, ...(t.complete === false ? ["still loading"] : [])].join(" · ");
};

export const structureSummary = (template: { structure?: unknown }): string => {
    const s = structureOf(template);
    if (s.topicsRef.length === 0) return "";
    const n = (k: number, what: string) => `${k} ${what}${k === 1 ? "" : "s"}`;
    const subtree = subtreeSummaryText(template);
    return [n(s.topicsRef.length, "topic"), n(s.sensorsRef.length, "sensor"), ...(s.devices.length ? [n(s.devices.length, "device")] : []), ...(subtree ? [subtree] : [])].join(" · ");
};

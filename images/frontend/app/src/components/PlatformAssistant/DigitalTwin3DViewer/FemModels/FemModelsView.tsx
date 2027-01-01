// The tab FEM Models of a digital twin (docs/modelos_fem.md): its models, the drawing of the one chosen and all its data.
import { FC, FormEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Copy, Download, FileUp, LoaderCircle, Maximize, Pencil, Save, Trash2, Undo2 } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import { femJobError } from "../Workspace/femJobsApi";
import {
    canBeSeen,
    copyFemModel,
    createFemModel,
    deleteFemModel,
    downloadFemModel,
    FemModel,
    FemModelContent,
    isMoving,
    isPending,
    isPrepared,
    isRunning,
    listFemModels,
    listFemModelVersions,
    meshFemModel,
    MODEL_NAME,
    modelNameOf,
    readFemModel,
    renameFemModel,
    replaceFemModelFile,
    SOURCE_FILES,
    sourceOf,
} from "./femModelsApi";
import FemModelData from "./FemModelData";
import { ModelDataProvider, Picking, sizeText } from "./modelValues";
import FemModelGroups from "./FemModelGroups";
import FemModelMesh, { MeshState } from "./FemModelMesh";
import FemModelRuns, { ModelSlide } from "./FemModelRuns";
import FemModelScene from "./FemModelScene";
import FemModelVersions from "./FemModelVersions";
import { Data, same } from "./modelEdit";
import { CadMeshing, ChosenParts, highlightParts, Meshing, meshingKind, missingGroups, namesAt, PART_KINDS, partsNamed, recipeOf } from "./modelMesh";
import MissingGroups from "./MissingGroups";
import { Button, Form, Panel, PanelTitle, Scroll } from "./parts";
import { useModelDraft } from "./useModelDraft";
import { BARE, ColourBy, colourOf, countOf, describeElement, highlightOf, unpackView } from "./modelView";

const Page = styled.div<{ $top: number }>`
    position: absolute;
    inset: 0;
    z-index: 900;
    box-sizing: border-box;
    padding: ${({ $top }) => $top}px 12px 12px;
    display: grid;
    grid-template-columns: minmax(220px, 280px) minmax(0, 1fr) minmax(260px, 380px);
    gap: 12px;
    background: #0b0d10;
    color-scheme: dark;
    color: ${c.text};
    font-family: Roboto, "Helvetica Neue", Arial, sans-serif;

    @media (max-width: 1000px) {
        grid-template-columns: minmax(0, 1fr);
        grid-auto-rows: minmax(300px, 70vh);
        overflow: auto;
    }
`;

const Card = styled.div<{ $selected: boolean }>`
    margin: 8px;
    border: 1px solid ${({ $selected }) => ($selected ? c.accent : c.border)};
    border-radius: 8px;
    background: ${({ $selected }) => ($selected ? c.selected : c.raised)};

    > button {
        width: 100%;
        padding: 9px 10px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: ${c.text};
        text-align: left;
        cursor: pointer;
        ${focusRing}
    }
    strong {
        display: block;
        font-size: 13px;
        font-weight: 500;
        overflow-wrap: anywhere;
    }
    p {
        margin: 3px 0 0;
        font-size: 12px;
        color: ${c.textMuted};
        overflow-wrap: anywhere;
    }
    .actions {
        display: flex;
        gap: 4px;
        padding: 0 8px 8px;
    }
`;

const State = styled.span<{ $colour: string }>`
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: ${({ $colour }) => $colour};

    svg {
        width: 12px;
        height: 12px;
        animation: fem-model-turn 1.2s linear infinite;
    }
    @keyframes fem-model-turn {
        to {
            transform: rotate(360deg);
        }
    }
`;

const Empty = styled.div`
    margin: auto;
    max-width: 420px;
    padding: 24px;
    text-align: center;
    font-size: 13px;
    line-height: 1.5;
    color: ${c.textMuted};
    overflow-wrap: anywhere;
`;

const Tools = styled.div`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 14px;
    min-height: 44px;
    box-sizing: border-box;
    padding: 6px 10px;
    border-bottom: 1px solid ${c.divider};
    font-size: 12px;
    color: ${c.textSecondary};

    label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }
    select {
        max-width: 160px;
        padding: 4px 6px;
        border: 1px solid ${c.border};
        border-radius: 6px;
        background: ${c.field};
        color: ${c.text};
        font-size: 12px;
        ${focusRing}
    }
`;

const Legend = styled.ul`
    position: absolute;
    left: 10px;
    bottom: 10px;
    max-width: 45%;
    max-height: 40%;
    margin: 0;
    padding: 8px 10px;
    overflow: auto;
    list-style: none;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.surface};
    font-size: 12px;

    li {
        display: flex;
        align-items: center;
        gap: 7px;
        padding: 1px 0;
        overflow-wrap: anywhere;
    }
    i {
        flex: none;
        width: 11px;
        height: 11px;
        border-radius: 3px;
    }
`;

const Picked = styled.div`
    position: absolute;
    top: 10px;
    left: 10px;
    max-width: 60%;
    padding: 7px 10px;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.surface};
    font-size: 12px;
    overflow-wrap: anywhere;
`;

// (over the drawing: a row of its own would change its size, and it would blink. It waits, as most changes arrive before)
const Late = styled.div`
    position: absolute;
    top: 10px;
    right: 10px;
    padding: 7px 10px;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.surface};
    color: ${c.textSecondary};
    font-size: 12px;
    pointer-events: none;
    animation: fem-model-late 0.3s 2.5s both;

    @keyframes fem-model-late {
        from {
            opacity: 0;
        }
    }
`;

const Tabs = styled.div`
    display: flex;
    gap: 2px;
    padding: 6px 6px 0;
    border-bottom: 1px solid ${c.divider};

    button {
        padding: 7px 10px;
        border: 0;
        border-bottom: 2px solid transparent;
        background: transparent;
        color: ${c.textMuted};
        font: 500 12px Roboto, Arial, sans-serif;
        cursor: pointer;
        ${focusRing}
    }
    [aria-selected="true"] {
        border-color: ${c.accent};
        color: ${c.text};
    }
`;

const DraftBar = styled.div`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 7px 10px;
    border-bottom: 1px solid ${c.divider};
    font-size: 12px;
    color: ${c.textSecondary};

    > span:first-child {
        margin-right: auto;
    }
    p {
        flex-basis: 100%;
        margin: 0;
        overflow-wrap: anywhere;
    }
    .error {
        color: ${c.danger};
    }
    input {
        flex: 1 1 100%;
        min-width: 0;
        padding: 6px 8px;
        border: 1px solid ${c.border};
        border-radius: 6px;
        background: ${c.field};
        color: ${c.text};
        font-size: 12px;
        ${focusRing}
    }
`;

const STATES = {
    draft: { text: "Not checked", colour: c.textMuted },
    uploading: { text: "Uploading", colour: c.accentText },
    preparing: { text: "Preparing", colour: c.accentText },
    ready: { text: "Ready", colour: c.okText },
    invalid: { text: "With errors", colour: "#f6bd16" },
    geometry: { text: "No mesh yet", colour: c.accentText },
    failed: { text: "Not read", colour: c.danger },
};
const ORIGINS: Record<string, string> = { gid: "GiD", json: "JSON", cad: "CAD", scene: "3D scene" };

// (it is changed in the pipeline, which makes it)
const isOfPipeline = (model: FemModel): boolean => model.madeBy === "pipeline";

export const modelLine = ({ version: { summary: s, origin } }: FemModel): string =>
    [ORIGINS[origin] ?? origin, s.problem, s.analysis, s.elements ? `${s.elements.toLocaleString("en")} elements` : "", sizeText(s.box, s.dim)].filter(Boolean).join(" · ");

// what is being done over the list: its form
type Task = { kind: "import"; file: File; name: string } | { kind: "rename" | "copy" | "delete"; model: FemModel };

interface FemModelsViewProps {
    groupId: Id;
    digitalTwinId: Id;
    canEdit: boolean;
    auth: ApiAuth;
    // below the bar of the viewer
    top: number;
    // those with a 3D Model panel, where results are shown
    slides: ModelSlide[];
    // makes one more, and returns its scope
    onNewSlide: (title: string) => Promise<string>;
    onOpenSlide: (scope: string) => void;
    // the model to show: each object is a request, as another view may have been looked at since
    opened?: { id: string } | null;
}

const TaskForm: FC<{ task: Task; taken: string[]; run: (names: { name: string; title: string }) => Promise<void>; onCancel: () => void; progress: number | null }> = ({
    task,
    taken,
    run,
    onCancel,
    progress,
}) => {
    const model = task.kind === "import" ? null : task.model;
    const [name, setName] = useState(task.kind === "import" ? task.name : task.kind === "copy" ? modelNameOf(task.model.name, taken) : task.model.name);
    const [title, setTitle] = useState(model?.title ?? "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const remove = task.kind === "delete";
    const problem = remove || MODEL_NAME.test(name) ? "" : "The name must have from 1 to 40 letters, digits, _ and -";
    const verb = { import: "Import", rename: "Save", copy: "Duplicate", delete: "Delete" }[task.kind];
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (busy || problem) return;
        setBusy(true);
        setError("");
        try {
            await run({ name, title });
        } catch (reason) {
            setError(femJobError(reason));
            setBusy(false);
        }
    };
    return (
        <Form onSubmit={(e) => void submit(e)} aria-label={`${verb} FEM model`}>
            {remove ? (
                <p>
                    The FEM model <b>{model?.name}</b> and its files will be deleted. This cannot be undone.
                </p>
            ) : (
                <>
                    {task.kind === "import" && <p>{task.file.name}</p>}
                    <label>
                        Name
                        <input value={name} maxLength={40} autoFocus onChange={(e) => setName(e.target.value)} />
                    </label>
                    <label>
                        Description
                        <input value={title} maxLength={190} onChange={(e) => setTitle(e.target.value)} />
                    </label>
                </>
            )}
            {(error || problem) && (
                <p className="error" role="alert">
                    {error || problem}
                </p>
            )}
            {busy && progress !== null && <p role="status">Uploading: {Math.round(100 * progress)} %</p>}
            <div>
                <Button type="button" onClick={onCancel} disabled={busy}>
                    Cancel
                </Button>
                <Button type="submit" $primary={!remove} $danger={remove} disabled={busy || problem !== ""}>
                    {verb}
                </Button>
            </div>
        </Form>
    );
};

const TABS = { data: "Data", groups: "Groups", mesh: "Mesh", versions: "Versions", runs: "Calculations" };

interface ModelPageProps {
    groupId: Id;
    digitalTwinId: Id;
    model: FemModel;
    canEdit: boolean;
    auth: ApiAuth;
    slides: ModelSlide[];
    // makes one more, and returns its scope
    onNewSlide: (title: string) => Promise<string>;
    onOpenSlide: (scope: string) => void;
    // a model that admin_api answered with
    onModel: (model: FemModel) => Promise<void>;
}

const ModelPage: FC<ModelPageProps> = ({ groupId, digitalTwinId, model, canEdit, auth, slides, onNewSlide, onOpenSlide, onModel }) => {
    const last = model.version.version;
    const client = useQueryClient();
    // what the draft has: when it is saved it is that of the new version, and it is not read again
    const ofDraft = useRef<FemModelContent | null>(null);
    const takeModel = useCallback(
        async (next: FemModel) => {
            if (next.version.version === last + 1 && ofDraft.current) client.setQueryData(["femModelContent", next.id, last + 1, ""], ofDraft.current);
            await onModel(next);
        },
        [client, last, onModel],
    );
    const draft = useModelDraft(groupId, model, auth, takeModel);
    const [tab, setTab] = useState<keyof typeof TABS>("data");
    // null: the draft of an Editor, or the last version
    const [asked, setAsked] = useState<number | null>(null);
    const hasDraft = canEdit && (model.draft !== null || draft.data !== null);
    const shown = asked === null || (asked === 0 && !hasDraft) ? (hasDraft ? 0 : last) : asked;
    const revision = shown === 0 ? (model.draft?.revision ?? "") : "";
    const revisionNow = model.draft?.revision ?? "";
    const drawnAlready = shown !== 0 || (model.draft !== null && isPrepared(model.draft.state));
    const content = useQuery({
        // (a version does not change, nor a revision of the draft, but for its drawing, which comes later)
        queryKey: ["femModelContent", model.id, shown, revision, ...(shown === 0 ? [drawnAlready] : [])],
        queryFn: () => readFemModel(groupId, model.id, shown, auth),
        enabled: shown !== 0 || (model.draft !== null && (drawnAlready || draft.data === null)),
        staleTime: Infinity,
        gcTime: 60_000,
        retry: 1,
    });
    // the drawing of a draft that is not prepared is, meanwhile, the one there was, or that of the version it comes from
    const [drawn, setDrawn] = useState<FemModelContent | null>(null);
    if (content.data?.view && content.data !== drawn) setDrawn(content.data);
    const before = useQuery({
        queryKey: ["femModelContent", model.id, model.draft?.base || last, ""],
        queryFn: () => readFemModel(groupId, model.id, model.draft?.base || last, auth),
        enabled: shown === 0 && drawn === null && !drawnAlready,
        staleTime: Infinity,
        gcTime: 60_000,
    });
    const drawnContent = drawn ?? (before.data?.view ? before.data : null);
    const drawing = useMemo(() => (drawnContent?.view ? unpackView(drawnContent.view) : null), [drawnContent]);
    useEffect(() => {
        ofDraft.current = shown === 0 && model.draft !== null && isPrepared(model.draft.state) && content.data?.view ? content.data : null;
    });
    const read = (shown === 0 ? draft.data : null) ?? content.data?.data ?? null;
    // (while those of a new mesh or version arrive, the ones there were are seen, and not changed)
    const [lastRead, setLastRead] = useState<Data | null>(null);
    if (read !== null && read !== lastRead) setLastRead(read);
    const data = read ?? (asked === null ? lastRead : null);
    const versions = useQuery({
        queryKey: ["femModelVersions", model.id, last],
        queryFn: () => listFemModelVersions(groupId, model.id, auth),
        staleTime: Infinity,
    });
    const info = shown === 0 ? model.draft : shown === last ? model.version : versions.data?.find((v) => v.version === shown);
    const summary = info?.summary.nodes || info?.summary.unmeshed ? info.summary : model.version.summary;
    // (those of a draft that is being checked are not known yet: the ones there were are seen meanwhile)
    const [lastProblems, setLastProblems] = useState(info?.problems ?? []);
    if (info && isPrepared(info.state) && info.problems !== lastProblems) setLastProblems(info.problems);
    const problems = info && (isPrepared(info.state) || info.state === "failed") ? info.problems : lastProblems;
    const readsGeometry = model.draft?.task === "geometry";
    const meshTask = shown === 0 && (model.draft?.task === "mesh" || model.draft?.task === "file" || readsGeometry);
    const meshing = meshTask && model.draft?.state === "preparing";
    const ofPipeline = isOfPipeline(model);
    const editable = canEdit && !ofPipeline && !meshing && read !== null && !draft.conflict && (shown === 0 || (shown === last && !hasDraft));
    const { change: changeDraft } = draft;
    // how its geometry is meshed, with the groups of now
    const recipe: Meshing = (shown === 0 ? draft.meshing : undefined) ?? (info ?? model.version).meshing ?? {};
    const geometryKind = meshingKind((info ?? model.version).sourceName);
    // the version whose mesh was asked for again: if it is the same one, no draft is left
    const [meshedOver, setMeshedOver] = useState<number | null>(null);
    const onChange = (next: Data, changed?: CadMeshing) => {
        if (!data) return;
        // (a form that was accepted as it was)
        if (same(next, data) && (!changed || same(changed, recipeOf(recipe, geometryKind)))) return;
        setMeshedOver(null);
        changeDraft(next, { data, base: shown === 0 ? model.draft?.base || last : shown, revision, ...(geometryKind ? { meshing: recipe } : {}) }, changed && geometryKind ? { [geometryKind]: changed } : undefined);
        setAsked(null);
    };
    const [asking, setAsking] = useState<"save" | "discard" | "from" | null>(null);
    const [note, setNote] = useState("");
    const [problem, setProblem] = useState("");
    const act = async (what: () => Promise<unknown>) => {
        setProblem("");
        try {
            await what();
            setAsking(null);
            setNote("");
            setAsked(null);
        } catch (error) {
            setProblem(femJobError(error));
        }
    };
    // an older version as the draft, in place of what there is
    const editFrom = async () => {
        if (!data || read === null || shown === 0) return;
        if (hasDraft) await draft.discard();
        changeDraft(data, { data, base: shown, revision: "" });
    };
    const waiting = draft.sending || (draft.data !== null && draft.error === "" && model.draft === null);
    const draftState = draft.conflict ? "" : waiting ? "Saving…" : meshing ? (readsGeometry ? "Reading the geometry…" : "Making the mesh…") : model.draft?.state === "preparing" ? "Checking…" : STATES[model.draft?.state ?? "draft"].text;
    // why the draft cannot be saved and calculated in one step
    const notSaved =
        draft.conflict || draft.error !== ""
            ? "The last changes of the draft are not saved: see above."
            : waiting || model.draft?.state === "preparing"
              ? "The draft is being prepared: wait a moment."
              : model.draft?.state === "draft"
                ? "Check the draft first, with the button above."
                : model.draft?.state === "ready"
                  ? ""
                  : "The draft has errors: they are in the tab Data.";
    const [colourBy, setColourBy] = useState<ColourBy>("group");
    const [options, setOptions] = useState({ edges: true, loads: true, supports: true, solid: true, loadCase: null as string | null });
    // of a CAD file or a scene, its geometry or its mesh
    const [look, setLook] = useState<"geometry" | "mesh">("mesh");
    const [highlighted, setHighlighted] = useState<string | null>(null);
    const [picked, setPicked] = useState<number | null>(null);
    const [fitRequest, setFitRequest] = useState(0);
    const coloured = useMemo(() => (drawing && drawnContent ? colourOf(drawing, drawnContent.data, colourBy) : null), [drawing, drawnContent, colourBy]);
    const unmeshed = drawing?.geometry?.unmeshed === true;
    const ofCad = drawing?.geometry?.from === "cad";
    const ofGeometry = PART_KINDS.some((kind) => drawing?.geometry?.[kind]?.length);
    const outline = ofGeometry && (unmeshed || look === "geometry");
    // the properties ask for elements in other parts than those that were meshed
    const remesh = ofCad && !unmeshed && problems.some((p) => p.message.includes("mesh it again"));
    const legend = [...(coloured?.legend ?? []), ...(outline && drawing?.bareFaces.length ? [{ label: "Without elements", color: BARE }] : [])];
    const highlight = useMemo(() => {
        if (!drawing || !highlighted) return null;
        const named = partsNamed(drawing.geometry, namesAt(data ?? {}, highlighted));
        return (named && highlightParts(drawing, named)) ?? highlightOf(drawing, drawing.selections[highlighted]);
    }, [drawing, highlighted, data]);
    // while a form asks for them, the parts of the geometry that are clicked are chosen, to make a group of them
    const [parts, setParts] = useState<ChosenParts>({ kind: "faces", tags: [] });
    const canMakeGroups = editable && ofGeometry;
    const [owner, setOwner] = useState<string | null>(null);
    const choosesParts = canMakeGroups && owner !== null;
    const partMarks = useMemo(() => (drawing && choosesParts ? highlightParts(drawing, parts) : null), [drawing, choosesParts, parts]);
    const choose = useCallback((tag: number) => setParts((old) => ({ ...old, tags: old.tags.includes(tag) ? old.tags.filter((t) => t !== tag) : [...old.tags, tag] })), []);
    const onPickFace = useCallback(
        (face: number) => {
            if (!choosesParts || !face) return;
            const solid = drawing?.geometry?.faces?.find((f) => f.tag === face)?.solids?.[0];
            if (parts.kind === "faces") choose(face);
            else if (parts.kind === "solids" && solid !== undefined) choose(solid);
        },
        [choosesParts, parts.kind, drawing, choose],
    );
    const onPick = useCallback(
        (element: number | null, triangle?: number) => {
            setPicked(element);
            if (triangle !== undefined) onPickFace(drawing?.triangleFaces[triangle] ?? 0);
        },
        [drawing, onPickFace],
    );
    const [progress, setProgress] = useState<number | null>(null);
    const missing = useMemo(() => (data && editable ? missingGroups(data, summary, problems) : []), [data, editable, summary, problems]);
    // the geometry is meshed again, or comes from another file, for the draft; the changes of here have arrived before
    const makeMesh = async (what: () => Promise<FemModel>) => {
        const made = await what().finally(() => setProgress(null));
        draft.reset();
        setParts((old) => ({ ...old, tags: [] }));
        setAsked(null);
        await onModel(made);
        setMeshedOver(made.version.version);
    };

    if (!drawing && (content.isError || before.isError)) return <Message>{femJobError(content.error ?? before.error)}</Message>;
    if (!drawing || !coloured || !drawnContent) return <Message>Reading the model…</Message>;
    const chosen = highlighted ? drawing.selections[highlighted] : undefined;
    const has = (supports: boolean) => drawing.symbols.some((x) => (x.kind === "supports") === supports);
    const picking: Picking = { owner, onOwner: setOwner, parts, onParts: setParts, onChange: (changed, next) => onChange(next, changed) };
    const shared = {
        summary,
        problems,
        selections: drawing.selections,
        geometry: drawing.geometry,
        recipe: recipeOf(recipe, geometryKind),
        highlighted,
        onHighlight: (path: string | null) => {
            setHighlighted(path);
            if (path && owner === null) setParts((old) => ({ ...old, tags: [] }));
        },
        onChange: editable ? onChange : undefined,
        picking: canMakeGroups ? picking : undefined,
    };
    const cases = [...new Set(drawing.symbols.filter((s) => s.kind !== "supports").map((s) => s.case))];
    const check = (key: "edges" | "loads" | "supports" | "solid", label: string) => (
        <label>
            <input type="checkbox" checked={options[key]} onChange={(e) => setOptions({ ...options, [key]: e.target.checked })} />
            {label}
        </label>
    );
    return (
        <>
            <Panel>
                <Tools>
                    <label>
                        Colour by
                        <select value={colourBy} onChange={(e) => setColourBy(e.target.value as ColourBy)}>
                            <option value="none">One colour</option>
                            <option value="group">Group</option>
                            <option value="material">Material</option>
                            <option value="section">Section</option>
                            {!unmeshed && <option value="quality">Shape quality</option>}
                        </select>
                    </label>
                    {ofGeometry ? (
                        <label>
                            Show
                            <select value={outline ? "geometry" : "mesh"} onChange={(e) => setLook(e.target.value as typeof look)}>
                                <option value="geometry">Geometry</option>
                                <option value="mesh" disabled={unmeshed}>
                                    {unmeshed ? "Mesh (not made yet)" : "Mesh"}
                                </option>
                            </select>
                        </label>
                    ) : (
                        check("edges", "Mesh")
                    )}
                    {check("solid", "Opaque")}
                    {has(false) && check("loads", "Loads")}
                    {has(true) && check("supports", "Supports")}
                    {options.loads && cases.length > 1 && (
                        <label>
                            Load case
                            <select value={options.loadCase ?? "*"} onChange={(e) => setOptions({ ...options, loadCase: e.target.value === "*" ? null : e.target.value })}>
                                <option value="*">All</option>
                                {cases.map((name) => (
                                    <option key={name} value={name}>
                                        {name || "Without case"}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}
                    <Button type="button" onClick={() => setFitRequest(fitRequest + 1)}>
                        <Maximize aria-hidden="true" /> Fit
                    </Button>
                </Tools>
                <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
                    <FemModelScene
                        drawing={drawing}
                        coloured={coloured}
                        highlight={partMarks ?? highlight}
                        options={{ ...options, edges: ofGeometry ? !outline : options.edges, outline }}
                        fitRequest={fitRequest}
                        onPick={onPick}
                        onPickFace={onPickFace}
                        choosing={choosesParts && (parts.kind === "edges" || parts.kind === "points") ? parts.kind : undefined}
                        onChoose={choose}
                    />
                    {shown === 0 && content.data?.view !== drawnContent.view && <Late role="status">The drawing does not have the last changes yet.</Late>}
                    {legend.length > 0 && (
                        <Legend aria-label="Colours">
                            {legend.map((l) => (
                                <li key={l.label}>
                                    <i style={{ background: l.color }} />
                                    {l.label}
                                </li>
                            ))}
                        </Legend>
                    )}
                    {chosen ? (
                        <Picked role="status">
                            {highlighted?.replace(/^(groups|sets|elementSets)\./, "")}
                            {chosen.elements && !unmeshed && ` · ${countOf(chosen.elements)} elements`}
                            {chosen.nodes && !unmeshed && ` · ${countOf(chosen.nodes)} nodes`}
                            {chosen.boundary && !unmeshed && ` · sides between ${countOf(chosen.boundary)} nodes`}
                            {!highlight && " · inside the solid, not in the drawing"}
                        </Picked>
                    ) : (
                        picked !== null && <Picked role="status">{describeElement(drawing, drawnContent.data, picked).slice(unmeshed ? 1 : 0).join(" · ")}</Picked>
                    )}
                </div>
            </Panel>
            <Panel>
                <Tabs role="tablist" aria-label={model.name}>
                    {(Object.keys(TABS) as (keyof typeof TABS)[]).map((key) => (
                        <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>
                            {TABS[key]}
                        </button>
                    ))}
                </Tabs>
                <DraftBar>
                    {shown === 0 ? (
                        <>
                            <span role="status">
                                <b>Draft</b> of version {model.draft?.base || last}
                                {draftState && ` · ${draftState}`}
                            </span>
                            {draft.canUndo && (
                                <Button type="button" title="Undo" aria-label="Undo" onClick={draft.undo} disabled={draft.conflict}>
                                    <Undo2 aria-hidden="true" />
                                </Button>
                            )}
                            {model.draft?.state === "draft" && draft.data && (
                                <Button type="button" onClick={draft.check} disabled={waiting || draft.conflict}>
                                    <CircleCheck aria-hidden="true" /> Check
                                </Button>
                            )}
                            <Button type="button" onClick={() => setAsking("discard")} disabled={waiting || draft.conflict}>
                                Discard
                            </Button>
                            <Button
                                type="button"
                                $primary
                                onClick={() => setAsking("save")}
                                disabled={waiting || draft.conflict || draft.error !== "" || !isPrepared(model.draft?.state)}
                            >
                                <Save aria-hidden="true" /> Save version
                            </Button>
                        </>
                    ) : (
                        <>
                            <span role="status">
                                Version {shown}
                                {shown === last ? ", the last one" : ` of ${last}`}
                            </span>
                            {meshedOver === last && shown === last && !hasDraft && <p>It was meshed again and it is the same: there is nothing to save.</p>}
                            {ofPipeline && <p>Made by the pipeline: it is changed there. To change it here, duplicate it.</p>}
                            {canEdit && !ofPipeline && (shown !== last || hasDraft) && (
                                <Button type="button" onClick={() => (hasDraft ? setAsking("from") : void act(editFrom))} disabled={data === null}>
                                    Edit from this version
                                </Button>
                            )}
                            {shown !== last && !hasDraft && (
                                <Button type="button" onClick={() => setAsked(null)}>
                                    Show the last one
                                </Button>
                            )}
                        </>
                    )}
                    {model.draft?.state === "failed" && shown === 0 && <p className="error">{readsGeometry ? "The geometry could not be read" : meshTask ? "The mesh could not be made" : "It could not be checked"}: {model.draft.error}</p>}
                    {draft.conflict && (
                        <>
                            <p className="error" role="alert">
                                Somebody else changed or saved the draft of this FEM model meanwhile.
                            </p>
                            <Button type="button" onClick={draft.loadTheirs}>
                                Load theirs
                            </Button>
                            <Button type="button" onClick={draft.keepMine}>
                                Keep mine
                            </Button>
                        </>
                    )}
                    {draft.error && (
                        <>
                            <p className="error" role="alert">
                                The changes are not saved: {draft.error}
                            </p>
                            <Button type="button" onClick={draft.retry}>
                                Try again
                            </Button>
                        </>
                    )}
                    {asking === "save" && (
                        <>
                            <input
                                aria-label="What changed"
                                placeholder="What changed (it can be empty)"
                                maxLength={500}
                                value={note}
                                autoFocus
                                onChange={(e) => setNote(e.target.value)}
                            />
                            {model.draft?.state === "invalid" && <p>It has errors: it can be saved, but not calculated.</p>}
                        </>
                    )}
                    {asking === "discard" && <p>What was changed since version {model.draft?.base || last} will be lost.</p>}
                    {asking === "from" && <p>There is a draft with changes that are not saved: they will be lost.</p>}
                    {asking && (
                        <>
                            <Button type="button" onClick={() => setAsking(null)}>
                                Cancel
                            </Button>
                            <Button
                                type="button"
                                $primary={asking === "save"}
                                $danger={asking !== "save"}
                                disabled={waiting}
                                onClick={() => void act(asking === "save" ? () => draft.saveVersion(note) : asking === "discard" ? draft.discard : editFrom)}
                            >
                                {asking === "save" ? `Save as version ${last + 1}` : "Discard the draft"}
                            </Button>
                        </>
                    )}
                    {problem && (
                        <p className="error" role="alert">
                            {problem}
                        </p>
                    )}
                </DraftBar>
                <Scroll>
                    {(tab === "data" || tab === "groups") && data && missing.length > 0 && <MissingGroups missing={missing} summary={summary} onReassign={(change) => onChange(change(data))} />}
                    {tab === "data" && editable && unmeshed && (
                        <Form as="section" aria-label="Geometry without a mesh">
                            <p>
                                <b>This is the geometry: it has no mesh yet.</b> Give it its data below, each on its surfaces, lines, points or volumes, and then mesh it to calculate it.
                            </p>
                            <div>
                                <Button type="button" onClick={() => setTab("mesh")}>
                                    Mesh it
                                </Button>
                            </div>
                        </Form>
                    )}
                    {tab === "data" && editable && remesh && (
                        <Form as="section" aria-label="Another mesh is needed">
                            <p>
                                <b>The mesh is not that of these data.</b> The properties are now of other parts of the geometry: mesh it again to calculate it. Its sizes are in the tab Mesh.
                            </p>
                            <div>
                                <Button type="button" $primary disabled={waiting || draft.error !== ""} onClick={() => void act(() => makeMesh(() => meshFemModel(groupId, model.id, recipe, revisionNow, auth)))}>
                                    Mesh it again
                                </Button>
                            </div>
                        </Form>
                    )}
                    {tab === "groups" && data && (
                        <ModelDataProvider {...shared} data={data}>
                            <FemModelGroups summary={summary} />
                        </ModelDataProvider>
                    )}
                    {tab === "mesh" && (
                        <FemModelMesh
                            key={`${shown} ${info?.sourceName} ${meshing}`}
                            sourceName={info?.sourceName ?? ""}
                            meshing={info?.meshing ?? null}
                            geometry={drawing.geometry}
                            pending={problems.some((p) => p.level === "error")}
                            kept={shown === 0 ? summary.kept : undefined}
                            state={meshing && model.draft ? <MeshState job={model.draft.job} /> : null}
                            groups={recipeOf(recipe, geometryKind).groups}
                            progress={progress}
                            onMesh={editable && !waiting && draft.error === "" ? (recipe, alone) => makeMesh(() => meshFemModel(groupId, model.id, recipe, revisionNow, auth, alone)) : undefined}
                            onFile={
                                editable && !waiting && draft.error === ""
                                    ? (file, keep) => makeMesh(() => replaceFemModelFile(groupId, model.id, file, keep, revisionNow, auth, setProgress))
                                    : undefined
                            }
                        />
                    )}
                    {tab === "data" &&
                        (data ? (
                            <FemModelData
                                // (what is open stays when the first change makes a draft, and when it is saved)
                                key={asked ?? "now"}
                                {...shared}
                                data={data}
                            />
                        ) : (
                            <Empty role="status">{content.isError ? femJobError(content.error) : "Reading the data…"}</Empty>
                        ))}
                    {tab === "versions" && (
                        <FemModelVersions
                            groupId={groupId}
                            model={canEdit ? model : { ...model, draft: null }}
                            auth={auth}
                            shown={shown}
                            draftData={shown === 0 ? data : draft.data}
                            onShow={setAsked}
                        />
                    )}
                    {tab === "runs" && (
                        <FemModelRuns
                            groupId={groupId}
                            digitalTwinId={digitalTwinId}
                            model={model}
                            version={shown}
                            onSave={() => draft.saveVersion("")}
                            notSaved={notSaved}
                            parameters={summary.parameters}
                            canEdit={canEdit}
                            unmeshed={summary.unmeshed === true}
                            auth={auth}
                            slides={slides}
                            onNewSlide={onNewSlide}
                            onOpenSlide={onOpenSlide}
                        />
                    )}
                </Scroll>
            </Panel>
        </>
    );
};

const Message: FC<{ children: ReactNode }> = ({ children }) => (
    <Panel style={{ gridColumn: "span 2" }}>
        <Empty role="status">{children}</Empty>
    </Panel>
);

const FemModelsView: FC<FemModelsViewProps> = ({ groupId, digitalTwinId, canEdit, auth, top, slides, onNewSlide, onOpenSlide, opened = null }) => {
    const client = useQueryClient();
    const queryKey = ["femModels", digitalTwinId];
    const list = useQuery({
        queryKey,
        queryFn: () => listFemModels(groupId, digitalTwinId, auth),
        refetchInterval: (query) => (query.state.data?.some(isMoving) ? 3000 : 15_000),
    });
    // (an answer to an earlier request would undo it)
    const onModel = useCallback(
        async (model: FemModel) => {
            const key = ["femModels", digitalTwinId];
            await client.cancelQueries({ queryKey: key });
            client.setQueryData<FemModel[]>(key, (old) => old?.map((m) => (m.id === model.id ? model : m)));
        },
        [client, digitalTwinId],
    );
    const models = list.data ?? [];
    const [selectedId, setSelectedId] = useState<string | null>(opened?.id ?? null);
    const [lastOpened, setLastOpened] = useState(opened);
    if (opened !== lastOpened) {
        setLastOpened(opened);
        if (opened) setSelectedId(opened.id);
    }
    const selected = models.find((m) => m.id === selectedId) ?? models[0];
    const [task, setTask] = useState<Task | null>(null);
    const [progress, setProgress] = useState<number | null>(null);
    const [problem, setProblem] = useState("");
    const input = useRef<HTMLInputElement>(null);
    const taken = models.map((m) => m.name);

    const choose = async (files: File[]) => {
        if (files.length === 0) return;
        const file = await sourceOf(files).catch((error: unknown) => femJobError(error));
        setProblem(typeof file === "string" ? file : "");
        if (typeof file !== "string") setTask({ kind: "import", file, name: modelNameOf(file.name, taken) });
    };
    const run = async (names: { name: string; title: string }) => {
        if (!task) return;
        if (task.kind === "import") {
            const made = await createFemModel(groupId, digitalTwinId, names, task.file, auth, setProgress).finally(() => setProgress(null));
            setSelectedId(made.id);
        } else if (task.kind === "copy") setSelectedId((await copyFemModel(groupId, task.model.id, names, auth)).id);
        else if (task.kind === "rename") await renameFemModel(groupId, task.model.id, names, auth);
        else await deleteFemModel(groupId, task.model.id, auth);
        setTask(null);
        await client.invalidateQueries({ queryKey });
    };
    const [downloading, setDownloading] = useState<string | null>(null);
    const download = async (model: FemModel) => {
        setProblem("");
        setDownloading(model.id);
        try {
            const url = URL.createObjectURL(await downloadFemModel(groupId, model.id, model.version.version, auth));
            const link = document.createElement("a");
            link.href = url;
            link.download = `${model.name}.json`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
        } catch (error) {
            setProblem(femJobError(error));
        }
        setDownloading(null);
    };
    const action = (label: string, icon: ReactNode, onClick: () => void, disabled = false) => (
        <Button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}>
            {icon}
        </Button>
    );

    return (
        <Page $top={top} data-testid="fem-models">
            <Panel>
                <PanelTitle>
                    <span>FEM models</span>
                    {canEdit && (
                        <Button type="button" $primary onClick={() => input.current?.click()} disabled={task !== null}>
                            <FileUp aria-hidden="true" /> Import
                        </Button>
                    )}
                    <input
                        ref={input}
                        type="file"
                        multiple
                        hidden
                        aria-label="Files of the FEM model"
                        accept={SOURCE_FILES}
                        onChange={(e) => {
                            const files = [...(e.target.files ?? [])];
                            e.target.value = "";
                            void choose(files);
                        }}
                    />
                </PanelTitle>
                <Scroll>
                    {problem && (
                        <Form as="div">
                            <p className="error" role="alert">
                                {problem}
                            </p>
                        </Form>
                    )}
                    {task && <TaskForm key={`${task.kind} ${task.kind === "import" ? task.file.name : task.model.id}`} task={task} taken={taken} run={run} onCancel={() => setTask(null)} progress={progress} />}
                    {list.isError && <Empty role="alert">{femJobError(list.error)}</Empty>}
                    {models.map((model) => {
                        const state = STATES[model.version.state];
                        const problems = model.version.problems.length;
                        return (
                            <Card key={model.id} $selected={model.id === selected?.id}>
                                <button type="button" aria-pressed={model.id === selected?.id} onClick={() => setSelectedId(model.id)}>
                                    <strong>{model.name}</strong>
                                    {model.title && <p>{model.title}</p>}
                                    <p>{modelLine(model) || model.version.sourceName}</p>
                                    {isOfPipeline(model) && <p>Made by the pipeline</p>}
                                    <p>
                                        <State $colour={state.colour}>
                                            {isPending(model) && <LoaderCircle aria-hidden="true" />}
                                            {state.text}
                                        </State>
                                        {model.version.state === "ready" && problems > 0 && ` · ${problems} ${problems === 1 ? "warning" : "warnings"}`}
                                        {` · version ${model.version.version}`}
                                        {canEdit && model.draft && " · with a draft"}
                                    </p>
                                    {isRunning(model.run?.state) && (
                                        <p>
                                            <State $colour={c.accentText}>
                                                <LoaderCircle aria-hidden="true" />
                                                {model.run?.state === "queued" ? "Waiting to be calculated" : `Calculating${model.run?.percent ? `: ${Math.round(model.run.percent)} %` : "…"}`}
                                            </State>
                                        </p>
                                    )}
                                </button>
                                {canEdit && model.id === selected?.id && (
                                    <div className="actions">
                                        {canBeSeen(model) && action("Download as JSON", <Download aria-hidden="true" />, () => void download(model), downloading !== null)}
                                        {canBeSeen(model) && action("Duplicate", <Copy aria-hidden="true" />, () => setTask({ kind: "copy", model }))}
                                        {!isOfPipeline(model) && action("Rename", <Pencil aria-hidden="true" />, () => setTask({ kind: "rename", model }))}
                                        {action("Delete", <Trash2 aria-hidden="true" />, () => setTask({ kind: "delete", model }))}
                                    </div>
                                )}
                            </Card>
                        );
                    })}
                </Scroll>
            </Panel>
            {selected && canBeSeen(selected) && (
                <ModelPage
                    key={selected.id}
                    groupId={groupId}
                    digitalTwinId={digitalTwinId}
                    model={selected}
                    canEdit={canEdit}
                    auth={auth}
                    slides={slides}
                    onNewSlide={onNewSlide}
                    onOpenSlide={onOpenSlide}
                    onModel={onModel}
                />
            )}
            {selected?.version.state === "failed" && (
                <Message>
                    <p>The model could not be read: {selected.version.error}</p>
                    {canEdit && meshingKind(selected.version.sourceName) && (
                        <div style={{ textAlign: "left" }}>
                            <FemModelMesh
                                key={selected.id}
                                sourceName={selected.version.sourceName}
                                meshing={selected.version.meshing ?? null}
                                onMesh={async (recipe: Meshing) => onModel(await meshFemModel(groupId, selected.id, recipe, "", auth))}
                            />
                        </div>
                    )}
                </Message>
            )}
            {selected && isPending(selected) && <Message>{selected.version.state === "uploading" ? "Its file has not arrived yet." : <MeshState job={selected.version.job} />}</Message>}
            {!selected && !list.isError && (
                <Message>
                    {list.isPending
                        ? "Reading the FEM models…"
                        : `This digital twin has no FEM models. ${canEdit ? "Import the two files that the femgo problemtype of GiD writes (<project>.dat and <project>-tree.xml), a .json with a model, a CAD file (.step, .brep, .xao) or a 3D scene (.glb), which are meshed here." : ""}`}
                </Message>
            )}
        </Page>
    );
};

export default FemModelsView;

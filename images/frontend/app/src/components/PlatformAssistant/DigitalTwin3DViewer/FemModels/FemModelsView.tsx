// The tab FEM Models of a digital twin (docs/modelos_fem.md): its models, the drawing of the one chosen and all its data.
import { FC, FormEvent, ReactNode, useCallback, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, FileUp, LoaderCircle, Maximize, Pencil, Trash2 } from "lucide-react";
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
    isPending,
    listFemModels,
    MODEL_NAME,
    modelNameOf,
    readFemModel,
    renameFemModel,
    sourceOf,
} from "./femModelsApi";
import FemModelData, { sizeText } from "./FemModelData";
import FemModelScene from "./FemModelScene";
import { ColourBy, colourOf, countOf, describeElement, highlightOf, unpackView } from "./modelView";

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
    color: ${c.text};
    font-family: Roboto, "Helvetica Neue", Arial, sans-serif;

    @media (max-width: 1000px) {
        grid-template-columns: minmax(0, 1fr);
        grid-auto-rows: minmax(300px, 70vh);
        overflow: auto;
    }
`;

const Panel = styled.div`
    position: relative;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid ${c.border};
    border-radius: 12px;
    background: ${c.surfaceSolid};
    overflow: hidden;
`;

const PanelTitle = styled.div`
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 4px 10px;
    box-sizing: border-box;
    border-bottom: 1px solid ${c.divider};
    font-size: 13px;
    font-weight: 500;

    > span:first-child {
        margin-right: auto;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
`;

const Scroll = styled.div`
    flex: 1;
    min-height: 0;
    overflow: auto;
`;

const Button = styled.button<{ $primary?: boolean; $danger?: boolean }>`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 28px;
    padding: 4px 10px;
    border: 1px solid ${c.border};
    border-radius: 6px;
    background: ${({ $primary, $danger }) => ($danger ? "#a3323a" : $primary ? c.accentStrong : c.raised)};
    color: ${c.text};
    font-size: 12px;
    cursor: pointer;
    ${focusRing}

    &:disabled {
        opacity: 0.5;
        cursor: default;
    }
    svg {
        width: 14px;
        height: 14px;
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

const Form = styled.form`
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 8px;
    padding: 10px;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.raised};
    font-size: 12px;

    label {
        display: flex;
        flex-direction: column;
        gap: 4px;
        color: ${c.textMuted};
    }
    input {
        padding: 6px 8px;
        border: 1px solid ${c.border};
        border-radius: 6px;
        background: ${c.field};
        color: ${c.text};
        font-size: 13px;
        ${focusRing}
    }
    p {
        margin: 0;
        overflow-wrap: anywhere;
    }
    .error {
        color: ${c.danger};
    }
    div {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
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

const STATES = {
    uploading: { text: "Uploading", colour: c.accentText },
    preparing: { text: "Preparing", colour: c.accentText },
    ready: { text: "Ready", colour: c.okText },
    invalid: { text: "With errors", colour: "#f6bd16" },
    failed: { text: "Not read", colour: c.danger },
};
const ORIGINS: Record<string, string> = { gid: "GiD", json: "JSON" };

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

const ModelPage: FC<{ groupId: Id; model: FemModel; auth: ApiAuth }> = ({ groupId, model, auth }) => {
    const { version } = model;
    const content = useQuery({
        // (a version does not change)
        queryKey: ["femModelContent", model.id, version.version],
        queryFn: () => readFemModel(groupId, model.id, version.version, auth),
        staleTime: Infinity,
        gcTime: 60_000,
        retry: 1,
    });
    const drawing = useMemo(() => (content.data ? unpackView(content.data.view) : null), [content.data]);
    const [colourBy, setColourBy] = useState<ColourBy>("group");
    const [options, setOptions] = useState({ edges: true, symbols: true, solid: true, loadCase: null as string | null });
    const [highlighted, setHighlighted] = useState<string | null>(null);
    const [picked, setPicked] = useState<number | null>(null);
    const [fitRequest, setFitRequest] = useState(0);
    const coloured = useMemo(() => (drawing && content.data ? colourOf(drawing, content.data.data, colourBy) : null), [drawing, content.data, colourBy]);
    const highlight = useMemo(() => (drawing && highlighted ? highlightOf(drawing, drawing.selections[highlighted]) : null), [drawing, highlighted]);
    const onPick = useCallback((element: number | null) => setPicked(element), []);

    if (content.isError) return <Message>{femJobError(content.error)}</Message>;
    if (!content.data || !drawing || !coloured) return <Message>Reading the model…</Message>;
    const chosen = highlighted ? drawing.selections[highlighted] : undefined;
    const cases = [...new Set(drawing.symbols.filter((s) => s.kind !== "supports").map((s) => s.case))];
    const check = (key: "edges" | "symbols" | "solid", label: string) => (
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
                            <option value="quality">Shape quality</option>
                        </select>
                    </label>
                    {check("edges", "Mesh")}
                    {check("solid", "Opaque")}
                    {drawing.symbols.length > 0 && check("symbols", "Loads and supports")}
                    {cases.length > 1 && (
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
                    <FemModelScene drawing={drawing} coloured={coloured} highlight={highlight} options={options} fitRequest={fitRequest} onPick={onPick} />
                    {coloured.legend.length > 0 && (
                        <Legend aria-label="Colours">
                            {coloured.legend.map((l) => (
                                <li key={l.label}>
                                    <i style={{ background: l.color }} />
                                    {l.label}
                                </li>
                            ))}
                        </Legend>
                    )}
                    {chosen ? (
                        <Picked role="status">
                            {highlighted}
                            {chosen.elements && ` · ${countOf(chosen.elements)} elements`}
                            {chosen.nodes && ` · ${countOf(chosen.nodes)} nodes`}
                            {chosen.boundary && ` · sides between ${countOf(chosen.boundary)} nodes`}
                            {!highlight && " · inside the solid, not in the drawing"}
                        </Picked>
                    ) : (
                        picked !== null && <Picked role="status">{describeElement(drawing, content.data.data, picked).join(" · ")}</Picked>
                    )}
                </div>
            </Panel>
            <Panel>
                <PanelTitle>
                    <span>Data of {model.name}</span>
                </PanelTitle>
                <Scroll>
                    <FemModelData
                        data={content.data.data}
                        summary={version.summary}
                        problems={version.problems}
                        selections={drawing.selections}
                        highlighted={highlighted}
                        onHighlight={setHighlighted}
                    />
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

const FemModelsView: FC<FemModelsViewProps> = ({ groupId, digitalTwinId, canEdit, auth, top }) => {
    const client = useQueryClient();
    const queryKey = ["femModels", digitalTwinId];
    const list = useQuery({
        queryKey,
        queryFn: () => listFemModels(groupId, digitalTwinId, auth),
        refetchInterval: (query) => (query.state.data?.some(isPending) ? 3000 : false),
    });
    const models = list.data ?? [];
    const [selectedId, setSelectedId] = useState<string | null>(null);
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
                        accept=".json,.zip,.dat,.xml"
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
                                    <p>
                                        <State $colour={state.colour}>
                                            {isPending(model) && <LoaderCircle aria-hidden="true" />}
                                            {state.text}
                                        </State>
                                        {model.version.state === "ready" && problems > 0 && ` · ${problems} ${problems === 1 ? "warning" : "warnings"}`}
                                    </p>
                                </button>
                                {canEdit && model.id === selected?.id && (
                                    <div className="actions">
                                        {canBeSeen(model) && action("Download as JSON", <Download aria-hidden="true" />, () => void download(model), downloading !== null)}
                                        {canBeSeen(model) && action("Duplicate", <Copy aria-hidden="true" />, () => setTask({ kind: "copy", model }))}
                                        {action("Rename", <Pencil aria-hidden="true" />, () => setTask({ kind: "rename", model }))}
                                        {action("Delete", <Trash2 aria-hidden="true" />, () => setTask({ kind: "delete", model }))}
                                    </div>
                                )}
                            </Card>
                        );
                    })}
                </Scroll>
            </Panel>
            {selected && canBeSeen(selected) && <ModelPage key={selected.id} groupId={groupId} model={selected} auth={auth} />}
            {selected?.version.state === "failed" && <Message>The model could not be read: {selected.version.error}</Message>}
            {selected && isPending(selected) && <Message>{selected.version.state === "uploading" ? "Its file has not arrived yet." : "The model is being prepared…"}</Message>}
            {!selected && !list.isError && (
                <Message>
                    {list.isPending
                        ? "Reading the FEM models…"
                        : `This digital twin has no FEM models. ${canEdit ? "Import the two files that the femgo problemtype of GiD writes (<project>.dat and <project>-tree.xml), or a .json with a model." : ""}`}
                </Message>
            )}
        </Page>
    );
};

export default FemModelsView;

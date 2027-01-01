// The calculations of a FEM model: a version is sent to fem_runner from here, and each one done can be put in a slide,
// repeated, pinned or deleted.
import { FC, FormEvent, useState } from "react";
import styled from "styled-components";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pin, PinOff, Play, Presentation, RotateCcw, ScrollText, Trash2, X } from "lucide-react";
import { panelColors as c } from "../AssistantPanel/controls";
import { cancelFemJob, duration, FemJob, femJobError, femJobMemory, femJobStateText } from "../Workspace/femJobsApi";
import { FemJobLog } from "../Workspace/FemRunnerPanel";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import { deleteFemModelRun, FemModel, FemModelRun, isRunning, listFemModelRuns, listShownRuns, MODEL_NAME, pinFemModelRun, runFemModel, showFemModelRun } from "./femModelsApi";
import { isTable, Parameters, readRunValues, valuesText } from "./modelParameters";
import { Button, Form } from "./parts";
import TableField from "./TableField";
import { asTable } from "./timeTable";

// a slide with a 3D Model panel: <slide id> or <slide id>:<frame id>
export interface ModelSlide {
    scope: string;
    title: string;
}

// in place of a scope: a slide that is made for the results
const NEW_SLIDE = "new slide";

const Card = styled.div`
    margin: 8px;
    padding: 8px 10px;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.raised};
    font-size: 12px;
    color: ${c.textMuted};
    overflow-wrap: anywhere;

    p {
        margin: 3px 0 0;
    }
    strong {
        font-size: 13px;
        font-weight: 500;
        color: ${c.text};
    }
    .error {
        color: ${c.danger};
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-top: 7px;
    }
    progress {
        width: 100%;
        height: 6px;
        accent-color: ${c.accent};
    }
`;

const sizeOf = (bytes: number): string => (bytes > 0 ? `results ${femJobMemory(bytes / 1024 / 1024)}` : "");

export const runLine = (r: FemModelRun): string =>
    [
        femJobStateText(r.state),
        r.wallSeconds > 0 ? duration(r.wallSeconds) : "",
        r.cpuSeconds > 0 ? `CPU ${duration(r.cpuSeconds)}` : "",
        r.peakMemoryMb > 0 ? `memory ${femJobMemory(r.peakMemoryMb)}` : "",
        r.results === "kept" ? sizeOf(r.resultBytes) : "",
    ]
        .filter(Boolean)
        .join(" · ");

// where results go: a slide, and their name there
const Where: FC<{ slides: ModelSlide[]; slide: string; fem: string; none?: string; onChange: (slide: string, fem: string) => void }> = ({ slides, slide, fem, none, onChange }) => (
    <>
        <label>
            Show the results in
            <select value={slide} onChange={(e) => onChange(e.target.value, fem)}>
                {none && <option value="">{none}</option>}
                {slides.map((s) => (
                    <option key={s.scope} value={s.scope}>
                        {s.title}
                    </option>
                ))}
                <option value={NEW_SLIDE}>A new slide</option>
            </select>
        </label>
        {slide && (
            <label>
                Name of the results in the slide
                <input value={fem} maxLength={40} onChange={(e) => onChange(slide, e.target.value)} />
            </label>
        )}
    </>
);

interface FemModelRunsProps {
    groupId: Id;
    digitalTwinId: Id;
    model: FemModel;
    // the version to calculate; 0: the draft, which is saved as one before
    version: number;
    // saves the draft, and returns its version
    onSave?: () => Promise<number>;
    // why the draft cannot be saved and calculated now ("": it can)
    notSaved?: string;
    // those of that version
    parameters?: Parameters;
    canEdit: boolean;
    // the version shown is a geometry without a mesh yet
    unmeshed?: boolean;
    auth: ApiAuth;
    slides: ModelSlide[];
    // makes a slide with a 3D Model panel, and returns its scope
    onNewSlide: (title: string) => Promise<string>;
    onOpenSlide: (scope: string) => void;
}

const NONE: Parameters = {};
const NAME_PROBLEM = "The name of the results must have from 1 to 40 letters, digits, _ and -";

const FemModelRuns: FC<FemModelRunsProps> = ({ groupId, digitalTwinId, model, version, onSave, notSaved = "", parameters = NONE, canEdit, unmeshed = false, auth, slides, onNewSlide, onOpenSlide }) => {
    const client = useQueryClient();
    const queryKey = ["femModelRuns", model.id];
    const list = useQuery({
        queryKey,
        queryFn: () => listFemModelRuns(groupId, model.id, auth),
        refetchInterval: (query) => (query.state.data?.some((r) => isRunning(r.state)) ? 3000 : 20_000),
    });
    const runs = list.data ?? [];
    const saved = runs.filter((r) => r.savedToSlide).length;
    const shown = useQuery({ queryKey: ["femModelShown", digitalTwinId, model.id, saved], queryFn: () => listShownRuns(groupId, digitalTwinId, auth) });
    const [where, setWhere] = useState({ slide: slides[0]?.scope ?? NEW_SLIDE, fem: model.name });
    const [minutes, setMinutes] = useState("");
    // what is written for each parameter; nothing: its value by default
    const [values, setValues] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState("");
    // what is open under a calculation
    const [open, setOpen] = useState<{ id: string; what: "log" | "show" | "delete" } | null>(null);
    const [target, setTarget] = useState(where);

    const act = async (what: () => Promise<unknown>) => {
        if (busy) return;
        setBusy(true);
        setProblem("");
        try {
            await what();
            setOpen(null);
        } catch (error) {
            setProblem(femJobError(error));
        }
        setBusy(false);
        void client.invalidateQueries({ queryKey });
        void client.invalidateQueries({ queryKey: ["femModelShown", digitalTwinId] });
        void client.invalidateQueries({ queryKey: ["femModels", digitalTwinId] });
    };
    // the slide chosen, made now if it is a new one: it stays chosen, so that trying again does not make another
    const slideFor = async (place: typeof where, choose: (place: typeof where) => void): Promise<string> => {
        if (place.slide !== NEW_SLIDE) return place.slide;
        const slide = await onNewSlide(model.title || model.name);
        choose({ ...place, slide });
        return slide;
    };
    const limit = minutes.trim() === "" ? 0 : Math.round(60 * Number(minutes));
    const run = readRunValues(parameters, values);
    const wrong =
        typeof run === "string" ? run : where.slide && !MODEL_NAME.test(where.fem) ? NAME_PROBLEM : Number.isFinite(limit) && limit >= 0 ? "" : "The time is a number of minutes";
    // (the summary of the last version and that of the one shown have the same mesh, and so nearly the same estimate)
    const estimate = (version === 0 ? model.draft?.summary.estimate : undefined) ?? model.version.summary.estimate;
    const refused = unmeshed ? "It has no mesh yet: mesh it in the tab Mesh." : version === 0 ? notSaved : "";
    const calculate = (e: FormEvent) => {
        e.preventDefault();
        if (wrong || refused || typeof run === "string") return;
        void act(async () => {
            const slide = await slideFor(where, setWhere);
            // (if the calculation is refused after that, the version stays and it is that one that is tried again)
            const made = version === 0 && onSave ? await onSave() : version;
            return runFemModel(groupId, model.id, { version: made, parameters: run.values, slide, ...(slide ? { fem: where.fem } : {}), maxSeconds: limit }, auth);
        });
    };
    const titleOf = (scope: string) => slides.find((s) => s.scope === scope)?.title ?? scope;
    const button = (label: string, icon: React.ReactNode, onClick: () => void, pressed?: boolean) => (
        <Button type="button" title={label} aria-label={label} aria-pressed={pressed} disabled={busy} onClick={onClick}>
            {icon}
        </Button>
    );
    const toggle = (id: string, what: "log" | "show" | "delete") => setOpen(open?.id === id && open.what === what ? null : { id, what });

    return (
        <>
            {canEdit && (
                <Form aria-label="Calculate" onSubmit={calculate}>
                    {Object.entries(parameters).map(([name, p]) => (
                        <label key={name}>
                            {p.label || name}
                            {p.unit && ` (${p.unit})`}
                            {isTable(p) ? (
                                <TableField
                                    label={p.label || name}
                                    text={values[name] ?? ""}
                                    placeholder="The table of the model. Another one: the time (s) and the value, two columns"
                                    empty={asTable(p.default)}
                                    onChange={(text) => setValues({ ...values, [name]: text })}
                                />
                            ) : (
                                <input value={values[name] ?? ""} placeholder={String(p.default)} onChange={(e) => setValues({ ...values, [name]: e.target.value })} />
                            )}
                        </label>
                    ))}
                    {Object.values(parameters).some((p) => !isTable(p)) && <p>Several values with commas (10, 20, 30) are calculated one after another, as a study.</p>}
                    <Where slides={slides} {...where} none="No slide yet" onChange={(slide, fem) => setWhere({ slide, fem })} />
                    <label>
                        Stop it after (minutes)
                        <input value={minutes} inputMode="decimal" placeholder="The limit of the server" onChange={(e) => setMinutes(e.target.value)} />
                    </label>
                    {estimate && (
                        <p>
                            About {femJobMemory(estimate.memoryMB)} of memory for {estimate.equations.toLocaleString("en")} equations, with the solver {estimate.solver}.
                        </p>
                    )}
                    {(wrong || refused) && <p>{wrong || refused}</p>}
                    {version === 0 && !wrong && !refused && <p>The draft is saved as version {model.version.version + 1}, and that one is calculated.</p>}
                    <div>
                        <Button type="submit" $primary disabled={busy || wrong !== "" || refused !== ""}>
                            <Play aria-hidden="true" /> {version > 0 ? `Calculate version ${version}` : "Save and calculate"}
                            {typeof run !== "string" && run.count > 1 ? `, ${run.count} times` : ""}
                        </Button>
                    </div>
                </Form>
            )}
            {(problem || list.isError) && (
                <Card>
                    <p className="error" role="alert">
                        {problem || femJobError(list.error)}
                    </p>
                </Card>
            )}
            {list.isSuccess && runs.length === 0 && <Card>This FEM model has not been calculated yet.</Card>}
            {runs.map((r) => {
                const places = (shown.data ?? []).filter((s) => s.jobId === r.id);
                const active = isRunning(r.state);
                const hasResults = r.state === "done" && r.results === "kept";
                return (
                    <Card key={r.id} data-testid={`run ${r.id}`}>
                        <strong>Version {r.version}</strong> · {new Date(r.createdAt).toLocaleString()}
                        {r.userName && ` · ${r.userName}`}
                        {r.source === "pipeline" && ` · ${r.nodeName || "FEM Runner"}`}
                        {Object.keys(r.parameters ?? {}).length > 0 && <p>{valuesText(r.parameters, parameters)}</p>}
                        <p>{runLine(r)}</p>
                        {r.state === "running" && <progress aria-label="Progress" max={100} value={r.percent ?? undefined} />}
                        {r.error && <p className="error">{r.error}</p>}
                        {r.saveError && <p className="error">Its results could not be put in the slide: {r.saveError}</p>}
                        {r.warnings.map((w, i) => (
                            <p key={i}>⚠ {w}</p>
                        ))}
                        {r.state === "done" && r.results === "removed" && <p>Its results are not kept any more: repeat it to have them.</p>}
                        <div className="actions">
                            {places.map((p) => (
                                <Button key={`${p.slide} ${p.fem}`} type="button" onClick={() => onOpenSlide(p.slide)}>
                                    <Presentation aria-hidden="true" /> Open {titleOf(p.slide)}
                                </Button>
                            ))}
                            {button("Log", <ScrollText aria-hidden="true" />, () => toggle(r.id, "log"), open?.id === r.id && open.what === "log")}
                            {canEdit && active && button("Cancel", <X aria-hidden="true" />, () => void act(() => cancelFemJob(groupId, r.id, auth)))}
                            {canEdit &&
                                hasResults &&
                                button("Show in a slide", <Presentation aria-hidden="true" />, () => {
                                    setTarget({ slide: r.slide || (slides[0]?.scope ?? NEW_SLIDE), fem: r.fem || model.name });
                                    toggle(r.id, "show");
                                })}
                            {canEdit &&
                                !active &&
                                button("Repeat", <RotateCcw aria-hidden="true" />, () =>
                                    void act(() => runFemModel(groupId, model.id, { repeat: r.id, slide: r.slide, ...(r.slide ? { fem: r.fem } : {}) }, auth)),
                                )}
                            {canEdit &&
                                hasResults &&
                                button(
                                    r.pinned ? "Do not keep always" : "Keep always",
                                    r.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />,
                                    () => void act(() => pinFemModelRun(groupId, r.id, !r.pinned, auth)),
                                    r.pinned,
                                )}
                            {canEdit && !active && button("Delete", <Trash2 aria-hidden="true" />, () => toggle(r.id, "delete"))}
                        </div>
                        {open?.id === r.id && open.what === "log" && <FemJobLog key={r.id} job={r as unknown as FemJob} groupId={groupId} auth={auth} />}
                        {open?.id === r.id && open.what === "show" && (
                            <Form
                                aria-label="Show in a slide"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    if (MODEL_NAME.test(target.fem)) void act(async () => showFemModelRun(groupId, r.id, { ...target, slide: await slideFor(target, setTarget) }, auth));
                                    else setProblem(NAME_PROBLEM);
                                }}
                            >
                                <Where slides={slides} {...target} onChange={(slide, fem) => setTarget({ slide, fem })} />
                                <div>
                                    <Button type="submit" $primary disabled={busy}>
                                        Show
                                    </Button>
                                </div>
                            </Form>
                        )}
                        {open?.id === r.id && open.what === "delete" && (
                            <Form aria-label="Delete the calculation" onSubmit={(e) => (e.preventDefault(), void act(() => deleteFemModelRun(groupId, r.id, auth)))}>
                                <p>This calculation and its results will be deleted. {places.length > 0 && "The slides that show them keep their copy."}</p>
                                <div>
                                    <Button type="submit" $danger disabled={busy}>
                                        Delete
                                    </Button>
                                </div>
                            </Form>
                        )}
                    </Card>
                );
            })}
        </>
    );
};

export default FemModelRuns;

// The mesh of a FEM model: how the geometry it comes from (a CAD file or a 3D scene) is meshed, the names of its solids,
// faces, edges and points, which are groups of the model as those of GiD, and another file for the model. The data stay, by their groups.
import { FC, lazy, ReactNode, Suspense, useRef, useState } from "react";
import styled from "styled-components";
import { Braces, FileUp, Grid3x3, Plus, Trash2 } from "lucide-react";
import { panelColors as c } from "../AssistantPanel/controls";
import { femJobError } from "../Workspace/femJobsApi";
import { FemModelSummary, FemModelVersion, SOURCE_FILES, sourceOf } from "./femModelsApi";
import type { Json } from "./modelData";
import { readQuantity } from "./modelEdit";
import {
    CadMeshing,
    ChosenParts,
    Geometry,
    GeometryEntity,
    groupNameProblem,
    Meshing,
    meshingKind,
    namesOfCad,
    PART_KINDS,
    PartKind,
    partKindOf,
    refOf,
    removeGroup,
    SceneMeshing,
    tellsUnit,
    withEntry,
    withOption,
} from "./modelMesh";
import { Button, Form } from "./parts";

const JsonForm = lazy(() => import("./JsonForm"));

const Named = styled.fieldset`
    margin: 0;
    padding: 6px 8px 8px;
    border: 1px solid ${c.border};
    border-radius: 6px;
    display: flex;
    flex-direction: column;
    gap: 6px;

    legend {
        padding: 0 4px;
        color: ${c.text};
        overflow-wrap: anywhere;
    }
    small {
        color: ${c.textMuted};
        overflow-wrap: anywhere;
    }
`;

const Check = styled.span`
    display: flex;
    align-items: center;
    gap: 6px;
    color: ${c.text};
`;

// what is being done to prepare a model
export const MeshState: FC<{ job: FemModelVersion["job"] }> = ({ job }) => (
    <span role="status">
        {!job
            ? "The model is being prepared…"
            : job.state === "queued"
              ? "Waiting for fem_runner to prepare the model…"
              : `fem_runner is preparing the model${job.startedAt ? ` since ${new Date(job.startedAt).toLocaleTimeString()}` : ""}…`}
    </span>
);

// A length (m), which may be written in another unit; empty: the one by default
const Length: FC<{ label: string; name?: string; value: number | undefined; placeholder?: string; onChange: (value: number | undefined) => void }> = ({
    label,
    name = label,
    value,
    placeholder = "Automatic",
    onChange,
}) => {
    const [text, setText] = useState<string | null>(null);
    const [wrong, setWrong] = useState(false);
    const done = () => {
        if (text === null) return;
        const read = text.trim() === "" ? undefined : readQuantity(text, "m");
        const bad = read === null || (read !== undefined && read < 0);
        setWrong(bad);
        if (bad) return;
        onChange(read || undefined);
        setText(null);
    };
    return (
        <label>
            {label}
            <input
                aria-label={name}
                aria-invalid={wrong}
                value={text ?? (value ? `${value} m` : "")}
                placeholder={placeholder}
                onChange={(e) => setText(e.target.value)}
                onBlur={done}
            />
            {wrong && (
                <span className="error" role="alert">
                    Write a length: 0.05, 50 mm…
                </span>
            )}
        </label>
    );
};

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

const NO_PARTS: ChosenParts = { kind: "faces", tags: [] };
const KIND_TITLES: Record<PartKind, string> = { faces: "Faces and solids", edges: "Edges", points: "Points" };
const ONE: Record<PartKind | "solids", string> = { faces: "face", edges: "edge", points: "point", solids: "solid" };

interface CadProps {
    recipe: CadMeshing;
    sourceName: string;
    geometry: Geometry | undefined;
    parts: ChosenParts;
    onParts: (parts: ChosenParts) => void;
    onChange: (recipe: CadMeshing) => void;
}

const CadForm: FC<CadProps> = ({ recipe: m, sourceName, geometry: g, parts, onParts, onChange }) => {
    const [name, setName] = useState("");
    const names = namesOfCad(g, m);
    const { kind } = parts;
    const chosen = (g?.[kind] ?? []).filter((e) => parts.tags.includes(e.tag));
    const none = () => onParts({ kind, tags: [] });
    // (a solid is chosen by any of its faces)
    const solidTags = new Set(kind === "faces" ? chosen.flatMap((f) => f.solids ?? []) : []);
    const solids = (g?.solids ?? []).filter((s) => solidTags.has(s.tag));
    const problem = name === "" ? "" : groupNameProblem(name, names);
    const give = (what: PartKind | "solids", entities: GeometryEntity[]) => {
        onChange(withEntry(m, "groups", name.trim(), { [what]: entities.map(refOf) }));
        setName("");
        none();
    };
    const extend = (group: string) => {
        const old = m.groups?.[group]?.[kind] ?? [];
        const more = chosen.filter((f) => !old.some((x) => x.tag === f.tag)).map(refOf);
        onChange(withEntry(m, "groups", group, { [kind]: [...old, ...more] }));
        none();
    };
    const listed = [...new Set([...Object.keys(m.groups ?? {}), ...Object.keys(m.sizes ?? {})])];
    const others = names.filter((n) => !listed.includes(n));
    // (a group without a size yet, that the Editor asked for)
    const [opened, setOpened] = useState<string[]>([]);
    return (
        <>
            <label>
                Elements
                <select value={m.element ?? "TETRA10"} onChange={(e) => onChange(withOption(m, "element", e.target.value === "TETRA10" ? "" : e.target.value))}>
                    <option value="TETRA10">Solid: TETRA10 (recommended)</option>
                    <option value="TETRA4">Solid: TETRA4 (stiffer, lighter)</option>
                    <option value="SHELL3D">Surfaces: plates and shells</option>
                </select>
            </label>
            <Length label="Size of the elements" value={m.size} placeholder={g?.size ? `Automatic (${Number(g.size.toPrecision(3))} m)` : undefined} onChange={(v) => onChange(withOption(m, "size", v))} />
            {!tellsUnit(sourceName) && (
                <label>
                    Unit of the file
                    <select value={m.unit ?? "m"} onChange={(e) => onChange(withOption(m, "unit", e.target.value === "m" ? "" : e.target.value))}>
                        {["m", "cm", "mm", "in"].map((unit) => (
                            <option key={unit}>{unit}</option>
                        ))}
                    </select>
                </label>
            )}
            <label>
                Elements around a whole circle (0: none asked for)
                <input
                    type="number"
                    min={0}
                    max={200}
                    value={m.curvature ?? 0}
                    onChange={(e) => onChange(withOption(m, "curvature", Math.min(200, Math.max(0, Math.round(Number(e.target.value) || 0)))))}
                />
            </label>
            {(g?.solids?.length ?? 0) > 1 && (
                <Check as="label" style={{ flexDirection: "row" }}>
                    <input type="checkbox" checked={m.separate ?? false} onChange={(e) => onChange(withOption(m, "separate", e.target.checked))} />
                    Keep apart the solids that touch
                </Check>
            )}
            {g && (
                <Named aria-label="Names of the geometry">
                    <legend>New group</legend>
                    <label>
                        Choose in the drawing
                        <select value={kind} onChange={(e) => onParts({ kind: e.target.value as PartKind, tags: [] })}>
                            {PART_KINDS.map((k) => (
                                <option key={k} value={k}>
                                    {KIND_TITLES[k]}
                                </option>
                            ))}
                        </select>
                    </label>
                    <small>
                        {(g[kind]?.length ?? 0) === 0
                            ? `The ${kind} of this geometry are not known: mesh again to choose them.`
                            : chosen.length === 0
                              ? `Click on the ${kind} in the drawing to choose them. The geometry has ${plural(g[kind]?.length ?? 0, ONE[kind])}${kind === "faces" ? ` and ${plural(g.solids?.length ?? 0, "solid")}` : ""}.`
                              : `Chosen: ${plural(chosen.length, ONE[kind])} (${chosen.map((e) => e.group ?? e.tag).join(", ")})${kind === "faces" ? `, of ${plural(solids.length, "solid")}` : ""}.`}
                    </small>
                    {chosen.length > 0 && (
                        <>
                            <input aria-label="Name of the group" placeholder="Name: support, load…" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
                            {problem && (
                                <span className="error" role="alert">
                                    {problem}
                                </span>
                            )}
                            <div>
                                <Button type="button" onClick={none}>
                                    None
                                </Button>
                                {solids.length > 0 && (
                                    <Button type="button" disabled={!name.trim() || problem !== ""} onClick={() => give("solids", solids)}>
                                        Name {solids.length === 1 ? "its solid" : "their solids"}
                                    </Button>
                                )}
                                <Button type="button" $primary disabled={!name.trim() || problem !== ""} onClick={() => give(kind, chosen)}>
                                    Name the {chosen.length === 1 ? ONE[kind] : kind}
                                </Button>
                            </div>
                        </>
                    )}
                </Named>
            )}
            {[...listed, ...opened.filter((n) => !listed.includes(n))].map((group) => {
                const own = m.groups?.[group];
                const size = m.sizes?.[group];
                const ownKind = own && partKindOf(own);
                const what = !own ? "of the file" : ownKind ? plural(own[ownKind]?.length ?? 0, ONE[ownKind]) : plural(own.solids?.length ?? 0, "solid");
                return (
                    <Named key={group} aria-label={group}>
                        <legend>
                            {group} · {what}
                        </legend>
                        <Length
                            label="Size of its elements"
                            name={`Size of the elements of ${group}`}
                            value={size?.size}
                            placeholder="The general one"
                            onChange={(v) => onChange(withEntry(m, "sizes", group, v ? { ...size, size: v } : undefined))}
                        />
                        {size && !own?.solids && (
                            <Length
                                label="It grows to the general size over"
                                name={`Distance of the size of ${group}`}
                                value={size.distance}
                                placeholder="10 times the size"
                                onChange={(v) => onChange(withEntry(m, "sizes", group, { size: size.size, ...(v ? { distance: v } : {}) }))}
                            />
                        )}
                        {own && (
                            <div>
                                {ownKind && g && (
                                    <Button type="button" onClick={() => onParts({ kind: ownKind, tags: own[ownKind]?.map((e) => e.tag) ?? [] })}>
                                        Show
                                    </Button>
                                )}
                                {ownKind === kind && chosen.length > 0 && (
                                    <Button type="button" onClick={() => extend(group)}>
                                        <Plus aria-hidden="true" /> The chosen ones
                                    </Button>
                                )}
                                <Button type="button" aria-label={`Remove the group ${group}`} title="Remove the group" onClick={() => onChange(removeGroup(m, group))}>
                                    <Trash2 aria-hidden="true" />
                                </Button>
                            </div>
                        )}
                    </Named>
                );
            })}
            {others.length > 0 && (
                <label>
                    Another size for a group
                    <select value="" onChange={(e) => setOpened([...opened, e.target.value])}>
                        <option value="">Choose it…</option>
                        {others.map((n) => (
                            <option key={n}>{n}</option>
                        ))}
                    </select>
                </label>
            )}
        </>
    );
};

const ROLES: Record<string, string> = { frame: "Beam", shell: "Plate or shell", surface: "Its surface, as a shell", solid: "Solid", rigid: "Rigid block", ignore: "Left out" };
const OBJECTS = 50;

const SceneForm: FC<{ recipe: SceneMeshing; geometry: Geometry | undefined; onChange: (recipe: SceneMeshing) => void }> = ({ recipe: m, geometry: g, onChange }) => {
    const [shown, setShown] = useState(OBJECTS);
    const objects = g?.objects ?? [];
    return (
        <>
            <Length label="Size of the plates and shells" value={m.shellSize} onChange={(v) => onChange(withOption(m, "shellSize", v))} />
            <Check as="label" style={{ flexDirection: "row" }}>
                <input type="checkbox" checked={m.solids ?? false} onChange={(e) => onChange(withOption(m, "solids", e.target.checked))} />
                Mesh the blocks as solids, not as rigid ones
            </Check>
            <Length label="Size of the solids" value={m.solidSize} onChange={(v) => onChange(withOption(m, "solidSize", v))} />
            {g?.missing && g.missing.length > 0 && <p className="error">Still to give: {g.missing.join("; ")}</p>}
            {objects.slice(0, shown).map((o) => (
                <Named key={o.name} aria-label={o.name}>
                    <legend>{o.name}</legend>
                    <small>
                        {[ROLES[o.role === "ignored" ? "ignore" : o.role] ?? o.role, o.size.map((v) => Number(v.toPrecision(3))).join(" × ") + " m", o.elements && plural(o.elements, "element"), o.note]
                            .filter(Boolean)
                            .join(" · ")}
                    </small>
                    <label>
                        Taken as
                        <select aria-label={`What ${o.name} is taken as`} value={m.roles?.[o.name] ?? ""} onChange={(e) => onChange(withEntry(m, "roles", o.name, e.target.value || undefined))}>
                            <option value="">By its sizes</option>
                            {Object.entries(ROLES).map(([role, text]) => (
                                <option key={role} value={role}>
                                    {text}
                                </option>
                            ))}
                        </select>
                    </label>
                    {o.role === "shell" && (
                        <Length
                            label="Thickness"
                            name={`Thickness of ${o.name}`}
                            value={m.thicknesses?.[o.name]}
                            placeholder={o.section?.t ? `The drawn one (${Number(o.section.t.toPrecision(3))} m)` : "To give"}
                            onChange={(v) => onChange(withEntry(m, "thicknesses", o.name, v))}
                        />
                    )}
                    {(o.role === "shell" || o.role === "solid") && (
                        <Length label="Size of its elements" name={`Size of the elements of ${o.name}`} value={m.meshSizes?.[o.name]} placeholder="The general one" onChange={(v) => onChange(withEntry(m, "meshSizes", o.name, v))} />
                    )}
                </Named>
            ))}
            {objects.length > shown && (
                <Button type="button" onClick={() => setShown(shown + OBJECTS)}>
                    Show more ({objects.length - shown} left)
                </Button>
            )}
        </>
    );
};

const OtherFile: FC<{ onFile: (file: File, keep: "platform" | "file") => Promise<void>; progress: number | null }> = ({ onFile, progress }) => {
    const input = useRef<HTMLInputElement>(null);
    const [file, setFile] = useState<File | null>(null);
    const [keep, setKeep] = useState<"platform" | "file">("platform");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const choose = async (files: File[]) => {
        if (files.length === 0) return;
        setError("");
        try {
            const source = await sourceOf(files);
            if (typeof source === "string") setError(source);
            else setFile(source);
        } catch (reason) {
            setError(femJobError(reason));
        }
    };
    const send = async () => {
        if (!file || busy) return;
        setBusy(true);
        setError("");
        try {
            await onFile(file, meshingKind(file.name) ? "platform" : keep);
        } catch (reason) {
            setError(femJobError(reason));
        }
        setBusy(false);
    };
    return (
        <Form
            aria-label="Another file"
            onSubmit={(e) => {
                e.preventDefault();
                void send();
            }}
        >
            <p>
                <b>Import again</b>: the file of this model corrected in its program. It goes to the draft.
            </p>
            {file && <p>{file.name}</p>}
            {file && !meshingKind(file.name) && (
                <label>
                    Materials, loads and other data
                    <select value={keep} onChange={(e) => setKeep(e.target.value as typeof keep)}>
                        <option value="platform">Those of the platform</option>
                        <option value="file">Those of the file</option>
                    </select>
                </label>
            )}
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
            {busy && progress !== null && <p role="status">Uploading: {Math.round(100 * progress)} %</p>}
            <input
                ref={input}
                type="file"
                multiple
                hidden
                aria-label="Corrected file of the FEM model"
                accept={SOURCE_FILES}
                onChange={(e) => {
                    const files = [...(e.target.files ?? [])];
                    e.target.value = "";
                    void choose(files);
                }}
            />
            <div>
                <Button type="button" onClick={() => input.current?.click()} disabled={busy}>
                    <FileUp aria-hidden="true" /> Choose the file
                </Button>
                {file && (
                    <Button type="submit" $primary disabled={busy}>
                        Import it
                    </Button>
                )}
            </div>
        </Form>
    );
};

interface FemModelMeshProps {
    sourceName: string;
    meshing: Meshing | null;
    geometry?: Geometry;
    kept?: FemModelSummary["kept"];
    // the mesh that is being made
    state?: ReactNode;
    // what is chosen in the drawing
    parts?: ChosenParts;
    onParts?: (parts: ChosenParts) => void;
    progress?: number | null;
    // without them it is only read
    onMesh?: (meshing: Meshing) => Promise<void>;
    onFile?: (file: File, keep: "platform" | "file") => Promise<void>;
}

const FemModelMesh: FC<FemModelMeshProps> = ({ sourceName, meshing, geometry, kept, state, parts = NO_PARTS, onParts = () => undefined, progress = null, onMesh, onFile }) => {
    const kind = meshingKind(sourceName);
    const [recipe, setRecipe] = useState<Meshing>(meshing ?? {});
    const [json, setJson] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const mesh = async () => {
        if (!onMesh || !kind || busy) return;
        setBusy(true);
        setError("");
        try {
            await onMesh({ [kind]: recipe[kind] ?? {} });
        } catch (reason) {
            setError(femJobError(reason));
        }
        setBusy(false);
    };
    return (
        <>
            <Form as="section" aria-label="Origin of the mesh">
                <p>File: {sourceName}</p>
                {state && <p>{state}</p>}
                {!kind && <p>The mesh comes in the file. To change it, correct it in its program and import it again.</p>}
                {kept?.missing && kept.missing.length > 0 && <p>Groups that are no longer in the mesh, and have data: {kept.missing.map((m) => m.name).join(", ")}. Say where their data go in Data.</p>}
                {kept?.added && kept.added.length > 0 && <p>New groups: {kept.added.join(", ")}.</p>}
            </Form>
            {kind && (
                <Form
                    aria-label="How it is meshed"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void mesh();
                    }}
                >
                    <fieldset disabled={!onMesh || busy} style={{ display: "contents" }}>
                        {kind === "cad" ? (
                            <CadForm recipe={recipe.cad ?? {}} sourceName={sourceName} geometry={geometry} parts={parts} onParts={onParts} onChange={(cad) => setRecipe({ cad })} />
                        ) : (
                            <SceneForm recipe={recipe.scene ?? {}} geometry={geometry} onChange={(scene) => setRecipe({ scene })} />
                        )}
                    </fieldset>
                    {error && (
                        <p className="error" role="alert">
                            {error}
                        </p>
                    )}
                    {onMesh && (
                        <>
                            <p>The materials, loads and supports stay in the groups with the same name. The new mesh goes to the draft.</p>
                            <div>
                                <Button type="button" onClick={() => setJson(!json)} disabled={busy}>
                                    <Braces aria-hidden="true" /> As JSON
                                </Button>
                                <Button type="submit" $primary disabled={busy}>
                                    <Grid3x3 aria-hidden="true" /> {geometry ? "Mesh again" : "Mesh"}
                                </Button>
                            </div>
                        </>
                    )}
                </Form>
            )}
            {json && kind && onMesh && (
                <Suspense fallback={null}>
                    <JsonForm
                        label="How it is meshed"
                        value={(recipe[kind] ?? {}) as Json}
                        object
                        onSave={(next) => {
                            setRecipe({ [kind]: next } as Meshing);
                            setJson(false);
                        }}
                        onCancel={() => setJson(false)}
                    />
                </Suspense>
            )}
            {onFile && <OtherFile onFile={onFile} progress={progress} />}
        </>
    );
};

export default FemModelMesh;

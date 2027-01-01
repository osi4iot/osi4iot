// The mesh of a FEM model: how the geometry it comes from (a CAD file or a 3D scene) is meshed, and another file for the
// model. The data stay, by their groups (FemModelGroups.tsx).
import { FC, lazy, ReactNode, Suspense, useRef, useState } from "react";
import styled from "styled-components";
import { Braces, FileUp, Grid3x3, RefreshCw } from "lucide-react";
import { panelColors as c } from "../AssistantPanel/controls";
import { femJobError } from "../Workspace/femJobsApi";
import { FemModelSummary, FemModelVersion, SOURCE_FILES, sourceOf } from "./femModelsApi";
import type { Json } from "./modelData";
import { readQuantity } from "./modelEdit";
import { CadMeshing, Geometry, Meshing, meshingKind, namesOfGeometry, PartKind, partKindOf, SceneMeshing, tellsUnit, withEntry, withOption } from "./modelMesh";
import { Button, Form, Named } from "./parts";

const JsonForm = lazy(() => import("./JsonForm"));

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

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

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

interface CadProps {
    recipe: CadMeshing;
    sourceName: string;
    geometry: Geometry | undefined;
    onChange: (recipe: CadMeshing) => void;
}

const CadForm: FC<CadProps> = ({ recipe: m, sourceName, geometry: g, onChange }) => {
    const names = namesOfGeometry(g, m);
    // (a group without a size yet, that the Editor asked for)
    const [opened, setOpened] = useState<string[]>([]);
    const listed = [...new Set([...Object.keys(m.sizes ?? {}), ...opened])].filter((n) => names.includes(n) || m.sizes?.[n]);
    const others = names.filter((n) => !listed.includes(n));
    const kindOf = (group: string): PartKind | undefined => (m.groups?.[group] ? partKindOf(m.groups[group]) : g?.groups?.[group]?.kind);
    return (
        <>
            {(!g || g.solids?.length || m.element) && (
                <label>
                    Elements of the solids
                    <select value={m.element ?? "TETRA10"} onChange={(e) => onChange(withOption(m, "element", e.target.value === "TETRA10" ? "" : e.target.value))}>
                        <option value="TETRA10">Quadratic: TETRA10 (recommended)</option>
                        <option value="TETRA4">Linear: TETRA4 (stiffer, lighter)</option>
                        {m.element === "SHELL3D" && <option value="SHELL3D">None: their surfaces, as shells</option>}
                    </select>
                </label>
            )}
            <small>What is meshed is what has Properties in Data: volumes with Solids, surfaces with Shells or Membranes, lines with Bars.</small>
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
            {listed.map((group) => {
                const size = m.sizes?.[group];
                return (
                    <Named key={group} aria-label={group}>
                        <legend>{group}</legend>
                        <Length
                            label="Size of its elements"
                            name={`Size of the elements of ${group}`}
                            value={size?.size}
                            placeholder="The general one"
                            onChange={(v) => onChange(withEntry(m, "sizes", group, v ? { ...size, size: v } : undefined))}
                        />
                        {size && kindOf(group) !== "solids" && (
                            <Length
                                label="It grows to the general size over"
                                name={`Distance of the size of ${group}`}
                                value={size.distance}
                                placeholder="10 times the size"
                                onChange={(v) => onChange(withEntry(m, "sizes", group, { size: size.size, ...(v ? { distance: v } : {}) }))}
                            />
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

const SceneForm: FC<{ recipe: SceneMeshing; geometry: Geometry | undefined; pending: boolean; onChange: (recipe: SceneMeshing) => void }> = ({ recipe: m, geometry: g, pending, onChange }) => {
    const [shown, setShown] = useState(OBJECTS);
    const objects = g?.objects ?? [];
    return (
        <>
            <small>Each object is a bar (its line), a plate or a shell (its middle surface), a solid or a rigid block (a point with its mass). To change what one is, choose it below and update the geometry before giving it data.</small>
            <Length label="Size of the plates and shells" value={m.shellSize} onChange={(v) => onChange(withOption(m, "shellSize", v))} />
            <Check as="label" style={{ flexDirection: "row" }}>
                <input type="checkbox" checked={m.solids ?? false} onChange={(e) => onChange(withOption(m, "solids", e.target.checked))} />
                Mesh the blocks as solids, not as rigid ones
            </Check>
            <Length label="Size of the solids" value={m.solidSize} onChange={(v) => onChange(withOption(m, "solidSize", v))} />
            {pending && g?.missing && g.missing.length > 0 && <p className="error">Still to give: {g.missing.join("; ")}</p>}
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
    // the model has errors: what its mesher could not know is said, as it may be one of them
    pending?: boolean;
    kept?: FemModelSummary["kept"];
    // the mesh that is being made
    state?: ReactNode;
    // the groups of the geometry now: they are made in the tab Groups
    groups?: CadMeshing["groups"];
    progress?: number | null;
    // without them it is only read
    // alone: the geometry is read again with other options, without a mesh
    onMesh?: (meshing: Meshing, alone?: boolean) => Promise<void>;
    onFile?: (file: File, keep: "platform" | "file") => Promise<void>;
}

const FemModelMesh: FC<FemModelMeshProps> = ({ sourceName, meshing, geometry, pending = false, kept, state, groups, progress = null, onMesh, onFile }) => {
    const kind = meshingKind(sourceName);
    const [own, setRecipe] = useState<Meshing>(meshing ?? {});
    const recipe: Meshing = kind ? { [kind]: { ...own[kind], groups: groups ?? own[kind]?.groups } } : own;
    const unmeshed = geometry?.unmeshed === true;
    const [json, setJson] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const mesh = async (alone = false) => {
        if (!onMesh || !kind || busy) return;
        setBusy(true);
        setError("");
        try {
            await onMesh({ [kind]: recipe[kind] ?? {} }, alone);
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
                {unmeshed && <p>It is not meshed yet. The groups and their data are given on the geometry; then it is meshed here, and calculated.</p>}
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
                            <CadForm recipe={recipe.cad ?? {}} sourceName={sourceName} geometry={geometry} onChange={(cad) => setRecipe({ cad })} />
                        ) : (
                            <SceneForm recipe={recipe.scene ?? {}} geometry={geometry} pending={pending} onChange={(scene) => setRecipe({ scene })} />
                        )}
                    </fieldset>
                    {error && (
                        <p className="error" role="alert">
                            {error}
                        </p>
                    )}
                    {onMesh && (
                        <>
                            <p>{!geometry ? "Its geometry is read again." : "The materials, loads and supports stay in their groups. The mesh goes to the draft."}</p>
                            <div>
                                <Button type="button" onClick={() => setJson(!json)} disabled={busy}>
                                    <Braces aria-hidden="true" /> As JSON
                                </Button>
                                {kind === "scene" && unmeshed && (
                                    <Button type="button" onClick={() => void mesh(true)} disabled={busy} title="Draws the geometry again with what each object is taken as here, without a mesh yet">
                                        <RefreshCw aria-hidden="true" /> Update the geometry
                                    </Button>
                                )}
                                <Button type="submit" $primary disabled={busy}>
                                    <Grid3x3 aria-hidden="true" /> {!geometry ? "Read again" : geometry && !unmeshed ? "Mesh again" : "Mesh"}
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

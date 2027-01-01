// All the data of a FEM model: its mesh and each of its data, in the tree of GiD, and its groups (for FemModelGroups.tsx).
// What selects a part of the mesh is highlighted in the 3D view when it is clicked. An Editor changes the data there: each
// value in its field, with its units, what is added with a form, and anything as JSON.
import { FC, ReactNode, Suspense, useContext, useMemo, useState } from "react";
import { Braces, CircleAlert, Plus, TriangleAlert } from "lucide-react";
import type { FemModelSummary } from "./femModelsApi";
import DataTree, { OptionForm } from "./DataTree";
import { OPTIONS, isShown, kindOfGroup, notHere } from "./treeOptions";
import { Json, otherData } from "./modelData";
import { AddField, addKinds, Data, valueAt } from "./modelEdit";
import ModelParameters from "./ModelParameters";
import { parametersOf } from "./modelParameters";
import { Condition, ModelGroup, alsoWith, conditionsOf, groupsOf } from "./modelGroups";
import { Geometry, PART_KINDS, partsText } from "./modelMesh";
import { Bar, FemModelDataProps, Fold, HighlightContext, Item, JsonForm, ModelDataProvider, More, Note, PAGE, Problem, Row, Suggested, Value, countOfValue, measureText, rounded, sizeText } from "./modelValues";
import { Button, Form } from "./parts";

// A history that is kept, with its form
const AddHistory: FC = () => {
    const { data, names, dim, onChange } = useContext(HighlightContext);
    const [kindTitle, setKindTitle] = useState<string | null>(null);
    const [values, setValues] = useState<Record<string, string>>({});
    const [error, setError] = useState("");
    const kinds = useMemo(() => addKinds(data, names, dim), [data, names, dim]);
    if (!onChange || kinds.length === 0) return null;
    const kind = kinds.find((k) => k.title === kindTitle);
    const valueOf = (field: AddField) => values[field.key] ?? field.first ?? field.options?.[0] ?? "";
    const open = (title: string | null) => {
        setKindTitle(title);
        setValues({});
        setError("");
    };
    if (!kind) {
        return (
            <Bar $depth={0}>
                {kinds.map((k) => (
                    <Button key={k.title} type="button" onClick={() => open(k.title)}>
                        <Plus aria-hidden="true" /> {k.title}
                    </Button>
                ))}
            </Bar>
        );
    }
    return (
        <Form
            aria-label={`Add: ${kind.title}`}
            onSubmit={(e) => {
                e.preventDefault();
                const made = kind.make(data, Object.fromEntries(kind.fields.map((f) => [f.key, valueOf(f).trim()])));
                if (typeof made === "string") return setError(made);
                onChange(made);
                open(null);
            }}
        >
            <p>
                <b>{kind.title}</b>
            </p>
            {kind.fields.map((field) => {
                const set = (text: string) => setValues({ ...values, [field.key]: text });
                return (
                    <label key={field.key}>
                        {field.label}
                        {field.options && !field.free ? (
                            <select value={valueOf(field)} onChange={(e) => set(e.target.value)}>
                                {field.options.map((o) => (
                                    <option key={o} value={o}>
                                        {o || "None"}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <Suggested
                                label={field.label}
                                value={valueOf(field)}
                                options={field.options ?? []}
                                                                onChange={set}
                            />
                        )}
                    </label>
                );
            })}
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
            <div>
                <Button type="button" onClick={() => open(null)}>
                    Cancel
                </Button>
                <Button type="submit" $primary>
                    Add
                </Button>
            </div>
        </Form>
    );
};

// the material or the section of a group, which is changed there; the others that have it change too, and it says which
const OfGroup: FC<{ of: Condition; kind: "material" | "section" }> = ({ of, kind }) => {
    const { data } = useContext(HighlightContext);
    const name = of[kind];
    const path = `${kind}s.${name}`;
    const value = name === undefined ? undefined : valueAt(data, path);
    if (name === undefined || value === undefined) return null;
    const others = alsoWith(data, kind, name, of.path);
    return (
        <>
            <Value name={`${kind === "material" ? "Material" : "Section"} ${name}`} value={value} path={path} depth={2} />
            {others.length > 0 && <Note $depth={2}>Also of {others.join(", ")}: what is changed in it changes them.</Note>}
        </>
    );
};

// What can be given to a group: the options of the tree for its parts
const GiveTo: FC<{ group: string }> = ({ group }) => {
    const { tree } = useContext(HighlightContext);
    const [title, setTitle] = useState<string | null>(null);
    const options = useMemo(() => OPTIONS.filter((o) => isShown(o, tree) && !notHere(o, tree) && kindOfGroup(o, group, tree)), [tree, group]);
    const option = options.find((o) => o.title === title);
    if (option) return <OptionForm option={option} group={group} onDone={() => setTitle(null)} />;
    return (
        <Bar $depth={0}>
            {options.map((o) => (
                <Button key={o.title} type="button" title={o.help} onClick={() => setTitle(o.title)}>
                    <Plus aria-hidden="true" /> {o.title}
                </Button>
            ))}
        </Bar>
    );
};

const countsOf = (g: ModelGroup): (string | false | 0)[] => [
    g.elements && `${g.elements} elements`,
    g.faces && `${g.faces} faces`,
    g.lines && `${g.lines} lines`,
    !g.elements && !g.faces && !g.lines && g.nodes && `${g.nodes} nodes`,
];

const GroupItem: FC<{ group: ModelGroup; geometry?: Geometry; actions?: ReactNode }> = ({ group: g, geometry, actions }) => {
    const { data, onChange } = useContext(HighlightContext);
    const conditions = useMemo(() => conditionsOf(data, g.name), [data, g.name]);
    const of = geometry?.groups?.[g.name];
    const size = [
        of && partsText(of.tags.length, of.kind),
        // (the elements of a geometry are only to draw it)
        ...(geometry?.unmeshed ? [] : countsOf(g)),
        measureText(g.measure),
    ].filter(Boolean);
    const given = [...new Set(conditions.map((x) => x.title))].join(", ");
    return (
        <Item path={g.path} name={g.name === "all" ? "The whole model" : g.name} depth={0} of={conditions.map((x) => x.path)} summary={[given || "without data", ...size].join(" · ")}>
            {size.length > 0 && <Note $depth={0}>{size.join(" · ")}</Note>}
            {actions && <Bar $depth={0}>{actions}</Bar>}
            {conditions.length === 0 && <Note $depth={0}>Nothing is given to this group.</Note>}
            {conditions.map((x) => (
                <div key={x.path}>
                    <Value name={x.title} value={x.value} path={x.path} depth={1} />
                    <OfGroup of={x} kind="material" />
                    <OfGroup of={x} kind="section" />
                </div>
            ))}
            {onChange && <GiveTo group={g.name} />}
        </Item>
    );
};

const WHOLE: ModelGroup = { name: "all", path: "", nodes: 0, elements: 0, lines: 0, faces: 0, measure: undefined };

// The groups of the model, each with everything it is given
export const Groups: FC<{ summary: FemModelSummary; geometry?: Geometry; actions?: (name: string) => ReactNode }> = ({ summary, geometry, actions }) => {
    const { data } = useContext(HighlightContext);
    const [shown, setShown] = useState(PAGE);
    const groups = useMemo(() => [...(conditionsOf(data, "all").length > 0 ? [WHOLE] : []), ...groupsOf(summary)], [data, summary]);
    if (groups.length === 0) return <Note $depth={-1}>This model has no groups.</Note>;
    return (
        <Fold title="Groups" count={groups.length} open>
            {groups.slice(0, shown).map((g) => (
                <GroupItem key={g.name} group={g} geometry={geometry} actions={actions?.(g.name)} />
            ))}
            {groups.length > shown && (
                <More type="button" onClick={() => setShown(shown + 4 * PAGE)}>
                    Show more ({groups.length - shown} left)
                </More>
            )}
        </Fold>
    );
};

const FemModelData: FC<FemModelDataProps> = (props) => {
    const { data, summary: s, problems, onChange, geometry } = props;
    const others = useMemo(() => otherData(data), [data]);
    const [json, setJson] = useState(false);
    const row = (name: string, value: ReactNode) =>
        value !== undefined && value !== "" && (
            <Row $depth={0} key={name}>
                <span>{name}</span>
                <span>{value}</span>
            </Row>
        );
    const estimate = s.estimate;
    return (
        <ModelDataProvider {...props}>
            {problems.length > 0 && (
                <Fold title={problems.some((p) => p.level === "error") ? "Problems: it cannot be calculated" : "Warnings"} count={problems.length} open>
                    {problems.map((p, i) => (
                        <Problem key={i} $error={p.level === "error"}>
                            {p.level === "error" ? <CircleAlert aria-label="Error" /> : <TriangleAlert aria-label="Warning" />}
                            <span>
                                {p.path && <code>{p.path}: </code>}
                                {p.message}
                            </span>
                        </Problem>
                    ))}
                </Fold>
            )}
            <Fold title={s.unmeshed ? "Geometry, without a mesh yet" : "Mesh"} open>
                {PART_KINDS.some((kind) => geometry?.[kind]?.length) && geometry && row("Of the geometry", [...PART_KINDS].reverse().flatMap((kind) => (geometry[kind]?.length ? [partsText(geometry[kind].length, kind)] : [])).join(", "))}
                {!s.unmeshed && row("Nodes", s.nodes)}
                {!s.unmeshed && row("Elements", s.elements)}
                {!s.unmeshed && Object.entries(s.types ?? {}).map(([type, n]) => row(type, n))}
                {row("Size", sizeText(s.box, s.dim))}
                {row("Total", measureText(s.measure))}
                {s.quality && row("Shape quality", `${s.quality.min.toFixed(2)} worst, ${s.quality.mean.toFixed(2)} mean`)}
                {s.quality && s.quality.poor > 0 && row("Poor elements", `${s.quality.poor}: ${s.quality.worst.join(", ")}`)}
                {row("Equations", estimate?.equations ?? s.equations)}
                {estimate && row("Solver by default", estimate.solver)}
                {estimate && row("Memory estimated", `${rounded(estimate.memoryMB)} MB`)}
                {s.noEstimate && row("Memory estimated", s.noEstimate)}
            </Fold>
            {(onChange || "parameters" in data) && (
                <Fold title="Parameters" count={Object.keys(parametersOf(data)).length}>
                    <ModelParameters data={data} onChange={onChange} />
                </Fold>
            )}
            <DataTree output={<AddHistory />} />
            {others.length > 0 && (
                <Fold title="Other data" count={others.reduce((n, x) => n + countOfValue(x.value), 0)}>
                    {others.map(({ key, value }) => (
                        <Value key={key} name={key} value={value} path={key} depth={0} />
                    ))}
                </Fold>
            )}
            {onChange && (
                <Bar $depth={0} style={{ paddingTop: 10, paddingLeft: 10 }}>
                    <Button type="button" onClick={() => setJson(!json)}>
                        <Braces aria-hidden="true" /> All the data as JSON
                    </Button>
                </Bar>
            )}
            {json && onChange && (
                <Suspense fallback={null}>
                    <JsonForm
                        label="All the data"
                        value={data as Json}
                        object
                        onSave={(next) => {
                            onChange(next as Data);
                            setJson(false);
                        }}
                        onCancel={() => setJson(false)}
                    />
                </Suspense>
            )}
        </ModelDataProvider>
    );
};

export default FemModelData;

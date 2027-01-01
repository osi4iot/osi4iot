// All the data of a FEM model: its mesh and each of its data, and its groups (for FemModelGroups.tsx). What selects a part of the mesh is highlighted
// in the 3D view when it is clicked. An Editor changes the data there: each value in its field, with its units, what is
// added with a form, and anything as JSON. The mesh only changes in the program that made it.
import { FC, KeyboardEvent, ReactNode, Suspense, createContext, lazy, useContext, useId, useMemo, useState } from "react";
import styled from "styled-components";
import { Braces, ChevronDown, ChevronRight, CircleAlert, Crosshair, Plus, Trash2, TriangleAlert } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import type { FemModelProblem, FemModelSummary, Measure } from "./femModelsApi";
import { Json, inlineText, isScalar, itemSummary, numberText, scalarText, sectionsOf } from "./modelData";
import { AddField, Data, Names, addKinds, addKindsOf, addTo, choicesOf, dofsAt, heldBy, holding, namesOf, optionalOf, readValue, removeAt, setAt, unitIn, valueAt } from "./modelEdit";
import ModelParameters from "./ModelParameters";
import TableField from "./TableField";
import { fixValue, makeParameter, parameterIn, parametersOf, isTable, placeOf } from "./modelParameters";
import { Condition, ModelGroup, alsoWith, conditionsOf, groupsOf } from "./modelGroups";
import { Geometry, PART_KINDS, partsText } from "./modelMesh";
import type { ViewSelection } from "./modelView";
import { Button, Form } from "./parts";

const JsonForm = lazy(() => import("./JsonForm"));

const Section = styled.section`
    border-bottom: 1px solid ${c.divider};
    padding: 4px 0;

    h3 {
        margin: 0;
    }
`;

const Heading = styled.button`
    width: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border: 0;
    background: transparent;
    color: ${c.text};
    font: 500 13px Roboto, Arial, sans-serif;
    text-align: left;
    cursor: pointer;
    ${focusRing}

    svg {
        width: 14px;
        height: 14px;
        flex: none;
        color: ${c.textMuted};
    }
    small {
        margin-left: auto;
        color: ${c.textMuted};
        font-weight: 400;
    }
`;

const Row = styled.div<{ $depth: number }>`
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 3px 10px 3px ${({ $depth }) => 28 + 14 * $depth}px;
    font-size: 12px;
    color: ${c.textSecondary};
    overflow-wrap: anywhere;

    > span:first-child {
        flex: none;
        max-width: 55%;
        color: ${c.textMuted};
    }
    > span:last-child {
        margin-left: auto;
        text-align: right;
        font-variant-numeric: tabular-nums;
    }
`;

const Node = styled.button<{ $depth: number; $on: boolean }>`
    width: 100%;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px 4px ${({ $depth }) => 10 + 14 * $depth}px;
    border: 0;
    background: ${({ $on }) => ($on ? c.accentSoft : "transparent")};
    color: ${({ $on }) => ($on ? c.text : c.textSecondary)};
    font: 400 12px Roboto, Arial, sans-serif;
    text-align: left;
    cursor: pointer;
    ${focusRing}

    &:hover {
        background: ${({ $on }) => ($on ? c.accentSoft : c.hover)};
    }
    svg {
        width: 13px;
        height: 13px;
        flex: none;
        color: ${c.textMuted};
    }
    b {
        flex: none;
        max-width: 45%;
        overflow-wrap: anywhere;
        font-weight: 500;
        color: ${c.text};
    }
    span {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: ${c.textMuted};
    }
    .faulty {
        color: ${c.danger};
    }
    .target {
        margin-left: auto;
        color: ${({ $on }) => ($on ? c.accentText : c.textDisabled)};
    }
`;

const More = styled.button`
    margin: 4px 28px 8px;
    padding: 3px 10px;
    border: 1px solid ${c.border};
    border-radius: 6px;
    background: ${c.raised};
    color: ${c.textSecondary};
    font-size: 12px;
    cursor: pointer;
    ${focusRing}
`;

const Problem = styled.div<{ $error: boolean }>`
    display: flex;
    gap: 8px;
    padding: 5px 10px;
    font-size: 12px;
    color: ${c.textSecondary};
    overflow-wrap: anywhere;

    svg {
        width: 14px;
        height: 14px;
        flex: none;
        margin-top: 1px;
        color: ${({ $error }) => ($error ? c.danger : "#f6bd16")};
    }
    code {
        color: ${c.text};
    }
`;

const Field = styled.div`
    margin-left: auto;
    flex: 0 1 auto;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 2px 5px;

    input:not([type="checkbox"]),
    select {
        box-sizing: border-box;
        width: 130px;
        min-width: 0;
        padding: 3px 6px;
        border: 1px solid ${c.border};
        border-radius: 5px;
        background: ${c.field};
        color: ${c.text};
        font: 400 12px Roboto, Arial, sans-serif;
        ${focusRing}
    }
    [aria-invalid="true"] {
        border-color: ${c.danger} !important;
    }
    small {
        min-width: 34px;
        color: ${c.textMuted};
    }
    p {
        flex-basis: 100%;
        margin: 0;
        text-align: right;
        color: ${c.danger};
    }
`;

const Dofs = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 2px 8px;

    label {
        display: inline-flex;
        align-items: center;
        gap: 3px;
    }
`;

const Bar = styled.div<{ $depth: number }>`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    padding: 3px 10px 5px ${({ $depth }) => 28 + 14 * $depth}px;

    select {
        max-width: 130px;
        padding: 4px 6px;
        border: 1px solid ${c.border};
        border-radius: 6px;
        background: ${c.raised};
        color: ${c.textSecondary};
        font-size: 12px;
        ${focusRing}
    }
`;

const IconButton = styled.button`
    display: inline-flex;
    padding: 4px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: ${c.textMuted};
    cursor: pointer;
    ${focusRing}

    &:hover {
        background: ${c.hover};
        color: ${c.text};
    }
    svg {
        width: 13px;
        height: 13px;
    }
`;

interface Highlighting {
    selections: Record<string, ViewSelection>;
    highlighted: string | null;
    onHighlight: (path: string | null) => void;
}
interface Shared extends Highlighting {
    data: Data;
    names: Names;
    dim: number;
    // the first problem of each path
    wrong: Map<string, FemModelProblem>;
    // none: it is only read
    onChange?: (data: Data) => void;
}
const HighlightContext = createContext<Shared>({
    selections: {},
    highlighted: null,
    onHighlight: () => undefined,
    data: {},
    names: { sets: [], groups: [] },
    dim: 3,
    wrong: new Map(),
});

// (a list that is left empty is not any more)
const without = (data: Data, path: string): Data => {
    const left = removeAt(data, path);
    const root = Object.keys(left).find((key) => path.startsWith(`${key}[`));
    return root && Array.isArray(left[root]) && (left[root] as unknown[]).length === 0 ? removeAt(left, root) : left;
};

const PAGE = 50;

// one that opens, and that highlights its part of the mesh
const Item: FC<{ path: string; name: string; summary?: string; depth: number; of?: string[]; children?: ReactNode }> = ({ path, name, summary, depth, of = [path], children }) => {
    const { selections, highlighted, onHighlight, wrong } = useContext(HighlightContext);
    const [open, setOpen] = useState(false);
    const selects = path in selections;
    const on = highlighted === path;
    const faulty = [...wrong].some(([at, p]) => p.level === "error" && of.some((from) => at.startsWith(from) && /^($|[.[])/.test(at.slice(from.length))));
    const click = () => {
        if (children) setOpen(!open || (selects && !on));
        if (selects) onHighlight(on ? null : path);
    };
    return (
        <>
            <Node
                type="button"
                $depth={depth}
                $on={on}
                aria-expanded={children ? open : undefined}
                aria-pressed={selects ? on : undefined}
                title={selects ? "Show it in the 3D view" : undefined}
                onClick={click}
            >
                {children && (open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />)}
                <b>{name}</b>
                {!open && summary && <span>{summary}</span>}
                {faulty && <CircleAlert className="faulty" aria-label="With errors" />}
                {selects && <Crosshair className="target" aria-hidden="true" />}
            </Node>
            {open && children}
        </>
    );
};

const List: FC<{ values: Json[]; path: string; depth: number; nameOf: (i: number) => string }> = ({ values, path, depth, nameOf }) => {
    const [shown, setShown] = useState(PAGE);
    return (
        <>
            {values.slice(0, shown).map((v, i) => (
                <Value key={i} name={nameOf(i)} value={v} path={`${path}[${i}]`} depth={depth} />
            ))}
            {values.length > shown && (
                <More type="button" onClick={() => setShown(shown + 4 * PAGE)}>
                    Show more ({values.length - shown} left)
                </More>
            )}
        </>
    );
};

const SuggestedNames = lazy(() => import("./SuggestedNames"));
type Table = "materials" | "profiles";

// a text with suggestions, which are only written when they are needed: the profiles are two thousand
const Suggested: FC<{ label: string; value: string; options: string[]; table?: Table; invalid?: boolean; onChange: (text: string) => void; onDone?: () => void; onKeyDown?: (e: KeyboardEvent) => void }> = ({
    label,
    value,
    options,
    table,
    invalid,
    onChange,
    onDone,
    onKeyDown,
}) => {
    const id = useId();
    const [near, setNear] = useState(false);
    return (
        <>
            <input
                aria-label={label}
                aria-invalid={invalid || undefined}
                list={near ? id : undefined}
                value={value}
                onFocus={() => setNear(true)}
                onChange={(e) => onChange(e.target.value)}
                onBlur={onDone}
                onKeyDown={onKeyDown}
            />
            {near && (
                <datalist id={id}>
                    {options.map((o) => (
                        <option key={o} value={o} />
                    ))}
                    {table && (
                        <Suspense fallback={null}>
                            <SuggestedNames table={table} />
                        </Suspense>
                    )}
                </datalist>
            )}
        </>
    );
};

const tableOf = (path: string): Table | undefined => (/\.profile$/.test(path) ? "profiles" : /^materials\.[^[]+$/.test(path) ? "materials" : undefined);
const textOf = (v: Json): string => (Array.isArray(v) ? v.map(scalarText).join(", ") : scalarText(v));

// The field of a value. It is changed when one leaves it, or with Enter; Escape leaves it as it was
const Editor: FC<{ name: string; path: string; value: Json; onChange: (data: Data) => void }> = ({ name, path, value, onChange }) => {
    const { data, names } = useContext(HighlightContext);
    const [text, setText] = useState<string | null>(null);
    const [error, setError] = useState("");
    const unit = typeof value === "string" ? "" : unitIn(data, path, names);
    const label = `${name || path} (${path})`;
    const set = (next: Json) => next !== value && onChange(setAt(data, path, next));
    if (typeof value === "boolean") return <input type="checkbox" aria-label={label} checked={value} onChange={(e) => set(e.target.checked)} />;
    const choices = typeof value === "string" ? choicesOf(data, path, names) : null;
    if (choices && !choices.free) {
        const options = choices.options.includes(value as string) ? choices.options : [value as string, ...choices.options];
        return (
            <select aria-label={label} value={value as string} onChange={(e) => set(e.target.value)}>
                {options.map((o) => (
                    <option key={o}>{o}</option>
                ))}
            </select>
        );
    }
    const done = () => {
        if (text === null) return;
        const read = readValue(text, value, unit);
        if ("error" in read && text !== textOf(value)) return setError(read.error);
        setText(null);
        setError("");
        if ("value" in read && textOf(read.value) !== textOf(value)) onChange(setAt(data, path, read.value));
    };
    return (
        <>
            <Suggested
                label={label}
                value={text ?? textOf(value)}
                options={choices?.options ?? []}
                table={tableOf(path)}
                invalid={error !== ""}
                onChange={setText}
                onDone={done}
                onKeyDown={(e) => {
                    if (e.key === "Enter") done();
                    if (e.key !== "Escape") return;
                    setText(null);
                    setError("");
                }}
            />
            {unit && <small>{unit}</small>}
            {error && <p role="alert">{error}</p>}
        </>
    );
};

// A parameter in place of a value: which one, or a fixed value again
const ParameterField: FC<{ path: string; name: string; onChange: (data: Data) => void }> = ({ path, name, onChange }) => {
    const { data } = useContext(HighlightContext);
    const parameters = parametersOf(data);
    const names = Object.keys(parameters).filter((p) => isTable(parameters[p]) === (name in parameters && isTable(parameters[name])));
    const of = parameters[name];
    return (
        <>
            <select aria-label={`Parameter (${path})`} value={name} onChange={(e) => onChange(setAt(data, path, placeOf(e.target.value)))}>
                {[...(names.includes(name) ? [] : [name]), ...names].map((p) => (
                    <option key={p}>{p}</option>
                ))}
            </select>
            {of && (
                <small>
                    {scalarText(of.default)} {of.unit}
                </small>
            )}
            <IconButton type="button" aria-label={`A fixed value (${path})`} aria-pressed title="Parameter: click for a fixed value again" onClick={() => onChange(fixValue(data, path))}>
                <Braces aria-hidden="true" />
            </IconButton>
        </>
    );
};

// What a support holds, each degree of freedom apart
const Held: FC<{ path: string; held: string[]; all: string[]; onChange: (data: Data) => void }> = ({ path, held, all, onChange }) => {
    const { data } = useContext(HighlightContext);
    const left = held.filter((d) => all.includes(d));
    return (
        <Dofs>
            {[...all, ...held.filter((d) => !all.includes(d))].map((d) => (
                <label key={d}>
                    <input
                        type="checkbox"
                        aria-label={`${d} (${path})`}
                        checked={held.includes(d)}
                        // (a support that holds nothing is deleted, not left empty)
                        disabled={left.length === 1 && left[0] === d}
                        onChange={(e) => onChange(setAt(data, path, holding(e.target.checked ? [...held, d] : held.filter((x) => x !== d), all)))}
                    />
                    {d}
                </label>
            ))}
        </Dofs>
    );
};

const Delete: FC<{ path: string; name: string }> = ({ path, name }) => {
    const { data, onChange } = useContext(HighlightContext);
    return (
        <IconButton type="button" aria-label={`Delete ${name} (${path})`} title={`Delete ${name}`} onClick={() => onChange?.(without(data, path))}>
            <Trash2 aria-hidden="true" />
        </IconButton>
    );
};

// what can be done with what is inside one that is open
const ItemBar: FC<{ path: string; name: string; value: Json; depth: number }> = ({ path, name, value, depth }) => {
    const { data, names, dim, onChange } = useContext(HighlightContext);
    const [json, setJson] = useState(false);
    if (!onChange) return null;
    const more = optionalOf(data, path, dim, dofsAt(data, path, names, dim));
    return (
        <>
            <Bar $depth={depth}>
                {Object.keys(more).length > 0 && (
                    <select aria-label={`Add a value to ${path}`} value="" onChange={(e) => onChange(addTo(data, path, more[e.target.value], e.target.value))}>
                        <option value="">Add a value…</option>
                        {Object.keys(more).map((key) => (
                            <option key={key}>{key}</option>
                        ))}
                    </select>
                )}
                <Button type="button" aria-label={`${path} as JSON`} onClick={() => setJson(!json)}>
                    <Braces aria-hidden="true" /> JSON
                </Button>
                <Delete path={path} name={name} />
            </Bar>
            {json && (
                <Suspense fallback={null}>
                    <JsonForm
                        label={path}
                        value={value}
                        onSave={(next) => {
                            onChange(setAt(data, path, next));
                            setJson(false);
                        }}
                        onCancel={() => setJson(false)}
                    />
                </Suspense>
            )}
        </>
    );
};

const Value: FC<{ name: string; value: Json; path: string; depth: number }> = ({ name, value, path, depth }) => {
    const { data, names, dim, wrong, onChange } = useContext(HighlightContext);
    const problem = wrong.get(path);
    const line = inlineText(value);
    const dofs = onChange && /^supports\[\d+\]\.fix$/.test(path) ? dofsAt(data, path, names, dim) : [];
    const held = dofs.length > 0 ? heldBy(value, dofs) : null;
    const parameter = parameterIn(value);
    if (onChange && value !== null && (isScalar(value) || (Array.isArray(value) && line !== null && value.every((v) => v !== null && isScalar(v))))) {
        return (
            <Row as="div" $depth={depth}>
                <span>{name}</span>
                <Field>
                    {held ? (
                        <Held path={path} held={held} all={dofs} onChange={onChange} />
                    ) : parameter ? (
                        <ParameterField path={path} name={parameter} onChange={onChange} />
                    ) : (
                        <Editor name={name} path={path} value={value} onChange={onChange} />
                    )}
                    {typeof value === "number" && (
                        <IconButton
                            type="button"
                            aria-label={`Make it a parameter (${path})`}
                            title="Make it a parameter: a value that is given in each calculation"
                            onClick={() => onChange(makeParameter(data, path, names))}
                        >
                            <Braces aria-hidden="true" />
                        </IconButton>
                    )}
                    {path !== "problem" && <Delete path={path} name={name} />}
                    {problem && <p>{problem.message}</p>}
                </Field>
            </Row>
        );
    }
    if (line !== null && (isScalar(value) || !(value as Json[]).some((v) => typeof v === "object" && v !== null && !Array.isArray(v)))) {
        const unit = typeof value === "string" ? "" : unitIn(data, path, names);
        return (
            <Row $depth={depth}>
                <span>{name}</span>
                <span>
                    {line}
                    {unit && ` ${unit}`}
                </span>
            </Row>
        );
    }
    return (
        <Item path={path} name={name} summary={itemSummary(value)} depth={depth}>
            {problem && (
                <Problem $error={problem.level === "error"}>
                    <CircleAlert aria-hidden="true" /> {problem.message}
                </Problem>
            )}
            <Inside value={value} path={path} depth={depth + 1} />
            <ItemBar path={path} name={name} value={value} depth={depth} />
        </Item>
    );
};

const Inside: FC<{ value: Json; path: string; depth: number }> = ({ value, path, depth }) => {
    if (Array.isArray(value)) return <List values={value} path={path} depth={depth} nameOf={(i) => `[${i}]`} />;
    if (isScalar(value)) return <Value name="" value={value} path={path} depth={depth} />;
    return (
        <>
            {Object.entries(value).map(([key, v]) => (
                <Value key={key} name={key} value={v} path={`${path}.${key}`} depth={depth} />
            ))}
        </>
    );
};

const Fold: FC<{ title: string; count?: number; open?: boolean; children: ReactNode }> = ({ title, count, open: first = false, children }) => {
    const [open, setOpen] = useState(first);
    return (
        <Section>
            <h3>
                <Heading type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
                    {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                    {title}
                    {count !== undefined && <small>{count}</small>}
                </Heading>
            </h3>
            {open && children}
        </Section>
    );
};

const rounded = (n: number) => numberText(Number(n.toPrecision(5)));

export const measureText = (m: Measure | undefined): string =>
    !m
        ? ""
        : [m.length ? `${rounded(m.length)} m` : "", m.area ? `${rounded(m.area)} m²` : "", m.volume ? `${rounded(m.volume)} m³` : ""].filter(Boolean).join(" · ");

export const sizeText = (box: [number[], number[]] | undefined, dim = 3): string =>
    box ? `${box[0].slice(0, dim).map((lo, i) => rounded(box[1][i] - lo)).join(" × ")} m` : "";

const countOfValue = (v: Json): number => (isScalar(v) ? 1 : Object.keys(v).length);

// What is added to a section, or to a group, with its form
const Add: FC<{ section?: string; group?: string }> = ({ section, group }) => {
    const { data, names, dim, onChange } = useContext(HighlightContext);
    const [kindTitle, setKindTitle] = useState<string | null>(null);
    const [values, setValues] = useState<Record<string, string>>({});
    const [error, setError] = useState("");
    const kinds = useMemo(
        () => (group === undefined ? addKinds(data, names, dim).filter((k) => k.section === section) : addKindsOf(data, names, dim, group)),
        [data, names, dim, section, group],
    );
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
            aria-label={group === undefined ? `Add: ${kind.title}` : `Add to ${group}: ${kind.title}`}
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
                        {field.table ? (
                            <TableField label={field.label} text={valueOf(field)} onChange={set} />
                        ) : field.options && !field.free ? (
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
                                table={field.key === "profile" ? "profiles" : field.key === "usual" ? "materials" : undefined}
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

const Note = styled.p<{ $depth: number }>`
    margin: 0;
    padding: 2px 10px 4px ${({ $depth }) => 28 + 14 * $depth}px;
    font-size: 12px;
    color: ${c.textMuted};
    overflow-wrap: anywhere;
`;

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
            {onChange && <Add group={g.name} />}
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

interface FemModelDataProps extends Highlighting {
    data: Record<string, unknown>;
    summary: FemModelSummary;
    problems: FemModelProblem[];
    // with it the data are changed here; without it, only read
    onChange?: (data: Data) => void;
}

// What the values of a model need, in any of its tabs
export const ModelDataProvider: FC<FemModelDataProps & { children: ReactNode }> = ({ data, summary: s, problems, selections, highlighted, onHighlight, onChange, children }) => {
    const highlighting = useMemo(() => {
        const names = namesOf(s);
        const wrong = new Map([...problems].reverse().flatMap((p) => (p.path ? [[p.path, p] as const] : [])));
        return { selections, highlighted, onHighlight, data, names, dim: s.dim ?? 3, wrong, onChange };
    }, [selections, highlighted, onHighlight, data, s, problems, onChange]);
    return <HighlightContext.Provider value={highlighting}>{children}</HighlightContext.Provider>;
};

const FemModelData: FC<FemModelDataProps & { geometry?: Geometry }> = ({ geometry, ...props }) => {
    const { data, summary: s, problems, onChange } = props;
    const sections = useMemo(() => sectionsOf(data, onChange !== undefined), [data, onChange]);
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
                {geometry?.from === "cad" && row("Of the geometry", [...PART_KINDS].reverse().flatMap((kind) => (geometry[kind]?.length ? [partsText(geometry[kind].length, kind)] : [])).join(", "))}
                {!s.unmeshed && row("Nodes", s.nodes)}
                {!s.unmeshed && row("Elements", s.elements)}
                {Object.entries(s.types ?? {}).map(([type, n]) => row(type, n))}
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
            {sections.map((section) => (
                <Fold
                    key={section.title}
                    title={section.title}
                    open={section.title === "Analysis"}
                    count={section.title === "Analysis" ? undefined : section.entries.reduce((n, e) => n + countOfValue(e.value), 0)}
                >
                    {section.entries.map(({ key, label, value }) =>
                        isScalar(value) || (label && (section.entries.length > 1 || section.title === "Other data")) ? (
                            <Value key={key} name={label || key} value={value} path={key} depth={0} />
                        ) : (
                            <Inside key={key} value={value} path={key} depth={0} />
                        ),
                    )}
                    {section.title === "Analysis" && Object.keys(optionalOf(data, "analysis")).length > 0 && onChange && typeof data.analysis !== "string" && (
                        <Bar $depth={0}>
                            <select
                                aria-label="Add a value to the analysis"
                                value=""
                                onChange={(e) => onChange(addTo(data, "analysis", optionalOf(data, "analysis")[e.target.value], e.target.value))}
                            >
                                <option value="">Add a value…</option>
                                {Object.keys(optionalOf(data, "analysis")).map((key) => (
                                    <option key={key}>{key}</option>
                                ))}
                            </select>
                        </Bar>
                    )}
                    <Add section={section.title} />
                </Fold>
            ))}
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

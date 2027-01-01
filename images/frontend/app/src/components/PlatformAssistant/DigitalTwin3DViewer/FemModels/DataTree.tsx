// The data of a FEM model as in the tree of the problemtype femgo of GiD: Properties, Constraints, Masses and Loads. Each
// option has its data, and a form for another one: its values, and the points, lines, surfaces or volumes that are clicked in
// the drawing, which make its group, or a group that there is.
import { CSSProperties, FC, ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { Braces, ChevronDown, ChevronRight, CircleAlert, List as ListIcon, MousePointerClick, Plus, Trash2 } from "lucide-react";
import { panelColors as c } from "../AssistantPanel/controls";
import {
    CONTAINERS, Container, TreeDatum, TreeField, TreeOption, Values, addDatum, besides, changeDatum, firstValues, groupsFor, isShown, kindOfGroup, nextName, notHere, partsFor, partsRefused, placed,
    removeDatum, spreadOf, surfacesOf, takenNames, targetOf, valuesOf, withGroup, withParts, OPTIONS,
} from "./treeOptions";
import { Place, SETTINGS, Setting, canBeParameter, changeSetting, settingsOf, unsaid } from "./treeSettings";
import { addTo, optionalOf } from "./modelEdit";
import { Parameter, Parameters, makeParameter, parameterFor, parameterIn, parametersOf, placeOf, withParameters, withoutUnused } from "./modelParameters";
import TableField from "./TableField";
import { Json, isScalar, itemSummary, scalarText } from "./modelData";
import { PART_KINDS, PartKind, groupNameProblem, partKindOf, partsText, refOf, tagsOf } from "./modelMesh";
import { Bar, Fold, HighlightContext, IconButton, Inside, Item, ItemBar, More, Node, Note, PAGE, Problem, Row, Suggested, Value } from "./modelValues";
import { Button, Form } from "./parts";

export const KIND_TITLES: Record<PartKind, string> = { points: "Points", edges: "Lines", faces: "Surfaces", solids: "Volumes" };
const PLURAL: Record<PartKind, string> = { points: "points", edges: "lines", faces: "surfaces", solids: "volumes" };

const Fields = styled.section`
    display: grid;
    gap: 5px;

    label {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 150px;
        align-items: center;
        gap: 8px;
    }
    label > span {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }
    input:not([type="checkbox"]),
    select {
        width: 100%;
        box-sizing: border-box;
        padding: 4px 7px;
    }
    input[type="checkbox"] {
        margin: 0;
        justify-self: start;
    }
`;

const Kinds = styled.section`
    display: flex;
    flex-wrap: wrap;
    gap: 5px;

    button[aria-pressed="true"] {
        border-color: ${c.accentText};
        color: ${c.accentText};
    }
`;

const Small = styled.small`
    color: ${c.textMuted};
    overflow-wrap: anywhere;
`;

const Count = styled.small`
    margin-left: auto;
    color: ${c.accentText};
    font-weight: 700;
`;
// (an option with data stands out from the others)
const OptionTitle = styled.b<{ $filled: boolean }>`
    && {
        color: ${({ $filled }) => ($filled ? c.text : c.textSecondary)};
        font-weight: ${({ $filled }) => ($filled ? 700 : 400)};
    }
`;

// Whether this form is the one that chooses in the drawing: only one does
export const usePicker = (wanted: boolean) => {
    const id = useId();
    const { picking } = useContext(HighlightContext);
    const own = picking?.owner === id;
    const release = picking?.onOwner;
    useEffect(() => () => release?.((now) => (now === id ? null : now)), [release, id]);
    return { picking, own: own && wanted, take: () => release?.(() => id), leave: () => release?.((now) => (now === id ? null : now)) };
};

const NEW = "\u0000new";
// A surface of a contact: a group that there is, or those that are clicked in the drawing
const SurfaceInput: FC<{ field: TreeField; value: string; chosen: number[]; onChange: (value: string) => void; onChosen: (tags: number[]) => void }> = ({ field: f, value, chosen, onChange, onChosen }) => {
    const { tree, geometry, picking, onHighlight } = useContext(HighlightContext);
    const clickable = picking !== undefined && (geometry?.faces?.length ?? 0) > 0;
    const { own, take, leave } = usePicker(value === NEW);
    const tags = picking?.parts.kind === "faces" ? picking.parts.tags : undefined;
    // (the drawing is of one of them at a time: what was chosen for each stays in the form)
    useEffect(() => {
        if (own && tags) onChosen(tags);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [own, tags]);
    const pick = () => {
        take();
        onHighlight(null);
        picking?.onParts({ kind: "faces", tags: chosen });
    };
    const options = surfacesOf(tree);
    return (
        <>
            <label>
                {f.label}
                <select
                    value={value}
                    onChange={(e) => {
                        onChange(e.target.value);
                        if (e.target.value === NEW) pick();
                        else leave();
                    }}
                >
                    {value !== NEW && !options.includes(value) && <option value={value}>{value || "Choose it…"}</option>}
                    {clickable && <option value={NEW}>Clicked in the drawing</option>}
                    {options.map((x) => (
                        <option key={x}>{x}</option>
                    ))}
                </select>
            </label>
            {value === NEW && (
                <Small role={own ? "status" : undefined}>
                    {chosen.length > 0 ? `Chosen: ${partsText(chosen.length, "faces")}. ` : own ? "Click on its surfaces in the drawing." : ""}
                    {!own && (
                        <Button type="button" aria-label={`Choose the surfaces of ${f.label}`} onClick={pick}>
                            <MousePointerClick aria-hidden="true" /> Choose in the drawing
                        </Button>
                    )}
                </Small>
            )}
        </>
    );
};

// A number of a form, and the button that makes it a parameter or a fixed value again
const NumberInput: FC<{ field: TreeField; text: string; label?: string; onChange: (text: string) => void; parameters: FormParameters }> = ({ field: f, text, label, onChange, parameters }) => {
    const input = <input aria-label={label} value={text} onChange={(e) => onChange(e.target.value)} />;
    if (f.computed) return input;
    const name = parameterIn(text);
    const title = name ? "Parameter: click for a fixed value again" : "Make it a parameter: a value that is given in each calculation";
    return (
        <span>
            {input}
            <IconButton
                type="button"
                aria-label={`${name ? "A fixed value" : "Make it a parameter"} (${f.label})`}
                aria-pressed={name !== null}
                title={title}
                disabled={name ? !(name in parameters.all) || typeof parameters.all[name].default !== "number" : parameters.of(f, text) === null}
                style={name ? { color: c.accentText } : undefined}
                onClick={() => (name ? parameters.fix(f, name) : parameters.make(f, text))}
            >
                <Braces aria-hidden="true" />
            </IconButton>
        </span>
    );
};

// what is said under a number that is a parameter
const ParameterHint: FC<{ text: string; all: Parameters }> = ({ text, all }) => {
    const name = parameterIn(text);
    const of = name ? all[name] : undefined;
    return of && typeof of.default === "number" ? (
        <Small>
            Parameter {name}: {scalarText(of.default)} {of.unit} by default. Its name, limits and default are changed in the section Parameters.
        </Small>
    ) : null;
};

interface FormParameters {
    // those of the model and those made in the form
    all: Parameters;
    of: (field: TreeField, text: string) => { name: string; of: Parameter } | null;
    make: (field: TreeField, text: string) => void;
    fix: (field: TreeField, name: string) => void;
}

const FieldInput: FC<{ field: TreeField; values: Values; onChange: (values: Values) => void; parameters: FormParameters }> = ({ field: f, values, onChange, parameters }) => {
    const { tree } = useContext(HighlightContext);
    const value = values[f.key] ?? "";
    const set = (text: string) => onChange({ ...values, [f.key]: text });
    const options = f.options?.(tree) ?? [];
    if (f.kind === "held") {
        return (
            <>
                <label>
                    <span>
                        <input type="checkbox" aria-label={`Hold ${f.key}`} checked={value !== ""} onChange={(e) => set(e.target.checked ? "0" : "")} />
                        {f.label}
                    </span>
                    {value !== "" && <NumberInput field={f} label={f.label} text={value} onChange={set} parameters={parameters} />}
                </label>
                <ParameterHint text={value} all={parameters.all} />
            </>
        );
    }
    if (f.kind === "table") {
        return (
            <div style={{ display: "grid", gap: 4 }}>
                <span>{f.label}</span>
                <TableField label="Table" text={value} onChange={set} />
            </div>
        );
    }
    return (
        <>
            <label>
                {f.label}
                {f.kind === "flag" ? (
                    <input type="checkbox" checked={value !== ""} onChange={(e) => set(e.target.checked ? "1" : "")} />
                ) : f.free ? (
                    <Suggested label={f.label} value={value} options={options.map(([x]) => x)} table={f.table} onChange={set} />
                ) : f.kind === "choice" ? (
                    <select value={value} onChange={(e) => set(e.target.value)}>
                        {[...(options.some(([x]) => x === value) ? [] : [[value, value || "Choose it…"]]), ...options].map(([x, text]) => (
                            <option key={x} value={x}>
                                {text}
                            </option>
                        ))}
                    </select>
                ) : f.kind === "number" ? (
                    <NumberInput field={f} text={value} onChange={set} parameters={parameters} />
                ) : (
                    <input value={value} onChange={(e) => set(e.target.value)} />
                )}
            </label>
            {f.kind === "number" && <ParameterHint text={value} all={parameters.all} />}
        </>
    );
};

const AS_IT_IS = "\u0000as it is";

interface OptionFormProps {
    option: TreeOption;
    // the one that is changed, with its values; none: a new one
    datum?: TreeDatum;
    values?: Values;
    onDone: () => void;
    onRaw?: () => void;
}

// The values of an option and the parts on which it is given
export const OptionForm: FC<OptionFormProps> = ({ option: o, datum, values: before, onDone, onRaw }) => {
    const { data, tree, onChange, onHighlight, picking, geometry, recipe } = useContext(HighlightContext);
    const [values, setValues] = useState<Values>(() => before ?? firstValues(o, tree));
    const kinds = useMemo(() => partsFor(o, tree), [o, tree]);
    // those that can be clicked in the drawing
    const clickable = useMemo(() => (picking ? kinds.filter((kind) => geometry?.[kind]?.length) : []), [picking, kinds, geometry]);
    const target = datum ? targetOf(datum.item, o) : null;
    const named = typeof target?.value === "string" ? target.value : null;
    const [kind, setKind] = useState<PartKind | null>(
        () => (datum ? (spreadOf(datum.item) ?? (named ? kindOfGroup(o, named, tree) : null)) : null) ?? (clickable.includes("faces") ? "faces" : (clickable[0] ?? kinds[0] ?? null)),
    );
    const [group, setGroup] = useState<string>(datum ? AS_IT_IS : clickable.length > 0 ? NEW : "");
    const [ownParts, setOwnParts] = useState(false);
    const [written, setWritten] = useState<string | null>(null);
    const [error, setError] = useState("");
    // the surfaces that are clicked for each field that is one
    const [surfaces, setSurfaces] = useState<Record<string, number[]>>({});
    // the parameters made here, which are kept with Ok, and those that stopped being used here
    const [made, setMade] = useState<Parameters>({});
    const [freed, setFreed] = useState<string[]>([]);
    const withMade = useMemo(() => withParameters(data, { ...parametersOf(data), ...made }), [data, made]);
    const making = group === NEW;
    const chooses = making || ownParts;
    const picker = usePicker(chooses);
    const { take, own } = picker;
    const taken = takenNames(tree, geometry, recipe);
    const name = written ?? nextName(o.title, taken);
    const there = groupsFor(o, clickable.length > 0 ? kind : null, tree);
    const entities = own && kind ? (geometry?.[kind] ?? []).filter((e) => picking?.parts.tags.includes(e.tag)) : [];
    const place = useRef<HTMLFormElement>(null);
    useEffect(() => {
        // (it may return a promise, which is not for the effect)
        void place.current?.scrollIntoView?.({ block: "nearest" });
    }, []);
    // (a new one starts by choosing its parts)
    const starts = making && !datum;
    useEffect(() => {
        if (!starts || !kind) return;
        take();
        onHighlight(null);
        picking?.onParts({ kind, tags: [] });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const pickFrom = (next: PartKind, tags: number[] = []) => {
        setKind(next);
        take();
        onHighlight(null);
        picking?.onParts({ kind: next, tags });
    };
    const ofOwn = named ? recipe.groups?.[named] : undefined;
    const needsGroup = o.on.length > 0;

    const put = (key: string, text: string) => {
        setValues({ ...values, [key]: text });
        setError("");
    };
    const parameterOf = (f: TreeField, text: string) => parameterFor(withMade, [o.named ? (datum?.name ?? written ?? "") : (values.case ?? ""), f.key], text, f.unit ?? "");
    const parameters: FormParameters = {
        all: parametersOf(withMade),
        of: parameterOf,
        make: (f, text) => {
            const one = parameterOf(f, text);
            if (!one) return;
            setMade({ ...made, [one.name]: one.of });
            put(f.key, placeOf(one.name));
        },
        fix: (f, name) => {
            setFreed([...freed, name]);
            // (one made here goes at once, and leaves its name free)
            if (!Object.entries(values).some(([key, text]) => key !== f.key && parameterIn(text) === name)) setMade(Object.fromEntries(Object.entries(made).filter(([key]) => key !== name)));
            put(f.key, scalarText(parametersOf(withMade)[name].default));
        },
    };

    const save = () => {
        if (!onChange) return;
        const to: Json = o.named ? "" : making ? name.trim() : group === AS_IT_IS ? (target?.value ?? "") : group;
        if (chooses && entities.length === 0) return setError(`Choose the ${PLURAL[kind ?? "faces"]} in the drawing`);
        const wrongName = making ? groupNameProblem(name, taken) : needsGroup && to === "" ? "Choose its group" : "";
        const refused = chooses && kind ? partsRefused(o, kind, entities, geometry) : "";
        if (wrongName || refused) return setError(wrongName || refused);
        const on = group === "all" ? null : kind;
        // the surfaces that were clicked make their groups
        const clicked: Record<string, { kind: PartKind; tags: number[] }> = {};
        const filled = { ...values };
        let groups = recipe;
        for (const f of o.fields.filter((x) => x.kind === "surface" && values[x.key] === NEW && (x.show?.(values, tree, kind) ?? true))) {
            const entities = (geometry?.faces ?? []).filter((e) => surfaces[f.key]?.includes(e.tag));
            if (entities.length === 0) return setError(`${f.label}: click on its surfaces in the drawing`);
            filled[f.key] = nextName(o.groupTitle ?? o.title, [...taken, ...Object.keys(clicked)]);
            clicked[filled[f.key]] = { kind: "faces", tags: entities.map((e) => e.tag) };
            groups = withGroup(groups, filled[f.key], "faces", entities.map(refOf));
        }
        const context = withParts({ ...tree, data: withMade }, clicked);
        const changed = datum ? changeDatum(o, datum, filled, context, to, on) : addDatum(o, filled, context, to, on, written?.trim() ?? "");
        if (typeof changed === "string") return setError(changed);
        const next = withoutUnused(changed, [...Object.keys(made), ...freed]);
        if (chooses && kind && picking) picking.onChange(withGroup(recipe, making ? name.trim() : (named as string), kind, entities.map(refOf)), next);
        else if (groups !== recipe && picking) picking.onChange(groups, next);
        else onChange(next);
        onDone();
    };
    const remove = () => {
        if (!datum || !onChange) return;
        const left = removeDatum(o, datum, data, recipe);
        if (left.recipe !== recipe && picking) picking.onChange(left.recipe, left.data);
        else onChange(left.data);
        onDone();
    };
    const label = datum ? `${o.title}: ${datum.name}` : `New: ${o.title}`;
    return (
        <Form
            ref={place}
            aria-label={label}
            onSubmit={(e) => {
                e.preventDefault();
                save();
            }}
        >
            {!datum && (
                <p>
                    <b>{o.title}</b>
                </p>
            )}
            {!datum && <Small>{o.help}</Small>}
            {o.named && !datum && (
                <Fields>
                    <label>
                        Name
                        <input value={written ?? ""} maxLength={60} autoFocus onChange={(e) => setWritten(e.target.value)} />
                    </label>
                </Fields>
            )}
            {needsGroup && clickable.length > 0 && !(datum && group === AS_IT_IS) && (
                <Kinds role="group" aria-label="On">
                    {PART_KINDS.filter((k) => clickable.includes(k)).map((k) => (
                        <Button
                            key={k}
                            type="button"
                            aria-pressed={k === kind}
                            onClick={() => {
                                if (making || k === kind) pickFrom(k);
                                else setKind(k);
                                if (!making) setGroup(NEW);
                            }}
                        >
                            {KIND_TITLES[k]}
                        </Button>
                    ))}
                </Kinds>
            )}
            <Fields>
                {needsGroup && (
                    <label>
                        Group
                        <select
                            value={group}
                            onChange={(e) => {
                                setGroup(e.target.value);
                                setOwnParts(false);
                                if (e.target.value === NEW && kind) pickFrom(kind);
                                else picker.leave();
                                const of = kindOfGroup(o, e.target.value, tree);
                                if (of) setKind(of);
                            }}
                        >
                            {datum && target && <option value={AS_IT_IS}>{datum.name}</option>}
                            {clickable.length > 0 && <option value={NEW}>A new one</option>}
                            {group === "" && <option value="">{there.length > 0 || o.ofElements ? "Choose it…" : "There are none for this"}</option>}
                            {there.filter((x) => !datum || x !== named).map((x) => (
                                <option key={x} value={x}>
                                    {x}
                                </option>
                            ))}
                            {o.ofElements && named !== "all" && <option value="all">The whole model</option>}
                        </select>
                    </label>
                )}
                {making && (
                    <label>
                        Name of the group
                        <input value={name} maxLength={100} onChange={(e) => setWritten(e.target.value)} />
                    </label>
                )}
            </Fields>
            {datum && group === AS_IT_IS && ofOwn && picking && !ownParts && (
                <div>
                    <Button
                        type="button"
                        aria-label={`Change the parts of ${named}`}
                        onClick={() => {
                            setOwnParts(true);
                            pickFrom(partKindOf(ofOwn), tagsOf(ofOwn).tags);
                        }}
                    >
                        <MousePointerClick aria-hidden="true" /> Its {PLURAL[partKindOf(ofOwn)]}
                    </Button>
                </div>
            )}
            {chooses &&
                kind &&
                (own ? (
                    <Small role="status">
                        {entities.length === 0
                            ? `Click on the ${PLURAL[kind]} in the drawing: the geometry has ${partsText(geometry?.[kind]?.length ?? 0, kind)}.`
                            : `Chosen: ${partsText(entities.length, kind)} (${entities.map((e) => e.group ?? e.tag).join(", ")}).`}
                    </Small>
                ) : (
                    <div>
                        <Button type="button" onClick={() => pickFrom(kind, ownParts && ofOwn ? tagsOf(ofOwn).tags : [])}>
                            <MousePointerClick aria-hidden="true" /> Choose in the drawing
                        </Button>
                    </div>
                ))}
            <Fields>
                {o.fields
                    .filter((f) => f.show?.(values, tree, kind) ?? true)
                    .map((f) => f.kind === "surface" ? (
                        <SurfaceInput
                            key={f.key}
                            field={f}
                            value={values[f.key] ?? ""}
                            chosen={surfaces[f.key] ?? []}
                            onChosen={(tags) => setSurfaces((old) => ({ ...old, [f.key]: tags }))}
                            onChange={(value) => {
                                setValues({ ...values, [f.key]: value });
                                setError("");
                            }}
                        />
                    ) : (
                        <FieldInput
                            key={f.key}
                            field={f}
                            values={values}
                            parameters={parameters}
                            onChange={(next) => {
                                setValues(next);
                                setError("");
                            }}
                        />
                    ))}
            </Fields>
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
            <div>
                {datum && (
                    <Button type="button" aria-label={`Delete ${datum.name} (${datum.path})`} title="Delete" style={{ marginRight: "auto" }} onClick={remove}>
                        <Trash2 aria-hidden="true" />
                    </Button>
                )}
                {onRaw && (
                    <Button type="button" title="Each value by itself, and as JSON" onClick={onRaw}>
                        <ListIcon aria-hidden="true" /> All values
                    </Button>
                )}
                <Button type="button" onClick={onDone}>
                    Cancel
                </Button>
                <Button type="submit" $primary>
                    Ok
                </Button>
            </div>
        </Form>
    );
};

// A datum: with the fields of its option, or by its values when they cannot say it
const TreeItem: FC<{ datum: TreeDatum; option: TreeOption | null }> = ({ datum, option }) => {
    const { tree, wrong, onChange } = useContext(HighlightContext);
    const [raw, setRaw] = useState(false);
    const values = useMemo(() => (option && onChange ? valuesOf(option, datum.item, tree) : null), [option, datum.item, tree, onChange]);
    const target = option ? targetOf(datum.item, option) : null;
    const { item, path, name } = datum;
    if (!values || !option) return <Value name={name} value={item} path={path} depth={1} />;
    const rest = option.targets && !isScalar(item) ? Object.fromEntries(Object.entries(item).filter(([key]) => !["slave", "master", "self"].includes(key))) : target && !isScalar(item) ? Object.fromEntries(Object.entries(item).filter(([key]) => key !== target.key && key !== "elemType")) : item;
    const more = besides(option, item).filter((key) => key !== "elemType");
    return (
        <Item path={path} name={name} summary={itemSummary(rest)} depth={1}>
            {(close) => (
                <>
                    {[...wrong]
                        .filter(([at]) => at === path || (at.startsWith(path) && /^[.[]/.test(at.slice(path.length))))
                        .map(([at, problem]) => (
                            <Problem key={at} $error={problem.level === "error"}>
                                <CircleAlert aria-hidden="true" /> {problem.message}
                            </Problem>
                        ))}
                    {raw ? (
                        <>
                            <Note $depth={1}>The button {"{ }"} beside a number makes it a parameter: a value that is given in each calculation.</Note>
                            <Inside value={item} path={path} depth={2} />
                            <Bar $depth={1}>
                                <Button type="button" onClick={() => setRaw(false)}>
                                    As in its form
                                </Button>
                            </Bar>
                            <ItemBar path={path} name={name} value={item} depth={1} />
                        </>
                    ) : (
                        <>
                            <OptionForm key={JSON.stringify(item)} option={option} datum={datum} values={values} onDone={close} onRaw={isScalar(item) ? undefined : () => setRaw(true)} />
                            {more.length > 0 && <Note $depth={1}>It also has {more.join(", ")}: see All values.</Note>}
                        </>
                    )}
                </>
            )}
        </Item>
    );
};

const TreeList: FC<{ list: TreeDatum[]; option: TreeOption | null }> = ({ list, option }) => {
    const [shown, setShown] = useState(PAGE);
    return (
        <>
            {list.slice(0, shown).map((datum) => (
                <TreeItem key={datum.path} datum={datum} option={option} />
            ))}
            {list.length > shown && (
                <More type="button" onClick={() => setShown(shown + 4 * PAGE)}>
                    Show more ({list.length - shown} left)
                </More>
            )}
        </>
    );
};

// (flat: the only one of its container, which is its title)
const OptionRow: FC<{ option: TreeOption; list: TreeDatum[]; flat?: boolean }> = ({ option, list, flat = false }) => {
    const { tree, onChange } = useContext(HighlightContext);
    const [opened, setOpen] = useState(false);
    const open = flat || opened;
    const [adding, setAdding] = useState(false);
    const why = notHere(option, tree);
    const canAdd = onChange !== undefined && why === "";
    return (
        <>
            {!flat && <Node
                type="button"
                $depth={0}
                $on={false}
                aria-expanded={open}
                title={option.help}
                onClick={() => {
                    setOpen(!open);
                    // (an option without data is opened to give one)
                    setAdding(!open && list.length === 0 && canAdd);
                }}
            >
                {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                <OptionTitle $filled={list.length > 0}>{option.title}</OptionTitle>
                {list.length > 0 && <Count>{list.length}</Count>}
            </Node>}
            {open && (
                <>
                    <TreeList list={list} option={option} />
                    {why && <Note $depth={0}>{why}</Note>}
                    {canAdd &&
                        (adding ? (
                            <OptionForm option={option} onDone={() => setAdding(false)} />
                        ) : (
                            <Bar $depth={0}>
                                <Button type="button" aria-label={`New: ${option.title}`} onClick={() => setAdding(true)}>
                                    <Plus aria-hidden="true" /> New
                                </Button>
                            </Bar>
                        ))}
                </>
            )}
        </>
    );
};

const SettingFields = styled(Fields)`
    padding: 4px 10px 6px 28px;
    font-size: 12px;

    input:not([type="checkbox"]),
    select {
        border: 1px solid ${c.border};
        border-radius: 6px;
        background: ${c.field};
        color: ${c.text};
        font: inherit;
    }

    .error {
        margin: 0;
        color: ${c.danger};
        font-size: 12px;
    }
    label > span button {
        flex: none;
    }
`;

const indent: CSSProperties = { paddingLeft: 28 };

// A value of all of the model: it changes when it is chosen, or when one leaves its field
const SettingRow: FC<{ setting: Setting; value: string }> = ({ setting: s, value }) => {
    const { data, names, tree, onChange } = useContext(HighlightContext);
    const [text, setText] = useState(value);
    const [before, setBefore] = useState(value);
    const [error, setError] = useState("");
    if (before !== value) {
        setBefore(value);
        setText(value);
        setError("");
    }
    const options = s.options?.(tree) ?? [];
    if (!onChange) {
        const said = s.kind === "flag" ? (value ? "Yes" : "No") : s.kind === "choice" ? (options.find(([x]) => x === value)?.[1] ?? value) : value || (s.empty ?? "");
        return (
            <Row $depth={0}>
                <span>{s.label}</span>
                <span>{said}</span>
            </Row>
        );
    }
    const change = (next: string) => {
        setText(next);
        if (next.trim() === value) return setError("");
        const made = changeSetting(s, tree, next);
        if (typeof made === "string") return setError(made);
        setError("");
        onChange(made);
    };
    return (
        <>
            <label title={s.help}>
                {s.label}
                {s.kind === "flag" ? (
                    <input type="checkbox" checked={value !== ""} onChange={(e) => change(e.target.checked ? "1" : "")} />
                ) : s.kind === "choice" ? (
                    <select value={value} onChange={(e) => change(e.target.value)}>
                        {[...(options.some(([x]) => x === value) ? [] : [[value, value]]), ...options].map(([x, label]) => (
                            <option key={x} value={x}>
                                {label}
                            </option>
                        ))}
                    </select>
                ) : (
                    <span>
                        <input value={text} placeholder={s.empty} onChange={(e) => setText(e.target.value)} onBlur={() => change(text)} onKeyDown={(e) => e.key === "Enter" && change(text)} />
                        {canBeParameter(s, tree) && (
                            <IconButton type="button" aria-label={`Make it a parameter (${s.path})`} title="Make it a parameter: a value that is given in each calculation" onClick={() => onChange(makeParameter(data, s.path, names))}>
                                <Braces aria-hidden="true" />
                            </IconButton>
                        )}
                    </span>
                )}
            </label>
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
        </>
    );
};

const Settings: FC<{ place: Place }> = ({ place }) => {
    const { data, tree, onChange } = useContext(HighlightContext);
    const settings = useMemo(() => settingsOf(place, tree), [place, tree]);
    const rest = useMemo(() => unsaid(place, tree), [place, tree]);
    const more = place === "Analysis" && onChange && typeof data.analysis === "object" ? Object.entries(optionalOf(data, "analysis")).filter(([key]) => !SETTINGS.some((s) => s.path.startsWith(`analysis.${key}`))) : [];
    const rows = settings.flatMap(({ setting, value }) => (value === null ? [] : [<SettingRow key={setting.label} setting={setting} value={value} />]));
    return (
        <>
            {rows.length > 0 && (onChange ? <SettingFields>{rows}</SettingFields> : rows)}
            {rest.map(([path, value]) => (
                <Value key={path} name={path.slice(path.indexOf(".") + 1)} value={value} path={path} depth={0} />
            ))}
            {more.length > 0 && onChange && (
                <Bar $depth={0}>
                    <select aria-label="Add a value to the analysis" value="" onChange={(e) => onChange(addTo(data, "analysis", optionalOf(data, "analysis")[e.target.value], e.target.value))}>
                        <option value="">Add a value…</option>
                        {more.map(([key]) => (
                            <option key={key}>{key}</option>
                        ))}
                    </select>
                </Bar>
            )}
        </>
    );
};

// output: what is added to the output
const DataTree: FC<{ output?: ReactNode }> = ({ output }) => {
    const { tree, onChange } = useContext(HighlightContext);
    const { of, others } = useMemo(() => placed(tree), [tree]);
    const rules = tree.mechanics && settingsOf("Combinations", tree).filter((x) => x.value).length;
    return (
        <>
            <Fold title="Problem">
                <Settings place="Problem" />
                <Row $depth={0}>
                    <span>Model</span>
                    <span>{tree.dim === 3 ? "3D" : tree.revolution ? "Section of a body of revolution" : "2D"}</span>
                </Row>
            </Fold>
            {CONTAINERS.map((container: Container) => {
                const options = [...of].filter(([o, list]) => o.container === container && (list.length > 0 || (onChange !== undefined && isShown(o, tree))));
                // (the offsets of the joints of a scene)
                const ofMesh = others[container].filter((x) => x.ofMesh);
                const left = others[container].filter((x) => !x.ofMesh);
                const count = options.reduce((n, [, list]) => n + list.length, others[container].length) + (container === "Combinations" ? rules || 0 : 0);
                if (options.length === 0 && count === 0) return null;
                const flat = options.length === 1 && OPTIONS.filter((o) => o.container === container).length === 1;
                return (
                    <Fold key={container} title={container} count={count} told>
                        {container === "Combinations" && <Settings place="Combinations" />}
                        {options.map(([option, list]) => (
                            <OptionRow key={option.title} option={option} list={list} flat={flat} />
                        ))}
                        {ofMesh.length > 0 && (
                            <Fold title="Of the mesh, element by element" count={ofMesh.length}>
                                <TreeList list={ofMesh} option={null} />
                            </Fold>
                        )}
                        {left.length > 0 && (
                            <>
                                <Note $depth={0} style={indent}>
                                    Others
                                </Note>
                                <TreeList list={left} option={null} />
                            </>
                        )}
                    </Fold>
                );
            })}
            <Fold title="Analysis" open>
                <Settings place="Analysis" />
            </Fold>
            {(settingsOf("Output", tree).length > 0 || unsaid("Output", tree).length > 0) && (
                <Fold title="Output">
                    <Settings place="Output" />
                    {output}
                </Fold>
            )}
        </>
    );
};

export default DataTree;

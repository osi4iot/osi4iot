// The data of a FEM model as in the tree of the problemtype femgo of GiD: Properties, Constraints, Masses and Loads. Each
// option has its data, and a form for another one: its values, and the points, lines, surfaces or volumes that are clicked in
// the drawing, which make its group, or a group that there is.
import { CSSProperties, FC, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { Braces, ChevronDown, ChevronRight, CircleAlert, MousePointerClick, Plus, Trash2 } from "lucide-react";
import { panelColors as c } from "../AssistantPanel/controls";
import {
    CONTAINERS, Container, TreeDatum, TreeField, TreeOption, Values, addDatum, besides, changeDatum, firstValues, groupsFor, isShown, kindOfGroup, nextName, notHere, partsFor, placed,
    removeDatum, spreadOf, takenNames, targetOf, valuesOf, withGroup,
} from "./treeOptions";
import { Json, isScalar, itemSummary } from "./modelData";
import { PART_KINDS, PartKind, groupNameProblem, partKindOf, partsText, refOf, tagsOf } from "./modelMesh";
import { Bar, Fold, HighlightContext, Inside, Item, ItemBar, More, Node, Note, PAGE, Problem, Suggested, Value } from "./modelValues";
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
    color: ${c.textMuted};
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

const FieldInput: FC<{ field: TreeField; values: Values; onChange: (values: Values) => void }> = ({ field: f, values, onChange }) => {
    const { tree } = useContext(HighlightContext);
    const value = values[f.key] ?? "";
    const set = (text: string) => onChange({ ...values, [f.key]: text });
    const options = f.options?.(tree) ?? [];
    if (f.kind === "held") {
        return (
            <label>
                <span>
                    <input type="checkbox" aria-label={`Hold ${f.key}`} checked={value !== ""} onChange={(e) => set(e.target.checked ? "0" : "")} />
                    {f.label}
                </span>
                {value !== "" && <input aria-label={f.label} value={value} onChange={(e) => set(e.target.value)} />}
            </label>
        );
    }
    return (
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
            ) : (
                <input value={value} onChange={(e) => set(e.target.value)} />
            )}
        </label>
    );
};

const NEW = "\u0000new";
const AS_IT_IS = "\u0000as it is";

interface OptionFormProps {
    option: TreeOption;
    // the one that is changed, with its values; none: a new one
    datum?: TreeDatum;
    values?: Values;
    // the group to which it is given, when it is known
    group?: string;
    onDone: () => void;
    onRaw?: () => void;
}

// The values of an option and the parts on which it is given
export const OptionForm: FC<OptionFormProps> = ({ option: o, datum, values: before, group: given, onDone, onRaw }) => {
    const { data, tree, onChange, onHighlight, picking, geometry, recipe } = useContext(HighlightContext);
    const [values, setValues] = useState<Values>(() => before ?? firstValues(o, tree));
    const kinds = useMemo(() => partsFor(o, tree), [o, tree]);
    // those that can be clicked in the drawing
    const clickable = useMemo(() => (picking ? kinds.filter((kind) => geometry?.[kind]?.length) : []), [picking, kinds, geometry]);
    const target = datum ? targetOf(datum.item, o) : null;
    const named = typeof target?.value === "string" ? target.value : null;
    const [kind, setKind] = useState<PartKind | null>(
        () => (given ? kindOfGroup(o, given, tree) : datum ? (spreadOf(datum.item) ?? (named ? kindOfGroup(o, named, tree) : null)) : null) ?? (clickable.includes("faces") ? "faces" : (clickable[0] ?? kinds[0] ?? null)),
    );
    const [group, setGroup] = useState<string>(given ?? (datum ? AS_IT_IS : clickable.length > 0 ? NEW : ""));
    const [ownParts, setOwnParts] = useState(false);
    const [written, setWritten] = useState<string | null>(null);
    const [error, setError] = useState("");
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
    const needsGroup = o.on.length > 0 && !given;

    const save = () => {
        if (!onChange) return;
        const to: Json = o.named ? "" : given ? given : making ? name.trim() : group === AS_IT_IS ? (target?.value ?? "") : group;
        if (chooses && entities.length === 0) return setError(`Choose the ${PLURAL[kind ?? "faces"]} in the drawing`);
        const wrongName = making ? groupNameProblem(name, taken) : needsGroup && to === "" ? "Choose its group" : "";
        if (wrongName) return setError(wrongName);
        const on = group === "all" ? null : kind;
        const next = datum ? changeDatum(o, datum, values, tree, to, on) : addDatum(o, values, tree, to, on, written?.trim() ?? "");
        if (typeof next === "string") return setError(next);
        if (chooses && kind && picking) picking.onChange(withGroup(recipe, making ? name.trim() : (named as string), kind, entities.map(refOf)), next);
        else onChange(next);
        onDone();
    };
    const remove = () => {
        if (!datum || !onChange) return;
        const left = removeDatum(o, datum, data, recipe);
        if (left.recipe !== recipe && picking) picking.onChange(left.recipe, left.data);
        else onChange(left.data);
    };
    const label = datum ? `${o.title}: ${datum.name}` : given ? `${o.title} of ${given}` : `New: ${o.title}`;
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
                    .map((f) => (
                        <FieldInput
                            key={f.key}
                            field={f}
                            values={values}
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
                    <Button type="button" title="Each value by itself, to make it a parameter, and as JSON" onClick={onRaw}>
                        <Braces aria-hidden="true" /> Parameters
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
    // (the form starts again with what there is)
    const [round, setRound] = useState(0);
    const values = useMemo(() => (option && onChange ? valuesOf(option, datum.item, tree) : null), [option, datum.item, tree, onChange]);
    const target = option ? targetOf(datum.item, option) : null;
    const { item, path, name } = datum;
    if (!values || !option) return <Value name={name} value={item} path={path} depth={1} />;
    const rest = target && !isScalar(item) ? Object.fromEntries(Object.entries(item).filter(([key]) => key !== target.key && key !== "elemType")) : item;
    const more = besides(option, item).filter((key) => key !== "elemType");
    return (
        <Item path={path} name={name} summary={itemSummary(rest)} depth={1}>
            {[...wrong]
                .filter(([at]) => at === path || (at.startsWith(path) && /^[.[]/.test(at.slice(path.length))))
                .map(([at, problem]) => (
                    <Problem key={at} $error={problem.level === "error"}>
                        <CircleAlert aria-hidden="true" /> {problem.message}
                    </Problem>
                ))}
            {raw ? (
                <>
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
                    <OptionForm key={`${round} ${JSON.stringify(item)}`} option={option} datum={datum} values={values} onDone={() => setRound(round + 1)} onRaw={isScalar(item) ? undefined : () => setRaw(true)} />
                    {more.length > 0 && <Note $depth={1}>It also has {more.join(", ")}: see Parameters.</Note>}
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

const OptionRow: FC<{ option: TreeOption; list: TreeDatum[] }> = ({ option, list }) => {
    const { tree, onChange } = useContext(HighlightContext);
    const [open, setOpen] = useState(false);
    const [adding, setAdding] = useState(false);
    const why = notHere(option, tree);
    const canAdd = onChange !== undefined && why === "";
    return (
        <>
            <Node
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
                <b>{option.title}</b>
                {list.length > 0 && <Count>{list.length}</Count>}
            </Node>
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

const indent: CSSProperties = { paddingLeft: 28 };

const DataTree: FC = () => {
    const { tree, onChange } = useContext(HighlightContext);
    const { of, others } = useMemo(() => placed(tree), [tree]);
    return (
        <>
            {CONTAINERS.map((container: Container) => {
                const options = [...of].filter(([o, list]) => o.container === container && (list.length > 0 || (onChange !== undefined && isShown(o, tree))));
                const count = options.reduce((n, [, list]) => n + list.length, others[container].length);
                if (options.length === 0 && count === 0) return null;
                return (
                    <Fold key={container} title={container} count={count}>
                        {options.map(([option, list]) => (
                            <OptionRow key={option.title} option={option} list={list} />
                        ))}
                        {others[container].length > 0 && (
                            <>
                                <Note $depth={0} style={indent}>
                                    Others
                                </Note>
                                <TreeList list={others[container]} option={null} />
                            </>
                        )}
                    </Fold>
                );
            })}
        </>
    );
};

export default DataTree;

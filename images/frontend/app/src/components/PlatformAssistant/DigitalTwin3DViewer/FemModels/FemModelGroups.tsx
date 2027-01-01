// The tab Groups of a FEM model: the parts of its geometry or of its mesh with a name, as those of GiD, with everything
// that each one is given. One is shown in the drawing when it is clicked. Those of a CAD file are made here, with the parts
// that are chosen in the drawing, before it is meshed or after: its mesh is not made again for them.
import { FC, useState } from "react";
import { Check, MousePointerClick, Pencil, Trash2 } from "lucide-react";
import type { FemModelSummary } from "./femModelsApi";
import { Groups } from "./FemModelData";
import type { Data } from "./modelEdit";
import { CadMeshing, ChosenParts, Geometry, groupNameProblem, namesOfCad, ONE_PART, PART_KINDS, PartKind, partKindOf, partsText, refOf, removeGroup, renameGroup, renameInData, tagsOf, withEntry } from "./modelMesh";
import { Button, Form, Named } from "./parts";

const KIND_TITLES: Record<PartKind, string> = { faces: "Surfaces", edges: "Lines", points: "Points", solids: "Volumes" };

interface FemModelGroupsProps {
    summary: FemModelSummary;
    data: Data;
    geometry: Geometry | undefined;
    recipe: CadMeshing;
    // what is chosen in the drawing
    parts: ChosenParts;
    onParts: (parts: ChosenParts) => void;
    // the groups of the geometry are others, and with them the data that name them; none: they are only read
    onChange?: (recipe: CadMeshing, data: Data) => void;
}

const FemModelGroups: FC<FemModelGroupsProps> = ({ summary, data, geometry: g, recipe: m, parts, onParts, onChange }) => {
    const [name, setName] = useState("");
    // the group whose parts are being chosen again, or that is being given another name
    const [editing, setEditing] = useState<string | null>(null);
    const [renaming, setRenaming] = useState<{ group: string; name: string } | null>(null);
    const names = namesOfCad(g, m);
    const { kind } = parts;
    const chosen = (g?.[kind] ?? []).filter((e) => parts.tags.includes(e.tag));
    const problem = name === "" ? "" : groupNameProblem(name, names);
    const leave = () => {
        setEditing(null);
        setName("");
        onParts({ kind, tags: [] });
    };
    const keep = (group: string) => {
        onChange?.(withEntry(m, "groups", group, { [kind]: chosen.map(refOf) }), data);
        leave();
    };
    const told = new Set([...Object.keys(summary.modelGroups ?? {}), ...Object.keys(summary.groups ?? {}), ...Object.keys(summary.sets ?? {})]);
    const coming = Object.keys(m.groups ?? {}).filter((group) => !told.has(group));
    const renamed = renaming && (renaming.name.trim() === renaming.group ? "" : groupNameProblem(renaming.name, names));
    const actions = (group: string) => {
        const own = m.groups?.[group];
        if (!onChange || !own || !g) return null;
        if (renaming?.group === group) {
            return (
                <>
                    <input aria-label={`New name of ${group}`} value={renaming.name} maxLength={100} autoFocus onChange={(e) => setRenaming({ group, name: e.target.value })} />
                    <Button
                        type="button"
                        disabled={renamed !== ""}
                        title={renamed || undefined}
                        onClick={() => {
                            const to = renaming.name.trim();
                            if (to !== group) onChange(renameGroup(m, group, to), renameInData(data, group, to));
                            setRenaming(null);
                        }}
                    >
                        <Check aria-hidden="true" /> Ok
                    </Button>
                    <Button type="button" onClick={() => setRenaming(null)}>
                        Cancel
                    </Button>
                </>
            );
        }
        return (
            <>
                <Button
                    type="button"
                    aria-label={`Change the parts of ${group}`}
                    onClick={() => {
                        setEditing(group);
                        onParts(tagsOf(own));
                    }}
                >
                    <MousePointerClick aria-hidden="true" /> Its parts
                </Button>
                <Button type="button" aria-label={`Rename the group ${group}`} title="Rename" onClick={() => setRenaming({ group, name: group })}>
                    <Pencil aria-hidden="true" />
                </Button>
                <Button
                    type="button"
                    aria-label={`Remove the group ${group}`}
                    title="Remove the group"
                    onClick={() => {
                        onChange(removeGroup(m, group), data);
                        if (editing === group) leave();
                    }}
                >
                    <Trash2 aria-hidden="true" />
                </Button>
            </>
        );
    };
    return (
        <>
            {g && onChange && (
                <Form aria-label="New group" onSubmit={(e) => e.preventDefault()}>
                    <Named aria-label={editing ? `Parts of ${editing}` : "New group"}>
                        <legend>{editing ? `Parts of ${editing}` : "New group"}</legend>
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
                            {chosen.length === 0
                                ? `Click on them in the drawing. The geometry has ${partsText(g[kind]?.length ?? 0, kind)}.`
                                : `Chosen: ${partsText(chosen.length, kind)} (${chosen.map((e) => e.group ?? e.tag).join(", ")}).`}
                        </small>
                        {(chosen.length > 0 || editing) && (
                            <>
                                {!editing && <input aria-label="Name of the group" placeholder="Name: support, load…" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />}
                                {problem && !editing && (
                                    <span className="error" role="alert">
                                        {problem}
                                    </span>
                                )}
                                <div>
                                    <Button type="button" onClick={leave}>
                                        {editing ? "Cancel" : "None"}
                                    </Button>
                                    <Button type="button" $primary disabled={chosen.length === 0 || (!editing && (!name.trim() || problem !== ""))} onClick={() => keep(editing ?? name.trim())}>
                                        {editing ? "Ok" : `Make the group with the ${chosen.length === 1 ? ONE_PART[kind] : `${ONE_PART[kind]}s`}`}
                                    </Button>
                                </div>
                            </>
                        )}
                    </Named>
                </Form>
            )}
            {coming.length > 0 && (
                <Form as="section" aria-label="Groups on their way">
                    {coming.map((group) => (
                        <p key={group} role="status">
                            <b>{group}</b> · {partsText(m.groups?.[group]?.[partKindOf(m.groups[group])]?.length ?? 0, partKindOf(m.groups?.[group] ?? {}))} · not in the drawing yet
                        </p>
                    ))}
                </Form>
            )}
            <Groups summary={summary} geometry={g} actions={actions} />
        </>
    );
};

export default FemModelGroups;

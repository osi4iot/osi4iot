// Group admin → Roles: the roles that a group makes, besides Viewer, Editor and Admin (docs/pestanas_pipeline.md §9). Each
// one starts from Viewer (which slides it sees) or from Editor (what it has of the tabs of the pipelines): whether it has
// the simulators, the chat and the FEM models, and which actions it may launch; and, if it is not for the whole group, in
// which folders of the asset graph (docs/roles_por_carpetas.md). They are given in Group members.
import { FC, ReactNode, useCallback, useEffect, useId, useMemo, useState } from "react";
import styled from "styled-components";
import { toast } from "react-toastify";
import { Box, Copy, Folder, FolderTree, GalleryHorizontalEnd, MessageSquare, Pencil, Play, ShieldCheck, SlidersHorizontal, Trash2, Users, Workflow } from "lucide-react";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { focusRing, panelColors as c, PrimaryButton, SecondaryButton, Switch } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { femJobError as errorText } from "../DigitalTwin3DViewer/Workspace/femJobsApi";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import CardList, { CardView } from "../Utils/CardList";
import { CardButton } from "../Utils/cardActions";
import { byText, CARD_COLORS } from "../Utils/cardModel";
import type { AssetGraph } from "./assetGraphModel";
import {
    copyGroupRole,
    deleteGroupRole,
    Done,
    FolderLevel,
    GroupRole,
    listGroupRoles,
    readRoleGraph,
    readRoleOptions,
    RoleBody,
    RoleOptions,
    saveGroupRole,
    TabLevel,
} from "./groupRolesApi";
import { assetCounts, folderRows, withFolder } from "./roleFolders";

const NEW_ROLE: RoleBody = {
    name: "",
    description: "",
    base: "Viewer",
    permissions: {
        slideTags: null,
        simulators: true,
        chat: true,
        actions: null,
        femModels: true,
        viewTabs: "hidden",
        operateTabs: "hidden",
        femModelsEdit: false,
        byFolders: false,
        restOfGroup: "hidden",
    },
    folders: [],
};
// what it keeps of the other base: an Editor saves the layout whole, so it sees all the slides
const ofViewer = (level: FolderLevel): FolderLevel => (level === "edit" ? "see" : level);
const withBase = (role: RoleBody, base: RoleBody["base"]): RoleBody => ({
    ...role,
    base,
    folders: base === "Editor" ? role.folders : role.folders.map((f) => ({ ...f, level: ofViewer(f.level) })),
    permissions: {
        ...role.permissions,
        ...(base === "Editor"
            ? { slideTags: null, viewTabs: "edit", operateTabs: "see", femModelsEdit: role.permissions.femModels }
            : { viewTabs: "hidden", operateTabs: "hidden", femModelsEdit: false, restOfGroup: ofViewer(role.permissions.restOfGroup) }),
    },
});
const LEVELS: { value: TabLevel; label: string; hint: string }[] = [
    { value: "hidden", label: "Hidden", hint: "It does not know that they are there" },
    { value: "see", label: "See", hint: "Their nodes, without the keys" },
    { value: "run", label: "Run", hint: "Also starts and stops them" },
    { value: "edit", label: "Edit", hint: "As an Editor" },
];
const levelText = (level: TabLevel) => LEVELS.find((one) => one.value === level)!.label.toLowerCase();
const FOLDER_LEVELS: { value: FolderLevel; label: string; hint: string }[] = [
    { value: "hidden", label: "Hidden", hint: "As if it did not exist" },
    { value: "see", label: "See", hint: "As a Viewer, with what this role has" },
    { value: "edit", label: "Edit", hint: "As an Editor, with what this role has" },
];
const folderLevelText = (level: FolderLevel) => FOLDER_LEVELS.find((one) => one.value === level)!.label;
const NO_OPTIONS: RoleOptions = { tags: [], actions: [] };
// as admin_api checks them (components/groupRole/groupRole.ts)
const VALID_NAME = /^[\p{L}\p{N}_. -]{1,40}$/u;

const Page = styled.div`
    display: flex;
    flex-direction: column;
    flex: 1 0 auto;
    width: 100%;
    color: ${c.text};
    font-size: 13px;
`;

const field = `
    min-height: 32px;
    box-sizing: border-box;
    padding: 5px 9px;
    border-radius: 8px;
    border: 1px solid ${c.border};
    background: ${c.field};
    color: ${c.text};
    font: inherit;
    ${focusRing}
`;

const GroupPicker = styled.label`
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 16px 0;
    color: ${c.textSecondary};

    select {
        max-width: 280px;
        ${field}
    }
`;

const Form = styled.form`
    display: flex;
    flex-direction: column;
    gap: 14px;
    width: 100%;
    max-width: 760px;
    box-sizing: border-box;
    padding: 16px;

    h1 {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
    }
    > label {
        display: flex;
        flex-direction: column;
        gap: 5px;
        color: ${c.textSecondary};
    }
    input[type="text"] {
        ${field}
    }
    fieldset {
        min-width: 0;
        margin: 0;
        padding: 10px 14px 14px;
        border: 1px solid ${c.border};
        border-radius: 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    legend {
        padding: 0 6px;
        font-weight: 600;
    }
    fieldset label {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        cursor: pointer;
    }
    input[type="radio"],
    input[type="checkbox"] {
        flex: none;
        margin: 2px 0 0;
        accent-color: ${c.accentStrong};
        ${focusRing}
    }
    .list {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr));
        gap: 8px 14px;
        padding-left: 22px;
    }
    .twin {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-left: 22px;
    }
    .twin .list {
        padding-left: 0;
    }
    .twin strong {
        font-size: 13px;
        font-weight: 600;
        color: ${c.textMuted};
        overflow-wrap: anywhere;
    }
    .level {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 220px);
        align-items: center;
        gap: 12px;
        cursor: default;
    }
    .level select {
        ${field}
    }
    .folders {
        max-height: 340px;
        overflow-y: auto;
        border: 1px solid ${c.border};
        border-radius: 8px;
    }
    .folder {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 190px);
        align-items: center;
        gap: 12px;
        padding: 5px 9px;
        cursor: default;
    }
    .folder + .folder {
        border-top: 1px solid ${c.border};
    }
    .folder .name {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .folder .name svg {
        flex: none;
    }
    .folder[data-level="hidden"] .name {
        color: ${c.textMuted};
    }
    .folder select {
        width: 100%;
        ${field}
    }
    .switch {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
    }
    .add {
        display: flex;
        gap: 8px;
        padding-left: 22px;
    }
    small {
        display: block;
        font-size: 12px;
        color: ${c.textMuted};
        overflow-wrap: anywhere;
    }
    footer {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
    }
`;

const Backdrop = styled.div`
    position: fixed;
    inset: 0;
    z-index: 2100;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgba(0, 0, 0, 0.55);
`;

const Dialog = styled.div`
    width: 420px;
    max-width: 100%;
    box-sizing: border-box;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    background: #16181c;
    border: 1px solid #2c3137;
    border-radius: 14px;
    color: ${c.text};
    font-size: 14px;

    h2,
    p {
        margin: 0;
    }
    h2 {
        font-size: 16px;
    }
    p {
        color: ${c.textSecondary};
    }
    select {
        width: 100%;
        margin-top: 5px;
        ${field}
    }
    footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }
`;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const toggled = (list: string[], one: string): string[] => (list.includes(one) ? list.filter((x) => x !== one) : [...list, one]);

// What a role may name of each digital twin, by the name of its asset: what there is now and, at the end, what it already
// names and nobody has (a tag or an action that is gone, or a tag written before its slide). A role gives them by their
// name: one that several digital twins have is given in all of them
interface Choice {
    name: string;
    note: string;
    disabled: boolean;
}
interface ChoicesOfTwin {
    twin: string;
    choices: Choice[];
}

const choicesOf = (all: { name: string; digitalTwin: string; note?: string; admin?: boolean }[], named: string[] | null, gone: string): ChoicesOfTwin[] => {
    const twins = new Map<string, Choice[]>();
    for (const one of all) {
        const same = all.filter((other) => other.name === one.name);
        const others = [...new Set(same.map((other) => other.digitalTwin))].filter((twin) => twin !== one.digitalTwin).sort((a, b) => a.localeCompare(b));
        const note = [one.admin ? "Only for administrators" : one.note, others.length > 0 && `Also given in ${others.join(", ")}`].filter(Boolean).join(" · ");
        // (it may be given unless it is of an administrator in all of them)
        const choice = { name: one.name, note, disabled: same.every((other) => other.admin) };
        twins.set(one.digitalTwin, [...(twins.get(one.digitalTwin) ?? []), choice]);
    }
    const groups = [...twins].map(([twin, choices]) => ({ twin, choices })).sort((a, b) => a.twin.localeCompare(b.twin));
    const known = new Set(all.map((one) => one.name));
    const left = (named ?? []).filter((name) => !known.has(name));
    if (left.length > 0) groups.push({ twin: gone, choices: left.map((name) => ({ name, note: "", disabled: false })) });
    for (const { choices } of groups) choices.sort((a, b) => a.name.localeCompare(b.name));
    return groups;
};

const ByTwin: FC<{ groups: ChoicesOfTwin[]; chosen: string[]; onChange: (chosen: string[]) => void }> = ({ groups, chosen, onChange }) => (
    <>
        {groups.map(({ twin, choices }) => (
            <div key={twin} className="twin" role="group" aria-label={twin}>
                <strong>{twin}</strong>
                <div className="list">
                    {choices.map(({ name, note, disabled }) => (
                        <label key={name}>
                            <input type="checkbox" disabled={disabled && !chosen.includes(name)} checked={chosen.includes(name)} onChange={() => onChange(toggled(chosen, name))} />
                            <span>
                                {name}
                                {note && <small>{note}</small>}
                            </span>
                        </label>
                    ))}
                </div>
            </div>
        ))}
    </>
);

const RoleForm: FC<{ title: string; initial: RoleBody; inUse: boolean; options: RoleOptions; graph: AssetGraph | null; onSave: (role: RoleBody) => Promise<void>; onCancel: () => void }> = ({
    title,
    initial,
    inUse,
    options,
    graph,
    onSave,
    onCancel,
}) => {
    const [role, setRole] = useState(initial);
    const [newTag, setNewTag] = useState("");
    const [saving, setSaving] = useState(false);
    const id = useId();
    const p = role.permissions;
    const set = (change: Partial<RoleBody["permissions"]>) => setRole((r) => ({ ...r, permissions: { ...r.permissions, ...change } }));
    const tags = useMemo(
        () => choicesOf(options.tags.map((one) => ({ name: one.tag, digitalTwin: one.digitalTwin })), p.slideTags, "No slide has them now"),
        [options, p.slideTags],
    );
    const actions = useMemo(
        () =>
            choicesOf(
                options.actions.map((one) => ({ name: one.name, digitalTwin: one.digitalTwin, note: one.description, admin: one.minRole === "Admin" })),
                p.actions,
                "No digital twin has them now",
            ),
        [options, p.actions],
    );
    const validName = VALID_NAME.test(role.name.trim()) && role.name.trim() !== "";
    const addTag = () => {
        const tag = newTag.trim();
        if (!VALID_NAME.test(tag)) return;
        set({ slideTags: [...new Set([...(p.slideTags ?? []), tag])] });
        setNewTag("");
    };
    const isEditor = role.base === "Editor";
    const folderLevels = FOLDER_LEVELS.filter((one) => isEditor || one.value !== "edit");
    const rows = useMemo(() => (graph ? folderRows(graph, role.folders, p.restOfGroup) : []), [graph, role.folders, p.restOfGroup]);
    const assets = useMemo(() => (graph ? assetCounts(graph, rows, p.restOfGroup) : null), [graph, rows, p.restOfGroup]);
    const level = (key: "viewTabs" | "operateTabs", label: string, hint: string) => (
        <label className="level">
            <span>
                {label}
                <small>{hint}</small>
            </span>
            <span>
                <select aria-label={label} value={p[key]} onChange={(e) => set({ [key]: e.target.value as TabLevel })} style={{ width: "100%" }}>
                    {LEVELS.map((one) => (
                        <option key={one.value} value={one.value}>
                            {one.label}
                        </option>
                    ))}
                </select>
                <small>{LEVELS.find((one) => one.value === p[key])!.hint}</small>
            </span>
        </label>
    );
    const flag = (key: "simulators" | "chat" | "femModels" | "femModelsEdit", label: string, hint: string) => (
        <div className="switch">
            <span>
                {label}
                <small>{hint}</small>
            </span>
            <Switch checked={p[key]} onChange={(on) => set({ [key]: on, ...(key === "femModels" && !on ? { femModelsEdit: false } : {}), ...(key === "femModelsEdit" && on ? { femModels: true } : {}) })} label={label} />
        </div>
    );
    return (
        <Form
            aria-label={title}
            onSubmit={(e) => {
                e.preventDefault();
                if (!validName || saving || (p.byFolders && !graph)) return;
                setSaving(true);
                void onSave({ ...role, name: role.name.trim(), folders: p.byFolders ? role.folders : [] }).finally(() => setSaving(false));
            }}
        >
            <h1>{title}</h1>
            <label>
                Name
                <input type="text" autoFocus maxLength={40} value={role.name} onChange={(e) => setRole({ ...role, name: e.target.value })} placeholder="Operator" />
                {role.name.trim() !== "" && !validName && <small>Only letters, digits, spaces, _ . and -</small>}
            </label>
            <label>
                Description
                <input type="text" maxLength={190} value={role.description} onChange={(e) => setRole({ ...role, description: e.target.value })} />
            </label>
            <fieldset disabled={inUse}>
                <legend>It starts from</legend>
                <label>
                    <input type="radio" name={`${id}base`} checked={!isEditor} onChange={() => setRole(withBase(role, "Viewer"))} />
                    <span>
                        Viewer
                        <small>It looks, and launches the actions that it is given</small>
                    </span>
                </label>
                <label>
                    <input type="radio" name={`${id}base`} checked={isEditor} onChange={() => setRole(withBase(role, "Editor"))} />
                    <span>
                        Editor
                        <small>It builds what there is (slides, sensors, topics…), with less of the pipelines, the actions or the FEM models</small>
                    </span>
                </label>
                {inUse && <small>Some member has the role: it goes on starting from the same one.</small>}
            </fieldset>

            <fieldset>
                <legend>Where</legend>
                <label>
                    <input type="radio" name={`${id}where`} checked={!p.byFolders} onChange={() => set({ byFolders: false })} />
                    In the whole group
                </label>
                <label>
                    <input type="radio" name={`${id}where`} checked={p.byFolders} onChange={() => set({ byFolders: true })} />
                    Only in some folders of its assets
                </label>
                {p.byFolders && !graph && <small role="alert">The folders of the group could not be read: close the form and open it again.</small>}
                {p.byFolders && graph && (
                    <>
                        <div className="folders">
                            <label className="folder" data-level={p.restOfGroup}>
                                <span>
                                    The rest of the group
                                    <small>The folders without a level of their own, and the assets that are in none</small>
                                </span>
                                <select aria-label="The rest of the group" value={p.restOfGroup} onChange={(e) => set({ restOfGroup: e.target.value as FolderLevel })}>
                                    {folderLevels.map((one) => (
                                        <option key={one.value} value={one.value}>
                                            {one.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {rows.map((row) => (
                                <label className="folder" key={row.nodeUid} data-level={row.level}>
                                    <span className="name" style={{ paddingLeft: row.depth * 18 }}>
                                        <Folder size={14} aria-hidden="true" />
                                        <span>
                                            {row.name}
                                            {row.assets > 0 && <small>{count(row.assets, "asset")}</small>}
                                        </span>
                                    </span>
                                    <select
                                        aria-label={`Folder ${row.name}`}
                                        value={row.own ?? ""}
                                        onChange={(e) => setRole((r) => ({ ...r, folders: withFolder(r.folders, row.nodeUid, (e.target.value || null) as FolderLevel | null) }))}
                                    >
                                        <option value="">As above ({folderLevelText(row.inherited)})</option>
                                        {folderLevels.map((one) => (
                                            <option key={one.value} value={one.value}>
                                                {one.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            ))}
                        </div>
                        {rows.length === 0 && <small>The group has no folders: make them in Asset graph.</small>}
                        {assets && (
                            <small role="status">
                                {`Of the ${count(assets.all, "asset")} of the group, it ${isEditor ? `edits ${assets.edit}, only sees ${assets.see}` : `sees ${assets.see}`} and does not know of ${assets.all - assets.see - assets.edit}.`}
                            </small>
                        )}
                        <small>
                            {folderLevels.map((one) => `${one.label}: ${one.hint.charAt(0).toLowerCase()}${one.hint.slice(1)}`).join(". ")}. An asset goes whole, with
                            its subassets, its digital twin and its data. A folder is seen by its name when something in it is seen.
                        </small>
                        <small>
                            The control room is only for who sees the whole group, and making, moving or deleting folders is of an administrator. The
                            documents of the assistant, the maps and the trained models are of the whole group; and the Telegram chat of the group receives the
                            notices of all its assets: do not add to it who must not know of some.
                        </small>
                    </>
                )}
            </fieldset>

            {isEditor && (
                <fieldset>
                    <legend>Tabs of the pipelines</legend>
                    {level("viewTabs", "View tabs", "Those that show, compute and simulate")}
                    {level("operateTabs", "Operate tabs", "Those that change the state: save, alarm, notify, launch")}
                    <small>
                        In all the digital twins {p.byFolders ? "that it edits" : "of the group"}. Who only sees or runs a tab does not see the keys of its nodes, but it does see their
                        scripts: a key written inside a script would be seen. Only who edits both classes may load or save the whole pipeline, use the
                        file of an asset, or delete a digital twin; and only who sees both reads the logs.
                    </small>
                </fieldset>
            )}

            {!isEditor && <fieldset>
                <legend>Slides</legend>
                <label>
                    <input type="radio" name={`${id}slides`} checked={p.slideTags === null} onChange={() => set({ slideTags: null })} />
                    All the slides
                </label>
                <label>
                    <input type="radio" name={`${id}slides`} checked={p.slideTags !== null} onChange={() => set({ slideTags: p.slideTags ?? [] })} />
                    Only those with these tags
                </label>
                {p.slideTags !== null && (
                    <>
                        <ByTwin groups={tags} chosen={p.slideTags} onChange={(slideTags) => set({ slideTags })} />
                        <div className="add">
                            <input
                                type="text"
                                aria-label="Another tag"
                                placeholder="Another tag"
                                maxLength={40}
                                value={newTag}
                                onChange={(e) => setNewTag(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key !== "Enter") return;
                                    e.preventDefault();
                                    addTag();
                                }}
                            />
                            <SecondaryButton type="button" disabled={!VALID_NAME.test(newTag.trim())} onClick={addTag}>
                                Add
                            </SecondaryButton>
                        </div>
                        {p.slideTags.length === 0 && <small>Without tags it sees no slide.</small>}
                    </>
                )}
                <small>
                    The tag of a slide is set when its layout is edited. Hiding a slide does not protect its data: every member of the group may read its
                    measurements. For confidential data, use another group.
                </small>
            </fieldset>}

            <fieldset>
                <legend>Actions</legend>
                <label>
                    <input type="radio" name={`${id}actions`} checked={p.actions === null} onChange={() => set({ actions: null })} />
                    Those of {isEditor ? "an Editor" : "a Viewer"}
                </label>
                <label>
                    <input type="radio" name={`${id}actions`} checked={p.actions !== null} onChange={() => set({ actions: p.actions ?? [] })} />
                    {isEditor ? "Only these" : "Only these, also if they are of an Editor"}
                </label>
                {p.actions !== null &&
                    (actions.length === 0 ? (
                        <small>No digital twin of the group has actions yet.</small>
                    ) : (
                        <ByTwin groups={actions} chosen={p.actions} onChange={(chosen) => set({ actions: chosen })} />
                    ))}
                <small>
                    The actions are made in the pipeline of each digital twin: each one is an Action node of an Operate tab, which says its name, its
                    parameters and who can launch it.
                </small>
            </fieldset>

            <fieldset>
                <legend>What else it has</legend>
                {flag("simulators", "Simulators", "It moves the simulators, and only it sees the results")}
                {flag("chat", "Chat with the assistant", "Also from Telegram")}
                {flag("femModels", "FEM models", isEditor ? "It sees them in their tab" : "It reads them in their tab, without changing them")}
                {isEditor && flag("femModelsEdit", "Edit the FEM models", "It changes them and calculates them")}
            </fieldset>

            <footer>
                <SecondaryButton type="button" onClick={onCancel}>
                    Cancel
                </SecondaryButton>
                <PrimaryButton type="submit" disabled={!validName || saving || (p.byFolders && !graph)}>
                    {saving ? "Saving…" : "Save"}
                </PrimaryButton>
            </footer>
        </Form>
    );
};

const Ask: FC<{ title: string; go: string; busy: boolean; disabled?: boolean; onGo: () => void; onCancel: () => void; children: ReactNode }> = ({
    title,
    go,
    busy,
    disabled,
    onGo,
    onCancel,
    children,
}) => (
    <Backdrop>
        <Dialog role="alertdialog" aria-modal="true" aria-label={title} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
            <h2>{title}</h2>
            {children}
            <footer>
                <SecondaryButton type="button" autoFocus onClick={onCancel}>
                    Cancel
                </SecondaryButton>
                <PrimaryButton type="button" disabled={busy || disabled} onClick={onGo}>
                    {go}
                </PrimaryButton>
            </footer>
        </Dialog>
    </Backdrop>
);

const SORTS = [
    { label: "By name", compare: byText<GroupRole>((r) => r.name) },
    { label: "Most members first", compare: (a: GroupRole, b: GroupRole) => b.members.length - a.members.length },
];

const RolesContainer: FC<{ groupsManaged: IGroupManaged[] }> = ({ groupsManaged }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const auth = useMemo(() => ({ accessToken, refreshToken, authDispatch }), [accessToken, refreshToken, authDispatch]);
    const groups = useMemo(() => groupsManaged.filter((g) => (g.roleInGroup ?? "Admin") === "Admin"), [groupsManaged]);
    const [chosen, setChosen] = useState<Id | null>(null);
    const groupId = groups.some((g) => g.id === chosen) ? chosen : groups[0]?.id ?? null;
    const [roles, setRoles] = useState<GroupRole[]>([]);
    const [options, setOptions] = useState<RoleOptions>(NO_OPTIONS);
    const [graph, setGraph] = useState<AssetGraph | null>(null);
    const [editing, setEditing] = useState<GroupRole | "new" | null>(null);
    const [asked, setAsked] = useState<{ what: "delete" | "copy"; role: GroupRole } | null>(null);
    const [toGroup, setToGroup] = useState("");
    const [busy, setBusy] = useState(false);

    const read = useCallback(async () => {
        if (!groupId) return;
        try {
            const [list, named, tree] = await Promise.all([
                listGroupRoles(groupId, auth),
                readRoleOptions(groupId, auth),
                readRoleGraph(groupId, auth).catch(() => null), // (the other roles do not need it)
            ]);
            return { list, named, tree };
        } catch (error) {
            toast.error(`The roles could not be read: ${errorText(error)}`);
        }
    }, [groupId, auth]);
    useEffect(() => {
        let gone = false;
        setRoles([]);
        setOptions(NO_OPTIONS);
        setGraph(null);
        void read().then((got) => {
            if (gone || !got) return;
            setRoles(got.list);
            setOptions(got.named);
            setGraph(got.tree);
        });
        return () => {
            gone = true;
        };
    }, [read]);
    const reload = async () => {
        const got = await read();
        if (!got) return;
        setRoles(got.list);
        setOptions(got.named);
        setGraph(got.tree);
    };
    // says what was done, or why not; true when it was
    const act = async (work: Promise<Done>): Promise<boolean> => {
        try {
            const { message, warning } = await work;
            toast.success(message);
            if (warning) toast.warning(warning);
            await reload();
            return true;
        } catch (error) {
            toast.error(errorText(error));
            return false;
        }
    };
    const ask = (what: "delete" | "copy", role: GroupRole) => {
        setToGroup("");
        setAsked({ what, role });
    };
    const answer = async () => {
        if (!asked || !groupId) return;
        setBusy(true);
        const { what, role } = asked;
        if (await act(what === "delete" ? deleteGroupRole(groupId, role.id, auth) : copyGroupRole(groupId, role.id, toGroup as Id, auth))) setAsked(null);
        setBusy(false);
    };

    const card = (role: GroupRole): CardView => {
        const { slideTags, simulators, chat, actions, femModels, femModelsEdit, viewTabs, operateTabs } = role.permissions;
        const isEditor = role.base === "Editor";
        const where = (wanted: FolderLevel) => [
            ...(graph ? folderRows(graph, role.folders, "hidden").filter((f) => f.own === wanted).map((f) => f.name) : []),
            ...(role.permissions.restOfGroup === wanted ? ["the rest of the group"] : []),
        ];
        const folders = (["edit", "see", "hidden"] as const)
            .map((one) => ({ one, names: where(one) }))
            .filter(({ names }) => names.length > 0)
            .map(({ one, names }) => `${folderLevelText(one)}: ${names.join(", ")}`)
            .join(" · ");
        const has = [simulators && "simulators", chat && "chat", femModels && (isEditor && !femModelsEdit ? "FEM models (only to see)" : "FEM models")].filter(Boolean).join(", ");
        return {
            title: role.name,
            subtitle: `From ${role.base}`,
            icon: <ShieldCheck size={22} />,
            color: CARD_COLORS.violet,
            description: role.description,
            lines: [
                ...(role.permissions.byFolders ? [{ icon: <FolderTree size={14} />, text: folders }] : []),
                isEditor
                    ? { icon: <Workflow size={14} />, text: `View tabs: ${levelText(viewTabs)} · Operate tabs: ${levelText(operateTabs)}` }
                    : { icon: <GalleryHorizontalEnd size={14} />, text: slideTags === null ? "All the slides" : slideTags.length ? `Slides: ${slideTags.join(", ")}` : "No slides" },
                { icon: <Play size={14} />, text: actions === null ? `The actions of ${isEditor ? "an Editor" : "a Viewer"}` : actions.length ? `Launches ${actions.join(", ")}` : "No actions" },
                { icon: chat ? <MessageSquare size={14} /> : simulators ? <SlidersHorizontal size={14} /> : <Box size={14} />, text: has ? `With ${has}` : "Without simulators, chat nor FEM models" },
                { icon: <Users size={14} />, text: role.members.length ? `${count(role.members.length, "member")}: ${role.members.join(", ")}` : "No members" },
            ],
            actions: (
                <>
                    <CardButton type="button" onClick={() => setEditing(role)}>
                        <Pencil size={14} /> Edit
                    </CardButton>
                    {groups.length > 1 && (
                        <CardButton type="button" onClick={() => ask("copy", role)}>
                            <Copy size={14} /> Copy to…
                        </CardButton>
                    )}
                    <CardButton
                        type="button"
                        $danger
                        disabled={role.members.length > 0}
                        title={role.members.length > 0 ? "Give another role to its members before" : undefined}
                        onClick={() => ask("delete", role)}
                    >
                        <Trash2 size={14} /> Delete
                    </CardButton>
                </>
            ),
        };
    };

    if (!groupId) return <p>You do not administer any group.</p>;
    if (editing) {
        return (
            <RoleForm
                title={editing === "new" ? "New role" : `Edit the role ${editing.name}`}
                initial={editing === "new" ? NEW_ROLE : { name: editing.name, description: editing.description, base: editing.base, permissions: editing.permissions, folders: editing.folders }}
                inUse={editing !== "new" && editing.members.length > 0}
                options={options}
                graph={graph}
                onCancel={() => setEditing(null)}
                onSave={async (role) => {
                    if (await act(saveGroupRole(groupId, editing === "new" ? null : editing.id, role, auth))) setEditing(null);
                }}
            />
        );
    }
    return (
        <Page>
            {groups.length > 1 && (
                <GroupPicker>
                    Group
                    <select value={groupId} onChange={(e) => setChosen(e.target.value as Id)}>
                        {groups.map((g) => (
                            <option key={g.id} value={g.id}>
                                {g.name}
                            </option>
                        ))}
                    </select>
                </GroupPicker>
            )}
            <CardList
                title="Roles"
                hint="Besides Viewer, Editor and Admin. They are given in Group members."
                items={roles}
                keyOf={(r) => r.id}
                card={card}
                sorts={SORTS}
                itemName="role"
                onCreate={() => setEditing("new")}
                reload={() => void reload()}
            />
            {asked && (
                <Ask
                    title={asked.what === "delete" ? `Delete the role ${asked.role.name}?` : `Copy the role ${asked.role.name}`}
                    go={asked.what === "delete" ? "Delete" : "Copy"}
                    busy={busy}
                    disabled={asked.what === "copy" && !toGroup}
                    onGo={() => void answer()}
                    onCancel={() => setAsked(null)}
                >
                    {asked.what === "delete" ? (
                        <p>Nobody has it. It cannot be recovered.</p>
                    ) : (
                        <>
                        {asked.role.permissions.byFolders && <p>Its folders are of this group: the copy sees nothing until you give it some there.</p>}
                        <label>
                            To the group
                            <select value={toGroup} onChange={(e) => setToGroup(e.target.value)}>
                                <option value="">Choose one</option>
                                {groups
                                    .filter((g) => g.id !== groupId)
                                    .map((g) => (
                                        <option key={g.id} value={g.id}>
                                            {g.name}
                                        </option>
                                    ))}
                            </select>
                        </label>
                        </>
                    )}
                </Ask>
            )}
        </Page>
    );
};

export default RolesContainer;

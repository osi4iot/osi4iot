// Group admin → Roles: the roles that a group makes, besides Viewer, Editor and Admin (docs/pestanas_pipeline.md §9). Each
// one starts from Viewer: which slides it sees, whether it has the simulators, the chat and the FEM models, and which
// actions it may launch. They are given to the members in Group members.
import { FC, ReactNode, useCallback, useEffect, useId, useMemo, useState } from "react";
import styled from "styled-components";
import { toast } from "react-toastify";
import { Box, Copy, GalleryHorizontalEnd, MessageSquare, Pencil, Play, ShieldCheck, SlidersHorizontal, Trash2, Users } from "lucide-react";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { focusRing, panelColors as c, PrimaryButton, SecondaryButton, Switch } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { femJobError as errorText } from "../DigitalTwin3DViewer/Workspace/femJobsApi";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import CardList, { CardView } from "../Utils/CardList";
import { CardButton } from "../Utils/cardActions";
import { byText, CARD_COLORS } from "../Utils/cardModel";
import { copyGroupRole, deleteGroupRole, GroupRole, listGroupRoles, readRoleOptions, RoleBody, RoleOptions, saveGroupRole } from "./groupRolesApi";

const NEW_ROLE: RoleBody = {
    name: "",
    description: "",
    base: "Viewer",
    permissions: { slideTags: null, simulators: true, chat: true, actions: null, femModels: true },
};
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

// What a role may name, each one once: what there is now and what it already names (a tag or an action that is gone)
export const choicesOf = (options: RoleOptions, permissions: RoleBody["permissions"]) => {
    const actions = new Map<string, { description: string; admin: boolean; twins: string[] }>();
    for (const a of options.actions) {
        const known = actions.get(a.name);
        // (several twins may have one with that name: it is given unless it is of an administrator in all of them)
        if (known) {
            known.twins.push(a.digitalTwin);
            known.admin &&= a.minRole === "Admin";
        } else actions.set(a.name, { description: a.description, admin: a.minRole === "Admin", twins: [a.digitalTwin] });
    }
    for (const name of permissions.actions ?? []) if (!actions.has(name)) actions.set(name, { description: "No digital twin has it now", admin: false, twins: [] });
    return {
        tags: [...new Set([...options.tags, ...(permissions.slideTags ?? [])])].sort((a, b) => a.localeCompare(b)),
        actions: [...actions].map(([name, a]) => ({ name, ...a })).sort((a, b) => a.name.localeCompare(b.name)),
    };
};

const RoleForm: FC<{ title: string; initial: RoleBody; options: RoleOptions; onSave: (role: RoleBody) => Promise<void>; onCancel: () => void }> = ({
    title,
    initial,
    options,
    onSave,
    onCancel,
}) => {
    const [role, setRole] = useState(initial);
    const [newTag, setNewTag] = useState("");
    const [saving, setSaving] = useState(false);
    const id = useId();
    const p = role.permissions;
    const set = (change: Partial<RoleBody["permissions"]>) => setRole((r) => ({ ...r, permissions: { ...r.permissions, ...change } }));
    const choices = useMemo(() => choicesOf(options, p), [options, p]);
    const validName = VALID_NAME.test(role.name.trim()) && role.name.trim() !== "";
    const addTag = () => {
        const tag = newTag.trim();
        if (!VALID_NAME.test(tag)) return;
        set({ slideTags: [...new Set([...(p.slideTags ?? []), tag])] });
        setNewTag("");
    };
    const flag = (key: "simulators" | "chat" | "femModels", label: string, hint: string) => (
        <div className="switch">
            <span>
                {label}
                <small>{hint}</small>
            </span>
            <Switch checked={p[key]} onChange={(on) => set({ [key]: on })} label={label} />
        </div>
    );
    return (
        <Form
            aria-label={title}
            onSubmit={(e) => {
                e.preventDefault();
                if (!validName || saving) return;
                setSaving(true);
                void onSave({ ...role, name: role.name.trim() }).finally(() => setSaving(false));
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
            <p>Who has it is a Viewer of the group, with what follows.</p>

            <fieldset>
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
                        {choices.tags.length > 0 && (
                            <div className="list">
                                {choices.tags.map((tag) => (
                                    <label key={tag}>
                                        <input type="checkbox" checked={p.slideTags!.includes(tag)} onChange={() => set({ slideTags: toggled(p.slideTags!, tag) })} />
                                        {tag}
                                    </label>
                                ))}
                            </div>
                        )}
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
            </fieldset>

            <fieldset>
                <legend>Actions</legend>
                <label>
                    <input type="radio" name={`${id}actions`} checked={p.actions === null} onChange={() => set({ actions: null })} />
                    Those of a Viewer
                </label>
                <label>
                    <input type="radio" name={`${id}actions`} checked={p.actions !== null} onChange={() => set({ actions: p.actions ?? [] })} />
                    Only these, also if they are of an Editor
                </label>
                {p.actions !== null &&
                    (choices.actions.length === 0 ? (
                        <small>No digital twin of the group has actions (Action nodes of its pipeline).</small>
                    ) : (
                        <div className="list">
                            {choices.actions.map((a) => (
                                <label key={a.name}>
                                    <input
                                        type="checkbox"
                                        disabled={a.admin && !p.actions!.includes(a.name)}
                                        checked={p.actions!.includes(a.name)}
                                        onChange={() => set({ actions: toggled(p.actions!, a.name) })}
                                    />
                                    <span>
                                        {a.name}
                                        <small>{[a.admin ? "Only for administrators" : a.description, a.twins.join(", ")].filter(Boolean).join(" · ")}</small>
                                    </span>
                                </label>
                            ))}
                        </div>
                    ))}
            </fieldset>

            <fieldset>
                <legend>What else it has</legend>
                {flag("simulators", "Simulators", "It moves the simulators, and only it sees the results")}
                {flag("chat", "Chat with the assistant", "Also from Telegram")}
                {flag("femModels", "FEM models", "It reads them in their tab, without changing them")}
            </fieldset>

            <footer>
                <SecondaryButton type="button" onClick={onCancel}>
                    Cancel
                </SecondaryButton>
                <PrimaryButton type="submit" disabled={!validName || saving}>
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
    const [editing, setEditing] = useState<GroupRole | "new" | null>(null);
    const [asked, setAsked] = useState<{ what: "delete" | "copy"; role: GroupRole } | null>(null);
    const [toGroup, setToGroup] = useState("");
    const [busy, setBusy] = useState(false);

    const read = useCallback(async () => {
        if (!groupId) return;
        try {
            const [list, named] = await Promise.all([listGroupRoles(groupId, auth), readRoleOptions(groupId, auth)]);
            return { list, named };
        } catch (error) {
            toast.error(`The roles could not be read: ${errorText(error)}`);
        }
    }, [groupId, auth]);
    useEffect(() => {
        let gone = false;
        setRoles([]);
        setOptions(NO_OPTIONS);
        void read().then((got) => {
            if (gone || !got) return;
            setRoles(got.list);
            setOptions(got.named);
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
    };
    // says what was done, or why not; true when it was
    const act = async (work: Promise<string>): Promise<boolean> => {
        try {
            toast.success(await work);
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
        const { slideTags, simulators, chat, actions, femModels } = role.permissions;
        const has = [simulators && "simulators", chat && "chat", femModels && "FEM models"].filter(Boolean).join(", ");
        return {
            title: role.name,
            subtitle: "From Viewer",
            icon: <ShieldCheck size={22} />,
            color: CARD_COLORS.violet,
            description: role.description,
            lines: [
                { icon: <GalleryHorizontalEnd size={14} />, text: slideTags === null ? "All the slides" : slideTags.length ? `Slides: ${slideTags.join(", ")}` : "No slides" },
                { icon: <Play size={14} />, text: actions === null ? "The actions of a Viewer" : actions.length ? `Launches ${actions.join(", ")}` : "No actions" },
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
                initial={editing === "new" ? NEW_ROLE : { name: editing.name, description: editing.description, base: editing.base, permissions: editing.permissions }}
                options={options}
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
                    )}
                </Ask>
            )}
        </Page>
    );
};

export default RolesContainer;

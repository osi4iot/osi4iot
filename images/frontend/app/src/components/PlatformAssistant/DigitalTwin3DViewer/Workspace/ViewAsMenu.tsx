// "View as…" in the top bar of the viewer, for an administrator of the group: the digital twin as a Viewer sees it, or as
// who has one of the roles of the group. While it lasts, its place says so and has the way back.
import { FC, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { Eye, Loader2, ShieldCheck, Undo2 } from "lucide-react";
import { listGroupRoles } from "../../GroupAdminOptions/groupRolesApi";
import { femJobError as errorText } from "./femJobsApi";
import type { ApiAuth } from "./viewerLayoutApi";
import { Button } from "./ViewerDataMenu";
import { VIEW_AS_VIEWER, viewAsOf, type ViewAsRole } from "./viewerRole";

const Wrap = styled.div`
    position: relative;
    margin-right: 6px;
`;

const Menu = styled.div`
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: 1200;
    width: 280px;
    max-height: min(420px, calc(100vh - 140px));
    overflow-y: auto;
    padding: 6px;
    background: #16181c;
    border: 1px solid #2c3137;
    border-radius: 10px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
    color: #e6e8eb;
    font: 400 14px Roboto, "Helvetica Neue", Arial, sans-serif;

    button {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        background: transparent;
        border: none;
        border-radius: 7px;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
    }
    button:hover,
    button:focus-visible {
        background: #23272d;
        outline: none;
    }
    svg {
        flex: none;
        width: 15px;
        height: 15px;
        color: #9aa1aa;
    }
    p,
    small {
        margin: 0;
        color: #9aa1aa;
        font-size: 12px;
    }
    p {
        padding: 6px 10px;
    }
    small {
        display: block;
    }
`;

const Now = styled.div`
    display: flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    box-sizing: border-box;
    margin-right: 6px;
    padding: 0 4px 0 10px;
    border: 1px solid #f2a93b;
    border-radius: 8px;
    background: #2a1d10;
    color: #f3e6d4;
    font: 500 13px Roboto, "Helvetica Neue", Arial, sans-serif;
    white-space: nowrap;

    > svg {
        width: 15px;
        height: 15px;
        color: #f2a93b;
    }
    button {
        height: 26px;
    }
`;

const Nothing = styled.div`
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 6px;
    padding: 24px;
    text-align: center;
    color: #9aa1aa;
    font: 400 14px Roboto, "Helvetica Neue", Arial, sans-serif;

    strong {
        color: #e6e8eb;
        font-size: 16px;
        font-weight: 500;
    }
`;

// In place of the slides, for a role that sees none of those of the digital twin
export const NoSlidesNotice: FC<{ role: string | null }> = ({ role }) => (
    <Nothing role="status">
        <strong>There are no slides for your role here</strong>
        <span>{role ? `The role ${role} sees none of the slides of this digital twin.` : ""} An administrator of the group can change it.</span>
    </Nothing>
);

// In place of the canvas, when the pipeline has no tab that the role sees
export const NoTabsNotice: FC<{ role: string | null }> = ({ role }) => (
    <Nothing role="status">
        <strong>There are no tabs for your role here</strong>
        <span>{role ? `The pipeline of this digital twin has no tab that the role ${role} sees.` : ""}</span>
    </Nothing>
);

interface ViewAsMenuProps {
    groupId: Id;
    auth: ApiAuth;
    viewAs: ViewAsRole | null;
    onChange: (role: ViewAsRole | null) => Promise<void>;
}

const ViewAsMenu: FC<ViewAsMenuProps> = ({ groupId, auth, viewAs, onChange }) => {
    const [open, setOpen] = useState(false);
    const [roles, setRoles] = useState<ViewAsRole[] | string | null>(null); // (a text: why they could not be read)
    const [busy, setBusy] = useState(false);
    const wrapRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        let gone = false;
        setRoles(null);
        listGroupRoles(groupId, auth).then(
            (list) => !gone && setRoles(list.map(viewAsOf)),
            (error) => !gone && setRoles(errorText(error)),
        );
        const away = (e: MouseEvent) => {
            if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("mousedown", away);
        return () => {
            gone = true;
            document.removeEventListener("mousedown", away);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, groupId]);
    const change = (role: ViewAsRole | null) => {
        setOpen(false);
        setBusy(true);
        void onChange(role).finally(() => setBusy(false));
    };

    if (viewAs) {
        return (
            <Now role="status">
                <Eye aria-hidden="true" />
                {`As ${viewAs.name}`}
                <Button type="button" disabled={busy} aria-label="Back to your view" title="Back to your view. What you launch here is launched by you" onClick={() => change(null)}>
                    <Undo2 aria-hidden="true" />
                    <span>Back</span>
                </Button>
            </Now>
        );
    }
    const item = (role: ViewAsRole, hint: string) => (
        <button key={role.id ?? "viewer"} type="button" role="menuitem" onClick={() => change(role)}>
            <ShieldCheck aria-hidden="true" />
            <span>
                {role.name}
                <small>{hint}</small>
            </span>
        </button>
    );
    return (
        <Wrap ref={wrapRef} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
            <Button type="button" disabled={busy} aria-label="View as…" title="See the digital twin as a role of the group does" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                {busy ? <Loader2 className="spin" aria-hidden="true" /> : <Eye aria-hidden="true" />}
                <span>View as…</span>
            </Button>
            {open && (
                <Menu role="menu" aria-label="View as">
                    {item(VIEW_AS_VIEWER, "Every slide, without editing")}
                    {Array.isArray(roles) ? (
                        roles.map((role) => item(role, `A role of the group, from ${role.base}`))
                    ) : (
                        <p>{roles ?? "Reading the roles…"}</p>
                    )}
                    {Array.isArray(roles) && roles.length === 0 && <p>The group has no roles of its own: make them in Group admin → Roles.</p>}
                </Menu>
            )}
        </Wrap>
    );
};

export default ViewAsMenu;

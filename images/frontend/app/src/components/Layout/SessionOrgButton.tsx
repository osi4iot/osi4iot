// The account and the organization of the session, and the way to work in another one
import { FC } from "react";
import { useLocation, useNavigate } from "react-router";
import styled from "styled-components";
import { ChevronsUpDown, Landmark } from "lucide-react";
import { useSessionOrg, useSessionOrgStore } from "../../state/sessionOrg";
import { SELECT_ORG_ROUTE } from "../../routers/sessionRoutes";
import { appFont, shellColors as c } from "./TopBar";

const Button = styled.button<{ $wide: boolean }>`
    height: 36px;
    min-width: 0;
    ${({ $wide }) => ($wide ? "margin: 10px 10px 0; flex-shrink: 0;" : "max-width: 340px;")}
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    border: 1px solid ${c.border};
    border-radius: 9px;
    background: transparent;
    color: ${c.textSoft};
    font: 400 13px ${appFont};
    text-align: left;
    cursor: pointer;

    &:hover:enabled {
        background: ${c.hover};
        color: #ffffff;
    }
    &:disabled {
        cursor: default;
    }
    &:focus-visible {
        outline: 2px solid ${c.accent};
        outline-offset: 1px;
    }
    svg {
        flex-shrink: 0;
        color: ${c.textMuted};
    }
    span {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    small {
        color: ${c.textMuted};
        font-size: inherit;
    }
`;

const SessionOrgButton: FC<{ wide?: boolean }> = ({ wide = false }) => {
    const org = useSessionOrg();
    const onlyOne = useSessionOrgStore((state) => state.choices === 1);
    const location = useLocation();
    const navigate = useNavigate();
    if (!org) return null;
    const text = `${org.accountName} · ${org.name}`;
    return (
        <Button
            type="button"
            $wide={wide}
            aria-label={text}
            disabled={onlyOne}
            title={onlyOne ? text : `${text}. Click to work in another organization`}
            onClick={() => navigate(SELECT_ORG_ROUTE, { state: { from: location, change: true } })}
        >
            <Landmark size={16} aria-hidden />
            <span>
                <small>{org.accountName} · </small>
                {org.name}
            </span>
            {!onlyOne && <ChevronsUpDown size={14} aria-hidden />}
        </Button>
    );
};

export default SessionOrgButton;

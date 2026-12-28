// After signing in: the account and the organization to work in. Home and Group admin are only of it; it is changed from
// the top bar, without signing out. Who has only one enters it without being asked.
import { FC, SyntheticEvent, useEffect, useMemo, useState } from "react";
import { Location, useLocation, useNavigate } from "react-router";
import styled from "styled-components";
import Header from "../components/Layout/Header";
import Main from "../components/Layout/Main";
import PageLoader from "../components/Layout/PageLoader";
import { appFont, shellColors as c } from "../components/Layout/TopBar";
import { NAV_LAYERS } from "../components/Layout/platformAssistantNav";
import { PLATFORM_ASSISTANT_ROUTES } from "../components/PlatformAssistant/Utils/platformAssistantOptions";
import { useAuthState } from "../contexts/authContext";
import { useUserRole } from "../state/sessionStore";
import { lastOrgOf, openSessionOrg, SessionOrg, useSessionOrg } from "../state/sessionOrg";
import { useEnsureUserRole } from "../tools/useEnsureUserRole";
import { useSessionOrganizations } from "../tools/useSessionOrganizations";

const Card = styled.form`
    width: min(380px, calc(100% - 32px));
    box-sizing: border-box;
    margin: 40px 16px;
    padding: 24px;
    display: flex;
    flex-direction: column;
    gap: 18px;
    border: 1px solid ${c.border};
    border-radius: 14px;
    background: ${c.content};
    color: ${c.text};
    font: 400 14px ${appFont};

    h1 {
        margin: 0;
        font: 500 20px ${appFont};
    }
    p {
        margin: 0;
        color: ${c.textMuted};
        line-height: 1.45;
    }
    label {
        display: flex;
        flex-direction: column;
        gap: 6px;
        color: ${c.textSoft};
    }
    select {
        height: 40px;
        padding: 0 10px;
        border: 1px solid #3a4048;
        border-radius: 8px;
        background: ${c.page};
        color: ${c.text};
        font: 400 15px ${appFont};
    }
    select:focus-visible,
    button:focus-visible {
        outline: 2px solid ${c.accent};
        outline-offset: 1px;
    }
`;

const Buttons = styled.div`
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 10px;
`;

const Button = styled.button<{ $main?: boolean }>`
    height: 38px;
    padding: 0 18px;
    border: 1px solid ${({ $main }) => ($main ? c.accent : "#3a4048")};
    border-radius: 8px;
    background: ${({ $main }) => ($main ? c.accent : "transparent")};
    color: ${({ $main }) => ($main ? "#ffffff" : c.textSoft)};
    font: 500 14px ${appFont};
    cursor: pointer;
`;

// (two accounts may have the same name, and one two organizations: then, with their ids)
const nameIn = (all: { id: number; name: string }[], one: { id: number; name: string }) =>
    all.some((other) => other.id !== one.id && other.name === one.name) ? `${one.name} (${one.id})` : one.name;

const Choice: FC<{ orgs: SessionOrg[]; first: SessionOrg; onAccept: (org: SessionOrg) => void; onCancel?: () => void }> = ({
    orgs,
    first,
    onAccept,
    onCancel,
}) => {
    const [org, setOrg] = useState(first);
    const accounts = useMemo(() => [...new Map(orgs.map((o) => [o.accountId, { id: o.accountId, name: o.accountName }])).values()], [orgs]);
    const ofAccount = orgs.filter((o) => o.accountId === org.accountId);
    const choose = (found: SessionOrg | undefined) => found && setOrg(found);
    return (
        <Card
            onSubmit={(e: SyntheticEvent) => {
                e.preventDefault();
                onAccept(org);
            }}
        >
            <h1>Where do you want to work?</h1>
            <label>
                Account
                <select value={org.accountId} onChange={(e) => choose(orgs.find((o) => o.accountId === Number(e.target.value)))}>
                    {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                            {nameIn(accounts, a)}
                        </option>
                    ))}
                </select>
            </label>
            <label>
                Organization
                <select value={org.id} onChange={(e) => choose(orgs.find((o) => o.id === Number(e.target.value)))}>
                    {ofAccount.map((o) => (
                        <option key={o.id} value={o.id}>
                            {nameIn(ofAccount, o)}
                        </option>
                    ))}
                </select>
            </label>
            <p>Home and Group admin will show only this organization. You can change it later in the top bar.</p>
            <Buttons>
                {onCancel && (
                    <Button type="button" onClick={onCancel}>
                        Cancel
                    </Button>
                )}
                <Button type="submit" $main>
                    Enter
                </Button>
            </Buttons>
        </Card>
    );
};

const SelectOrganizationPage: FC = () => {
    useEnsureUserRole();
    const navigate = useNavigate();
    const { from, change } = (useLocation().state ?? {}) as { from?: Location; change?: boolean };
    const { userName } = useAuthState();
    const userRole = useUserRole();
    const current = useSessionOrg();
    const { orgs, failed, retry } = useSessionOrganizations();

    const goOn = () => navigate(from ?? PLATFORM_ASSISTANT_ROUTES.HOME, { replace: true });
    const enter = (org: SessionOrg) => {
        openSessionOrg(org, userName);
        goOn();
    };
    const only = orgs?.length === 1 ? orgs[0] : null;
    useEffect(() => {
        if (only) enter(only);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [only]);

    const page = () => {
        if (failed) {
            return (
                <Card as="section">
                    <h1>Your organizations could not be read</h1>
                    <Buttons>
                        <Button type="button" $main onClick={retry}>
                            Try again
                        </Button>
                    </Buttons>
                </Card>
            );
        }
        if (!orgs || only) return <PageLoader />;
        if (orgs.length === 0) {
            // (the administrator of a new account makes its first organization there)
            const others = NAV_LAYERS.filter((layer) => ["user", "account"].includes(layer.key) && (!layer.roles.length || layer.roles.includes(userRole)));
            return (
                <Card as="section">
                    <h1>There is no organization yet</h1>
                    <p>
                        {userRole === "AccountAdmin"
                            ? "Make the first one of your account in Account admin → Organizations."
                            : "You are not a member of any group. Ask the administrator of your organization to add you to one."}
                    </p>
                    <Buttons>
                        {others.map((layer) => (
                            <Button key={layer.key} type="button" onClick={() => navigate(layer.route)}>
                                {layer.label}
                            </Button>
                        ))}
                    </Buttons>
                </Card>
            );
        }
        const known = current ?? lastOrgOf(userName);
        return <Choice orgs={orgs} first={orgs.find((o) => o.id === known?.id) ?? orgs[0]} onAccept={enter} onCancel={change && current ? goOn : undefined} />;
    };

    return (
        <>
            <Header />
            <Main>{page()}</Main>
        </>
    );
};

export default SelectOrganizationPage;

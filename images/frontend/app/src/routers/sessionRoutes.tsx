// Where signing in leads, and the pages that need the organization of the session (Home and Group admin)
import { FC, ReactElement } from "react";
import { Location, Navigate, useLocation } from "react-router";
import { useChangesStore } from "../state/platformChanges";
import { useSessionOrg, useSessionOrgStore } from "../state/sessionOrg";
import { useSessionOrganizations } from "../tools/useSessionOrganizations";

export const SELECT_ORG_ROUTE = "/select_organization";
const ASSISTANT = "/platform_assistant";

// The pages out of the platform assistant (the approvals and the alarms of a message, the phone's sensors) are of all the
// organizations of the user: they do not wait for one to be chosen
export const AfterSignIn: FC<{ from?: Location }> = ({ from }) => {
    const org = useSessionOrg();
    if (org || (from && !from.pathname.startsWith(ASSISTANT))) return <Navigate to={from ?? "/"} replace />;
    return <Navigate to={SELECT_ORG_ROUTE} replace state={{ from }} />;
};

export const WithSessionOrg: FC<{ children: ReactElement }> = ({ children }) => {
    const location = useLocation();
    const org = useSessionOrg();
    // the one kept in the browser may be of the user no longer: it is checked once, and when the organizations change
    const checked = useSessionOrgStore((s) => s.choices !== null);
    const changed = useChangesStore((s) => s.orgs > 0);
    useSessionOrganizations((!checked || changed) && org !== null);
    if (!org) return <Navigate to={SELECT_ORG_ROUTE} replace state={{ from: location }} />;
    return children;
};

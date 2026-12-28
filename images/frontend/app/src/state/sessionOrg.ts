// The organization of the session: it is chosen, with its account, when signing in (SelectOrganizationPage), and the
// pages of Home and Group admin only ask for what is of it (tables.ts). Kept with the user in the browser: reloading the
// page goes on in it; signing out closes it, and it is the one offered the next time.
import { create } from "zustand";
import { queryClient } from "./queryClient";
import { resetSectionStores } from "./createSectionStore";
import { useUiStore } from "./uiStore";

// (admin_api: auth/session_organizations)
export interface SessionOrg {
    id: number;
    name: string;
    acronym: string;
    isMain: boolean;
    accountId: number;
    accountName: string;
}

const KEY = "iot_platform_session_org";
interface Kept {
    userName: string;
    org: SessionOrg;
    open: boolean;
}

const read = <T,>(key: string): T | null => {
    try {
        return JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
    } catch {
        return null;
    }
};
const keptBy = (userName: string | undefined): Kept | null => {
    const kept = read<Kept>(KEY);
    return kept && userName && kept.userName === userName && kept.org?.id ? kept : null;
};
const signedIn = () => read<{ userName?: string }>("iot_platform_auth")?.userName;

const opened = (): SessionOrg | null => {
    const kept = keptBy(signedIn());
    return kept?.open ? kept.org : null;
};

interface SessionOrgState {
    org: SessionOrg | null;
    // how many there are to choose from; null: not known yet
    choices: number | null;
}
export const useSessionOrgStore = create<SessionOrgState>()(() => ({ org: opened(), choices: null }));

export const useSessionOrg = () => useSessionOrgStore((s) => s.org);
export const useSessionOrgId = () => useSessionOrgStore((s) => s.org?.id ?? null);
export const sessionOrgId = () => useSessionOrgStore.getState().org?.id ?? null;

// The one of the last session of this user
export const lastOrgOf = (userName: string): SessionOrg | null => keptBy(userName)?.org ?? null;

const keep = (kept: Kept) => localStorage.setItem(KEY, JSON.stringify(kept));

// Another one: what the pages of Home and Group admin had open was of the one before
export const openSessionOrg = (org: SessionOrg, userName: string) => {
    if (sessionOrgId() !== org.id) {
        useUiStore.setState(({ values }) => ({
            values: Object.fromEntries(Object.entries(values).filter(([key]) => !/^(home|group)\./.test(key))),
        }));
        resetSectionStores();
        queryClient.removeQueries({ queryKey: ["table"] });
    }
    keep({ userName, org, open: true });
    useSessionOrgStore.setState({ org });
};

export const closeSessionOrg = () => {
    const kept = read<Kept>(KEY);
    if (kept) keep({ ...kept, open: false });
    useSessionOrgStore.setState({ org: null, choices: null });
};

// What admin_api says now of the organizations of the user: the one of the session may have changed its name, or be of
// the user no longer
export const checkSessionOrg = (orgs: SessionOrg[], userName: string) => {
    useSessionOrgStore.setState({ choices: orgs.length });
    const { org } = useSessionOrgStore.getState();
    if (!org) return;
    const now = orgs.find((one) => one.id === org.id);
    if (now) openSessionOrg(now, userName);
    else closeSessionOrg();
};

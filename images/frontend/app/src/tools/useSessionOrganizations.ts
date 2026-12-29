// The organizations the user may work in, with their accounts (null while they are read), read once by who asks for them
import { useCallback, useEffect, useState } from "react";
import { AxiosError } from "axios";
import { useAuthDispatch, useAuthState } from "../contexts/authContext";
import { useChangesStore } from "../state/platformChanges";
import { checkSessionOrg, SessionOrg } from "../state/sessionOrg";
import { getAxiosInstance } from "./axiosIntance";
import axiosErrorHandler from "./axiosErrorHandler";
import { axiosAuth, getDomainName, getProtocol } from "./tools";

export const useSessionOrganizations = (enabled = true) => {
    const { accessToken, refreshToken, userName } = useAuthState();
    const authDispatch = useAuthDispatch();
    const [orgs, setOrgs] = useState<SessionOrg[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [tries, setTries] = useState(0);
    // an organization or an account made, renamed or deleted: they are read again
    const changes = useChangesStore((s) => s.orgs);

    useEffect(() => {
        if (!enabled || !accessToken) return;
        let live = true;
        getAxiosInstance(refreshToken, authDispatch)
            .get(`${getProtocol()}://${getDomainName()}/admin_api/auth/session_organizations`, axiosAuth(accessToken))
            .then((response) => {
                if (!live) return;
                const read = response.data as SessionOrg[];
                checkSessionOrg(read, userName);
                setFailed(false);
                setOrgs(read);
            })
            .catch((error: AxiosError) => {
                if (!live) return;
                setFailed(true);
                axiosErrorHandler(error, authDispatch);
            });
        return () => {
            live = false;
        };
    }, [enabled, tries, changes, accessToken, refreshToken, userName, authDispatch]);

    const retry = useCallback(() => setTries((n) => n + 1), []);
    return { orgs, failed, retry };
};

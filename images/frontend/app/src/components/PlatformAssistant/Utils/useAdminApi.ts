// Requests to admin_api that say what went wrong instead of showing it: for the forms that keep open and explain it
import { useMemo } from "react";
import { AxiosError } from "axios";
import { logout, useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";

export interface ApiAnswer<T> {
    data?: T;
    // null: it went well
    problem: string | null;
    // the HTTP status when it did not; 409: it is in use, and it may be confirmed
    status?: number;
}

export interface AdminApi {
    send: <T = { message: string }>(method: "get" | "post" | "patch" | "put" | "delete", path: string, body?: unknown) => Promise<ApiAnswer<T>>;
}

export const useAdminApi = (): AdminApi => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    return useMemo<AdminApi>(
        () => ({
            send: async (method, path, body) => {
                const url = `${getProtocol()}://${getDomainName()}/admin_api/${path}`;
                const http = getAxiosInstance(refreshToken, authDispatch);
                const config = axiosAuth(accessToken);
                try {
                    const response = await (method === "get" || method === "delete" ? http[method](url, config) : http[method](url, body, config));
                    return { data: response.data, problem: null };
                } catch (error) {
                    const response = (error as AxiosError<{ message?: string }>).response;
                    const problem = response?.data?.message ?? (error as Error).message ?? "It could not be done";
                    if (problem === "jwt expired") logout(authDispatch);
                    return { problem, status: response?.status };
                }
            },
        }),
        [accessToken, refreshToken, authDispatch],
    );
};

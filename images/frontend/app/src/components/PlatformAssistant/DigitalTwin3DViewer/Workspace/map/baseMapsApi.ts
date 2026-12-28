// The base maps of the account of a group (admin_api baseMapAccess.ts): PMTiles archives in the bucket, each with a presigned URL
// of its archive that lasts a window of time. They are read again before the URLs end.
import { useEffect, useState } from "react";
import { axiosAuth } from "../../../../../tools/tools";
import { getAxiosInstance } from "../../../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../../Utils/constants";
import type { ApiAuth } from "../viewerLayoutApi";

export interface BaseMap {
    name: string;
    bounds: [number, number, number, number];
    center: [number, number, number];
    minZoom: number;
    maxZoom: number;
    attribution: string;
    bytes: number;
    created: string;
    url: string;
}

export interface BaseMaps {
    maps: BaseMap[];
    expiresAt: string;
    status: "ready" | "unreachable";
}

export const fetchBaseMaps = async (groupId: number, auth: ApiAuth): Promise<BaseMaps> => {
    const response = await getAxiosInstance(auth.refreshToken, auth.authDispatch).get(
        `${PROTOCOL}://${DOMAIN_NAME}/admin_api/base_maps/${groupId}`,
        axiosAuth(auth.accessToken) as any,
    );
    return response.data as BaseMaps;
};

// read again this long before the URLs end, and at least this often
const RENEW_BEFORE_MS = 5 * 60 * 1000;
const RENEW_MIN_MS = 60 * 1000;

// the base maps, kept fresh; one read for all the Map panels of a group
const shared = new Map<number, { value: BaseMaps | null; error: string | null; listeners: Set<() => void>; timer?: ReturnType<typeof setTimeout> }>();

const load = (groupId: number, auth: ApiAuth) => {
    const entry = shared.get(groupId);
    if (!entry) return;
    clearTimeout(entry.timer);
    fetchBaseMaps(groupId, auth)
        .then((value) => {
            entry.value = value;
            entry.error = null;
            const ends = Date.parse(value.expiresAt);
            const wait = Number.isFinite(ends) ? Math.max(RENEW_MIN_MS, ends - Date.now() - RENEW_BEFORE_MS) : 10 * RENEW_MIN_MS;
            entry.timer = setTimeout(() => load(groupId, auth), wait);
        })
        .catch((error: unknown) => {
            entry.error = error instanceof Error ? error.message : String(error);
            entry.timer = setTimeout(() => load(groupId, auth), RENEW_MIN_MS);
        })
        .finally(() => entry.listeners.forEach((l) => l()));
};

export const useBaseMaps = (groupId: number | undefined, auth: ApiAuth | undefined): { maps: BaseMap[]; loaded: boolean; error: string | null; unreachable: boolean } => {
    const [, setTick] = useState(0);
    useEffect(() => {
        if (groupId === undefined || !auth) return;
        let entry = shared.get(groupId);
        const fresh = !entry;
        if (!entry) {
            entry = { value: null, error: null, listeners: new Set() };
            shared.set(groupId, entry);
        }
        const listener = () => setTick((t) => t + 1);
        entry.listeners.add(listener);
        if (fresh) load(groupId, auth);
        else listener();
        return () => {
            entry.listeners.delete(listener);
            if (entry.listeners.size === 0) {
                clearTimeout(entry.timer);
                shared.delete(groupId);
            }
        };
        // auth changes with every token: the first one starts the reads
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groupId]);
    const entry = groupId === undefined ? undefined : shared.get(groupId);
    return {
        maps: entry?.value?.maps ?? [],
        loaded: !!entry?.value || !!entry?.error,
        error: entry?.error ?? null,
        unreachable: entry?.value?.status === "unreachable",
    };
};

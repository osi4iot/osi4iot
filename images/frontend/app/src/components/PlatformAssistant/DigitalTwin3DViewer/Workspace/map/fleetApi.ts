// The fleet of a Map panel (fleet.ts) kept fresh: the subassets of the digital twin's asset as admin_api gives them
// (GET asset_graph/:groupId/subassets/:assetId, with the position kept in their state and the subjects of their
// geolocation sensors), their routes when a trail is drawn (GET asset_graph/:groupId/routes/:assetId), their live
// positions by NATS (the topics of their geolocation sensors; and, for those that a pipeline places, the notice that
// their state changed, assetstate.Group_<uid>.Asset_<uid>, after which the positions are read again, at most every
// 3 s), and read again when the asset graph of the group changes (assetgraph.Group_<uid>).
import { useEffect, useRef, useState } from "react";
import type { NatsConnection } from "@nats-io/nats-core";
import { axiosAuth } from "../../../../../tools/tools";
import { getAxiosInstance } from "../../../../../tools/axiosIntance";
import { StringCodec } from "../../../../../tools/natsCodec";
import { DOMAIN_NAME, PROTOCOL } from "../../Utils/constants";
import type { ApiAuth } from "../viewerLayoutApi";
import { positionOfMessage } from "../../../Geolocation/liveAssetPositions";
import { assetStateSubject } from "../assetStatePanel";
import { EMPTY_FLEET, Fleet, FleetAsset, trimTrails, withLivePosition } from "./fleet";

const sc = StringCodec();
// the markers move at most this often (a phone sends its position every second or so)
const FLUSH_MS = 1000;
// the dimmed ones and the old points of the trails, looked at again
const TICK_MS = 60 * 1000;
// the positions written in the states, read again at most this often
const STATES_MS = 3000;

export interface FleetTarget {
    groupId: Id;
    groupUid: string;
    // the digital twin's asset (the root of the fleet)
    assetId: Id;
    // the hours of trail (0: none)
    trailHours: number;
}

interface SubassetRow {
    assetUid: string;
    description: string;
    iconSvgString?: string;
    path?: string[];
    longitude: number;
    latitude: number;
    position: { latitude: number; longitude: number; at: string | null } | null;
    natsSubjects?: string[];
}

const base = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/asset_graph`;

// a subasset as admin_api gives it, as the fleet keeps it
export const fleetAssetOf = (row: SubassetRow): FleetAsset => {
    const at = row.position?.at ? Date.parse(row.position.at) : NaN;
    return {
        assetUid: row.assetUid,
        name: row.description || row.assetUid,
        ...(row.iconSvgString ? { icon: row.iconSvgString } : {}),
        path: Array.isArray(row.path) ? row.path.filter((p) => typeof p === "string") : [],
        base: { lon: Number(row.longitude), lat: Number(row.latitude) },
        position: row.position ? { lon: Number(row.position.longitude), lat: Number(row.position.latitude), at: Number.isFinite(at) ? at : null } : null,
    };
};

// The positions read again: the fleet with those that changed (their trails one point longer)
export const withKeptPositions = (fleet: Fleet, rows: SubassetRow[], trail: boolean): Fleet => {
    let next = fleet;
    for (const row of rows) {
        const kept = fleetAssetOf(row).position;
        const now = next.assets.find((a) => a.assetUid === row.assetUid)?.position;
        if (!kept || kept.at === null || (now && now.at !== null && now.at >= kept.at)) continue;
        next = withLivePosition(next, row.assetUid, kept.lon, kept.lat, kept.at, trail);
    }
    return next;
};

// the asset of each subject of the geolocation sensors
export const subjectsOf = (rows: SubassetRow[]): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const row of rows) for (const subject of row.natsSubjects ?? []) if (subject) out[subject] = row.assetUid;
    return out;
};

export const useFleet = (target: FleetTarget | null, auth: ApiAuth | undefined, natsClient: NatsConnection | null): { fleet: Fleet; now: number } => {
    const [fleet, setFleet] = useState<Fleet>(EMPTY_FLEET);
    const [subjects, setSubjects] = useState<Record<string, string>>({});
    const [now, setNow] = useState(() => Date.now());
    const [reload, setReload] = useState(0);
    const authRef = useRef(auth);
    authRef.current = auth;
    const key = target ? `${target.groupId}|${target.assetId}|${target.trailHours}` : "";

    // the subassets (and their routes)
    useEffect(() => {
        if (!target || !authRef.current) {
            setFleet(EMPTY_FLEET);
            setSubjects({});
            return;
        }
        let live = true;
        const { accessToken, refreshToken, authDispatch } = authRef.current;
        const axios = getAxiosInstance(refreshToken, authDispatch);
        const read = async () => {
            const rows = (await axios.get(`${base}/${target.groupId}/subassets/${target.assetId}`, axiosAuth(accessToken) as any)).data as SubassetRow[];
            let trails: Fleet["trails"] = {};
            if (target.trailHours > 0) {
                trails = (await axios.get(`${base}/${target.groupId}/routes/${target.assetId}?hours=${target.trailHours}`, axiosAuth(accessToken) as any))
                    .data as Fleet["trails"];
            }
            if (!live) return;
            setFleet({ assets: (rows ?? []).map(fleetAssetOf), trails: trails ?? {} });
            setSubjects(subjectsOf(rows ?? []));
        };
        read().catch((error: unknown) => console.warn("Map panel: the subassets could not be read:", error));
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, reload]);

    // the graph of the group changed: read again (once for several changes)
    const groupUid = target?.groupUid ?? "";
    const trail = (target?.trailHours ?? 0) > 0;
    useEffect(() => {
        if (!natsClient || !groupUid) return;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const sub = natsClient.subscribe(`assetgraph.Group_${groupUid}`);
        (async () => {
            for await (const _msg of sub) {
                if (timer === null) {
                    timer = setTimeout(() => {
                        timer = null;
                        setReload((n) => n + 1);
                    }, FLUSH_MS);
                }
            }
        })().catch(() => undefined);
        return () => {
            if (timer !== null) clearTimeout(timer);
            sub.unsubscribe();
        };
    }, [natsClient, groupUid]);

    // the positions that the pipelines write in the states of the subassets
    const assetId = target?.assetId ?? "";
    const groupId = target?.groupId ?? "";
    const fleetUids = fleet.assets
        .map((a) => a.assetUid)
        .sort()
        .join(",");
    useEffect(() => {
        if (!natsClient || !groupUid || !fleetUids || !authRef.current) return;
        const { accessToken, refreshToken, authDispatch } = authRef.current;
        const axios = getAxiosInstance(refreshToken, authDispatch);
        let timer: ReturnType<typeof setTimeout> | null = null;
        let last = 0;
        let stopped = false;
        const read = () => {
            timer = null;
            last = Date.now();
            axios
                .get(`${base}/${groupId}/subassets/${assetId}`, axiosAuth(accessToken) as any)
                .then((response) => {
                    if (!stopped) setFleet((f) => withKeptPositions(f, (response.data ?? []) as SubassetRow[], trail));
                })
                .catch(() => undefined);
        };
        // (one by one: who has a role by folders may not listen to those of the whole group)
        const subs = fleetUids.split(",").map((uid) => natsClient.subscribe(assetStateSubject(groupUid, uid)));
        for (const sub of subs) {
            (async () => {
                for await (const _msg of sub) {
                    if (stopped || timer !== null) continue;
                    timer = setTimeout(read, Math.max(0, last + STATES_MS - Date.now()));
                }
            })().catch(() => undefined);
        }
        return () => {
            stopped = true;
            if (timer !== null) clearTimeout(timer);
            subs.forEach((sub) => sub.unsubscribe());
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [natsClient, groupUid, groupId, assetId, fleetUids, trail]);

    // the live positions
    const subjectsKey = Object.keys(subjects).sort().join(",");
    useEffect(() => {
        if (!natsClient || subjectsKey === "") return;
        const assetOf = { ...subjects };
        let pending: Record<string, { lon: number; lat: number; at: number }> = {};
        let timer: ReturnType<typeof setTimeout> | null = null;
        let stopped = false;
        const flush = () => {
            timer = null;
            if (stopped) return;
            const positions = pending;
            pending = {};
            setFleet((f) => Object.entries(positions).reduce((acc, [uid, p]) => withLivePosition(acc, uid, p.lon, p.lat, p.at, trail), f));
        };
        const subscriptions = Object.keys(assetOf).map((subject) => natsClient.subscribe(subject));
        for (const sub of subscriptions) {
            (async () => {
                for await (const msg of sub) {
                    if (stopped) break;
                    const assetUid = assetOf[msg.subject];
                    const position = assetUid ? positionOfMessage(sc.decode(msg.data)) : null;
                    if (!assetUid || !position) continue;
                    pending[assetUid] = { lon: position.longitude, lat: position.latitude, at: Date.now() };
                    if (timer === null) timer = setTimeout(flush, FLUSH_MS);
                }
            })().catch(() => undefined);
        }
        return () => {
            stopped = true;
            if (timer !== null) clearTimeout(timer);
            for (const sub of subscriptions) sub.unsubscribe();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [natsClient, subjectsKey, trail]);

    // every minute: who has been quiet, and the old points of the trails
    const hours = target?.trailHours ?? 0;
    useEffect(() => {
        if (!target) return;
        const timer = setInterval(() => {
            const t = Date.now();
            setNow(t);
            if (hours > 0) setFleet((f) => trimTrails(f, hours, t));
        }, TICK_MS);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    return { fleet, now };
};

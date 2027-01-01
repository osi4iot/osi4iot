// What an Editor changes in a FEM model, and has not saved as a version: its draft. Each change is seen at once and goes to
// admin_api a moment after the last one. Each draft has a revision: a change made on one that somebody else has changed
// meanwhile is refused, and the Editor says which one stays.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AxiosError } from "axios";
import { femJobError } from "../Workspace/femJobsApi";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import { FemModel, discardFemModelDraft, readFemModelInfo, saveFemModelDraft, saveFemModelVersion } from "./femModelsApi";
import type { Data } from "./modelEdit";
import type { Meshing } from "./modelMesh";

export const SEND_AFTER_MS = 1000;
// larger ones are checked when they are asked to: it takes a while
export const CHECKED_AT_ONCE = 50_000;
const UNDO = 50;

interface Pending {
    data: Data;
    base: number;
    // with the groups of a geometry, once they were changed here
    meshing?: Meshing;
}

export interface ModelDraft {
    // what was changed here (null: nothing, or somebody else's is shown)
    data: Data | null;
    meshing: Meshing | undefined;
    // some change has not arrived yet
    sending: boolean;
    // somebody else changed or saved it meanwhile
    conflict: boolean;
    error: string;
    canUndo: boolean;
    // changes the data `from`, those of a version (base) or of the draft of a revision, and with meshing the groups of its
    // geometry too
    change: (data: Data, from: { data: Data; base: number; revision: string; meshing?: Meshing }, meshing?: Meshing) => void;
    undo: () => void;
    check: () => void;
    retry: () => void;
    keepMine: () => void;
    loadTheirs: () => void;
    // what was changed here is in the draft that admin_api has now: that one is shown
    reset: () => void;
    discard: () => Promise<void>;
    // the number of the version it makes
    saveVersion: (note: string) => Promise<number>;
}

export const useModelDraft = (groupId: Id, model: FemModel, auth: ApiAuth, onModel: (model: FemModel) => Promise<void>): ModelDraft => {
    const [data, setData] = useState<Data | null>(null);
    const [meshing, setMeshing] = useState<Meshing | undefined>(undefined);
    const [past, setPast] = useState<{ data: Data; meshing?: Meshing }[]>([]);
    const [sending, setSending] = useState(false);
    const [conflict, setConflict] = useState(false);
    const [error, setError] = useState("");
    const latest = useRef<Pending | null>(null);
    const sent = useRef<Pending | null>(null);
    // that of the draft that the changes are made on
    const revision = useRef("");
    const busy = useRef(false);
    const stopped = useRef(false); // until the Editor says what to do
    const checkAsked = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const now = useRef({ groupId, model, auth, onModel });
    useEffect(() => {
        now.current = { groupId, model, auth, onModel };
    });

    const drop = useCallback(() => {
        clearTimeout(timer.current);
        latest.current = null;
        sent.current = null;
        stopped.current = false;
        setData(null);
        setMeshing(undefined);
        setPast([]);
        setSending(false);
        setConflict(false);
        setError("");
    }, []);

    const again = useRef(() => {});
    const send = useCallback(async () => {
        clearTimeout(timer.current);
        if (busy.current) return;
        if (stopped.current) return setSending(false);
        busy.current = true;
        setSending(true);
        try {
            while (latest.current && latest.current !== sent.current) {
                const pending: Pending = latest.current;
                const { groupId, model, auth, onModel } = now.current;
                const check = checkAsked.current || ((model.draft ?? model.version).summary.elements ?? 0) <= CHECKED_AT_ONCE;
                checkAsked.current = false;
                const saved = await saveFemModelDraft(groupId, model.id, { ...pending, revision: revision.current, check }, auth);
                sent.current = pending;
                revision.current = saved.draft?.revision ?? "";
                setError("");
                await onModel(saved);
            }
        } catch (reason) {
            stopped.current = true;
            const { groupId, model, auth, onModel } = now.current;
            const fresh = (reason as AxiosError).response?.status === 409 ? await readFemModelInfo(groupId, model.id, auth).catch(() => null) : null;
            if (fresh && !fresh.draft && revision.current !== "" && latest.current?.base === fresh.version.version) {
                // the draft had come back to its version, and it went away: this change makes another one
                stopped.current = false;
                revision.current = "";
                await onModel(fresh);
                busy.current = false;
                return again.current();
            }
            if (fresh && (fresh.draft?.revision ?? "") !== revision.current) {
                setConflict(true);
                await onModel(fresh);
            } else setError(femJobError(reason));
        }
        busy.current = false;
        setSending(false);
    }, []);

    const put = useCallback(
        (next: Data, base: number, groups: Meshing | undefined) => {
            latest.current = { data: next, base, ...(groups ? { meshing: groups } : {}) };
            setData(next);
            setMeshing(groups);
            setSending(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => void send(), SEND_AFTER_MS);
        },
        [send],
    );

    // the page is left: what was changed goes now
    useEffect(() => () => void send(), [send]);

    // somebody else changed or saved the draft, and nothing of here is waiting: theirs is shown
    const theirs = model.draft?.revision ?? "";
    useEffect(() => {
        if (sent.current && sent.current === latest.current && !busy.current && theirs !== revision.current) drop();
    }, [theirs, drop]);

    useEffect(() => {
        again.current = () => void send();
    }, [send]);

    const retry = useCallback(() => {
        stopped.current = false;
        setConflict(false);
        setError("");
        sent.current = null;
        void send();
    }, [send]);

    return {
        data,
        meshing,
        reset: drop,
        sending,
        conflict,
        error,
        canUndo: past.length > 0,
        change: (next, from, groups) => {
            if (!latest.current) revision.current = from.revision;
            setPast([...past, { data: from.data, meshing: from.meshing }].slice(-UNDO));
            put(next, from.base, groups ?? latest.current?.meshing);
        },
        undo: () => {
            if (past.length === 0) return;
            setPast(past.slice(0, -1));
            const { data: before, meshing: groups } = past[past.length - 1];
            put(before, latest.current?.base ?? model.draft?.base ?? model.version.version, latest.current?.meshing ? groups : undefined);
        },
        check: () => {
            checkAsked.current = true;
            retry();
        },
        retry,
        keepMine: () => {
            revision.current = theirs;
            retry();
        },
        loadTheirs: drop,
        discard: async () => {
            clearTimeout(timer.current);
            const left = theirs ? await discardFemModelDraft(groupId, model.id, theirs, auth) : model;
            drop();
            await onModel(left);
        },
        saveVersion: async (note) => {
            const saved = await saveFemModelVersion(groupId, model.id, theirs, note, auth);
            drop();
            await onModel(saved);
            return saved.version.version;
        },
    };
};

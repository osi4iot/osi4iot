// The versions of a FEM model, and what changed in each one.
import { FC, useMemo, useState } from "react";
import styled from "styled-components";
import { useQuery } from "@tanstack/react-query";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import { femJobError } from "../Workspace/femJobsApi";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import { FemModel, FemModelVersion, listFemModelVersions, readFemModel } from "./femModelsApi";
import { Json, inlineText, itemSummary } from "./modelData";
import { groupsAt } from "./modelGroups";
import { Data, Difference, differencesOf, unitOfDifference } from "./modelEdit";
import { Button } from "./parts";

const Card = styled.div<{ $on: boolean }>`
    margin: 8px;
    padding: 8px 10px;
    border: 1px solid ${({ $on }) => ($on ? c.accent : c.border)};
    border-radius: 8px;
    background: ${({ $on }) => ($on ? c.selected : c.raised)};
    font-size: 12px;
    color: ${c.textMuted};
    overflow-wrap: anywhere;

    p {
        margin: 3px 0 0;
    }
    strong {
        font-size: 13px;
        font-weight: 500;
        color: ${c.text};
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 7px;
    }
`;

const Changes = styled.ul`
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
    ${focusRing}

    li {
        padding: 4px 0;
        border-top: 1px solid ${c.divider};
        color: ${c.textSecondary};
    }
    code {
        display: block;
        color: ${c.text};
    }
    del {
        color: ${c.danger};
    }
    ins {
        color: ${c.okText};
        text-decoration: none;
    }
`;

const SHOWN = 200;
const said = (v: Json | undefined, unit: string): string => (v === undefined ? "" : `${inlineText(v) ?? itemSummary(v)}${unit && ` ${unit}`}`);

export const DifferenceList: FC<{ differences: Difference[]; before?: unknown; after?: unknown; mesh?: string }> = ({ differences, before, after, mesh = "" }) => {
    if (differences.length === 0) return <p>{mesh ? `The data are the same, with another mesh: ${mesh}.` : "The data are the same."}</p>;
    return (
        <Changes aria-label="Changes">
            {mesh && <li>Another mesh: {mesh}</li>}
            {differences.slice(0, SHOWN).map((d, i) => {
                const at = d.after === undefined ? before : after;
                const unit = unitOfDifference(d, at);
                const group = groupsAt(at, d.path);
                return (
                    <li key={i}>
                        <code>{d.path}</code>
                        {group && <span> of {group} </span>}
                        {d.before !== undefined && <del>{said(d.before, unit)}</del>}
                        {d.before !== undefined && d.after !== undefined && " → "}
                        {d.after !== undefined && <ins>{said(d.after, unit)}</ins>}
                    </li>
                );
            })}
            {differences.length > SHOWN && <li>and {differences.length - SHOWN} more</li>}
        </Changes>
    );
};

const DifferenceOf: FC<{ groupId: Id; modelId: string; before: number; after: number | Data; mesh: string; auth: ApiAuth }> = ({ groupId, modelId, before, after, mesh, auth }) => {
    const read = (version: number) => ({
        queryKey: ["femModelContent", modelId, version, ""],
        queryFn: () => readFemModel(groupId, modelId, version, auth),
        staleTime: Infinity,
        gcTime: 60_000,
    });
    const old = useQuery(read(before));
    const made = useQuery({ ...read(typeof after === "number" ? after : before) });
    const later = typeof after === "number" ? made.data?.data : after;
    const differences = useMemo(() => (old.data && later ? differencesOf(old.data.data, later) : null), [old.data, later]);
    const error = old.error ?? made.error;
    if (error) return <p role="alert">{femJobError(error)}</p>;
    return differences ? <DifferenceList differences={differences} before={old.data?.data} after={later} mesh={mesh} /> : <p role="status">Comparing…</p>;
};

// what is told of a mesh that is another one: how many elements and nodes it had and has
export const meshChange = (before: FemModelVersion | undefined, after: FemModelVersion | null): string => {
    if (!before || !after || !after.meshHash || before.meshHash === after.meshHash) return "";
    const of = ({ summary: s }: FemModelVersion) => (s.unmeshed ? "none" : `${(s.elements ?? 0).toLocaleString("en")} elements and ${(s.nodes ?? 0).toLocaleString("en")} nodes`);
    const [was, is] = [of(before), of(after)];
    return was === is ? `other places or groups, with ${is}` : `${was} → ${is}`;
};

interface FemModelVersionsProps {
    groupId: Id;
    model: FemModel;
    auth: ApiAuth;
    // 0: the draft
    shown: number;
    // the data of the draft, when there is one
    draftData: Data | null;
    onShow: (version: number) => void;
}

const FemModelVersions: FC<FemModelVersionsProps> = ({ groupId, model, auth, shown, draftData, onShow }) => {
    const list = useQuery({
        queryKey: ["femModelVersions", model.id, model.version.version],
        queryFn: () => listFemModelVersions(groupId, model.id, auth),
        staleTime: Infinity,
    });
    const [compared, setCompared] = useState<number | null>(null);
    const versions = list.data ?? [model.version];
    const base = model.draft?.base || model.version.version;
    const card = (key: number, title: string, v: FemModelVersion | null, before: number | undefined, after: number | Data | null) => (
        <Card key={key} $on={shown === key}>
            <strong>{title}</strong>
            {v?.note && <p>{v.note}</p>}
            {v && (
                <p>
                    {new Date(v.created).toLocaleString()}
                    {v.createdBy && ` · ${v.createdBy}`}
                    {v.state === "invalid" && " · with errors"}
                    {v.state === "geometry" && " · without a mesh"}
                </p>
            )}
            <div className="actions">
                {shown !== key && (
                    <Button type="button" aria-label={`Show ${title}`} onClick={() => onShow(key)}>
                        Show
                    </Button>
                )}
                {before !== undefined && after !== null && (
                    <Button type="button" aria-label={`Changes of ${title}`} aria-expanded={compared === key} onClick={() => setCompared(compared === key ? null : key)}>
                        Changes since version {before}
                    </Button>
                )}
            </div>
            {compared === key && before !== undefined && after !== null && (
                <DifferenceOf groupId={groupId} modelId={model.id} before={before} after={after} mesh={meshChange(versions.find((x) => x.version === before), v)} auth={auth} />
            )}
        </Card>
    );
    return (
        <>
            {(model.draft || draftData) && card(0, "Draft", model.draft, base, draftData)}
            {versions.map((v, i) => card(v.version, `Version ${v.version}`, v, versions[i + 1]?.version, v.version))}
            {list.isError && <p role="alert">{femJobError(list.error)}</p>}
        </>
    );
};

export default FemModelVersions;

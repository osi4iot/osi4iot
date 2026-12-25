// The places of a group in its form (docs/lugares_y_espacios.md §5): all those of its organization, or only some sites,
// floors and spaces, chosen in a tree and on the plan of each floor.
import { FC, useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "react-toastify";
import { useTable } from "../../../state";
import { panelColors as c, focusRing } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { floorLabel } from "../PlatformAdminOptions/sitesModel";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { ISpace } from "../TableColumns/spaces";
import FloorPlan from "../Utils/FloorPlan";
import { useAdminApi } from "../Utils/useAdminApi";
import { GroupPlace, GroupPlaces, Mark, markOfFloor, markOfSite, markOfSpace, PlaceTree, toggleFloor, toggleSite, toggleSpace } from "./groupPlacesModel";

const PLAN_HEIGHT = 440;

const Box = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    box-sizing: border-box;
    margin-bottom: 15px;
    font-size: 13px;
    color: ${c.text};
    display: flex;
    flex-direction: column;
    gap: 8px;

    label {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
    }
    p {
        margin: 0;
        color: ${c.textMuted};
    }
    .error {
        color: ${c.danger};
    }
    /* the plan, and what is chosen at its right; above it when the box is narrow */
    container-type: inline-size;
    .columns {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 280px;
        gap: 12px;
        align-items: start;
    }
    .choice,
    .plan {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
    }
    .choice {
        grid-column: 2;
        grid-row: 1;
    }
    .plan {
        grid-column: 1;
        grid-row: 1;
    }
    .columns.alone {
        grid-template-columns: minmax(0, 1fr);
        .choice {
            grid-column: 1;
        }
    }
    @container (max-width: 620px) {
        .columns {
            grid-template-columns: minmax(0, 1fr);
        }
        .choice,
        .plan {
            grid-column: 1;
            grid-row: auto;
        }
    }
    .tree {
        max-height: ${PLAN_HEIGHT - 60}px;
        overflow: auto;
        border: 1px solid ${c.border};
        border-radius: 6px;
        padding: 4px 0;
    }
`;

const Row = styled.div<{ $depth: number; $shown?: boolean }>`
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px 3px ${(p) => 6 + p.$depth * 20}px;
    background: ${(p) => (p.$shown ? c.selected : "transparent")};

    button {
        display: inline-flex;
        align-items: center;
        border: none;
        background: transparent;
        color: ${c.text};
        font-size: 13px;
        padding: 0;
        cursor: pointer;
        text-align: left;
        ${focusRing}
    }
    .fold {
        width: 16px;
        color: ${c.textMuted};
    }
`;

const Check: FC<{ mark: Mark; label: string; onToggle: () => void }> = ({ mark, label, onToggle }) => {
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (input.current) input.current.indeterminate = mark === "some";
    }, [mark]);
    return <input ref={input} type="checkbox" aria-label={label} checked={mark === "all"} onChange={onToggle} />;
};

const GroupPlacesField: FC<{
    orgId: number;
    value: GroupPlaces;
    onChange: (value: GroupPlaces) => void;
    // what is in use in the places taken away: it is confirmed
    problem?: string | null;
    confirmed?: boolean;
    onConfirm?: (confirmed: boolean) => void;
}> = ({ orgId, value, onChange, problem, confirmed, onConfirm }) => {
    const { send } = useAdminApi();
    const buildings = useTable("buildings") as IBuilding[];
    const floors = useTable("floors") as IFloor[];
    const spaces = useTable("spaces") as ISpace[];
    const [siteIds, setSiteIds] = useState<number[] | null>(null);
    useEffect(() => {
        let mounted = true;
        void send<{ buildingIds: number[] }>("get", `organization_buildings/${orgId}`).then((answer) => {
            if (!mounted) return;
            if (answer.problem) toast.error(answer.problem);
            setSiteIds(answer.data?.buildingIds ?? []);
        });
        return () => {
            mounted = false;
        };
    }, [send, orgId]);

    const tree = useMemo<PlaceTree>(() => {
        const ids = new Set(siteIds ?? []);
        return {
            sites: buildings.filter((b) => ids.has(b.id)).sort((a, b) => a.name.localeCompare(b.name)),
            floors: floors.filter((f) => ids.has(f.buildingId)).sort((a, b) => b.floorNumber - a.floorNumber),
            spaces: spaces.filter((s) => ids.has(s.buildingId)).sort((a, b) => a.featureIndex - b.featureIndex),
        };
    }, [siteIds, buildings, floors, spaces]);

    const { mode, places } = value;
    // the floor of the plan: the one chosen, or the first one with something of the group
    const [shownId, setShownId] = useState<number | null>(null);
    const shown =
        tree.floors.find((f) => f.id === shownId) ??
        tree.floors.find((f) => markOfFloor(tree, places, f) === "some") ??
        tree.floors.find((f) => markOfFloor(tree, places, f) === "all") ??
        tree.floors.find((f) => f.floorNumber === 0) ??
        tree.floors[0];
    const hasPlan = !!shown?.geoJsonData?.features?.length;
    const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set());
    const fold = (id: number) =>
        setUnfolded((old) => {
            const next = new Set(old);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    const change = (next: GroupPlace[]) => onChange({ mode: "restricted", places: next });

    const shownSpaces = useMemo(() => tree.spaces.filter((s) => s.floorId === shown?.id), [tree, shown]);
    const marked = useMemo(() => new Set(shownSpaces.filter((s) => mode === "all" || markOfSpace(places, s) === "all").map((s) => s.id)), [shownSpaces, places, mode]);
    const clickSpace = (id: number) => {
        const space = shownSpaces.find((s) => s.id === id);
        if (space) change(toggleSpace(tree, places, space));
    };

    const floorRows = (site: IBuilding) =>
        tree.floors
            .filter((f) => f.buildingId === site.id)
            .map((f) => {
                const own = tree.spaces.filter((s) => s.floorId === f.id);
                const land = site.kind === "land";
                const open = unfolded.has(f.id);
                const name = land ? site.name : floorLabel(f);
                const mark = land ? markOfSite(tree, places, site) : markOfFloor(tree, places, f);
                return (
                    <div key={f.id}>
                        <Row $depth={land ? 0 : 1} $shown={shown?.id === f.id}>
                            <button type="button" className="fold" aria-label={`${open ? "Fold" : "Unfold"} ${name}`} style={{ visibility: own.length ? "visible" : "hidden" }} onClick={() => fold(f.id)}>
                                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                            <Check mark={mark} label={land ? name : `${name}, ${site.name}`} onToggle={() => change(land ? toggleSite(tree, places, site) : toggleFloor(tree, places, f))} />
                            <button type="button" title="Show its plan" onClick={() => setShownId(f.id)}>
                                {name}
                            </button>
                        </Row>
                        {open &&
                            own.map((s) => (
                                <Row key={s.id} $depth={land ? 2 : 3}>
                                    <label>
                                        <Check mark={markOfSpace(places, s)} label={s.name} onToggle={() => change(toggleSpace(tree, places, s))} />
                                        {s.name}
                                    </label>
                                </Row>
                            ))}
                    </div>
                );
            });

    return (
        <Box role="group" aria-label="Places">
            <div className={hasPlan ? "columns" : "columns alone"}>
                <div className="choice">
                    <label>
                        <input type="radio" checked={mode === "all"} onChange={() => onChange({ mode: "all", places })} />
                        All the places of the organization
                    </label>
                    <label>
                        <input type="radio" checked={mode === "restricted"} onChange={() => onChange({ mode: "restricted", places })} />
                        Only these
                    </label>
                    {mode === "restricted" && siteIds !== null && tree.sites.length === 0 && <p>The organization has no sites yet.</p>}
                    {mode === "restricted" && tree.sites.length > 0 && (
                        <>
                            <div className="tree">
                                {tree.sites.map((site) => (
                                    <div key={site.id}>
                                        {(site.kind !== "land" || !tree.floors.some((f) => f.buildingId === site.id)) && (
                                            <Row $depth={0}>
                                                <span style={{ width: 16 }} />
                                                <label>
                                                    <Check mark={markOfSite(tree, places, site)} label={site.name} onToggle={() => change(toggleSite(tree, places, site))} />
                                                    {site.name}
                                                </label>
                                            </Row>
                                        )}
                                        {floorRows(site)}
                                    </div>
                                ))}
                            </div>
                            {places.length === 0 && <p className="error">Choose at least one site, floor or space</p>}
                        </>
                    )}
                </div>
                {shown && hasPlan ? (
                    <div className="plan">
                        <p>{mode === "all" ? "The group has all the places of the organization." : "Click a space on the plan to give it to the group or to take it away."}</p>
                        <FloorPlan plan={shown.geoJsonData} spaces={shownSpaces} selected={marked} onSelect={mode === "all" ? undefined : clickSpace} height={PLAN_HEIGHT} />
                    </div>
                ) : null}
            </div>
            {problem && (
                <>
                    <p className="error" role="alert">
                        {problem}
                    </p>
                    <label>
                        <input type="checkbox" checked={!!confirmed} onChange={(e) => onConfirm?.(e.target.checked)} />
                        Save anyway: those assets keep only their position
                    </label>
                </>
            )}
        </Box>
    );
};

export default GroupPlacesField;

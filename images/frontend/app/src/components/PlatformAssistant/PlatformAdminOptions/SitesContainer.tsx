// Platform admin → Sites (docs/lugares_y_espacios.md §5): the buildings and lands of the platform with their floors, the
// plan of each one with the names of its spaces, which are changed there, and the organizations that have each site.
import { FC, KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { Building, ChevronDown, ChevronRight, Download, Layers, Pencil, Plus, RefreshCw, Trash2, Trees, Upload } from "lucide-react";
import { toast } from "react-toastify";
import { reloadTable, useTable } from "../../../state";
import { panelColors as c, focusRing } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { ISpace } from "../TableColumns/spaces";
import FloorPlan from "../Utils/FloorPlan";
import { useAdminApi } from "../Utils/useAdminApi";
import { DeleteForm, FloorForm, SiteForm, UploadForm } from "./SitePanels";
import { floorLabel, OrgSites, plural, sitesOf } from "./sitesModel";

type Panel = "new site" | "edit" | "new floor" | "upload" | "delete" | null;

const Page = styled.div`
    width: 100%;
    box-sizing: border-box;
    padding: 12px 16px 16px;
    color: ${c.text};
    font-size: 13px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
    flex: 1;

    h1 {
        font-size: 18px;
        font-weight: 600;
        margin: 0;
        margin-right: auto;
    }
    button,
    select,
    input {
        font-size: 13px;
        color: ${c.text};
        background: ${c.field};
        border: 1px solid ${c.border};
        border-radius: 6px;
        padding: 5px 9px;
        ${focusRing}
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        background: ${c.raised};
    }
    button:hover:not(:disabled) {
        background: ${c.hover};
    }
    button:disabled {
        color: ${c.textDisabled};
        cursor: default;
    }
`;

const Bar = styled.div`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
`;

const Body = styled.div`
    display: flex;
    gap: 12px;
    flex: 1;
    min-height: 420px;

    > * {
        border: 1px solid ${c.border};
        border-radius: 8px;
        background: ${c.surfaceSolid};
    }
`;

const Tree = styled.div`
    flex: 0 0 260px;
    overflow: auto;
    padding: 4px 0;
`;

const Row = styled.div<{ $selected: boolean; $depth: number }>`
    display: flex;
    align-items: center;
    gap: 6px;
    padding-left: ${(p) => p.$depth * 20}px;
    background: ${(p) => (p.$selected ? c.selected : "transparent")};
    &:hover {
        background: ${(p) => (p.$selected ? c.selected : c.hover)};
    }

    button {
        background: transparent !important;
        border: none;
        padding: 5px 4px;
    }
    .name {
        flex: 1;
        min-width: 0;
        text-align: left;
    }
    .name span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    svg {
        flex: none;
    }
`;

const Plan = styled.div`
    flex: 1;
    min-width: 0;
    display: flex;

    > * {
        flex: 1;
    }
    p {
        margin: auto;
        padding: 24px;
        text-align: center;
        color: ${c.textMuted};
    }
`;

const Side = styled.aside`
    flex: 0 0 clamp(300px, 26%, 420px);
    box-sizing: border-box;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow: auto;

    h2 {
        font-size: 15px;
        margin: 0;
        word-break: break-word;
    }
    h3 {
        font-size: 13px;
        margin: 0;
        color: ${c.textMuted};
        font-weight: 600;
    }
    p {
        margin: 0;
        color: ${c.textMuted};
    }
    dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 4px 10px;
        margin: 0;
    }
    dt {
        color: ${c.textMuted};
    }
    dd {
        margin: 0;
        word-break: break-word;
    }
    ul {
        margin: 0;
        padding-left: 18px;
    }
`;

// The name of a space, written in its row: Enter or leaving it saves it; Escape leaves the one it had
const SpaceRow: FC<{ space: ISpace; selected: boolean; onSelect: () => void; onRename: (name: string) => Promise<boolean> }> = ({
    space,
    selected,
    onSelect,
    onRename,
}) => {
    const [name, setName] = useState(space.name);
    const input = useRef<HTMLInputElement>(null);
    const saving = useRef(false);
    useEffect(() => setName(space.name), [space.name]);
    // chosen on the plan
    useEffect(() => {
        if (selected && input.current && document.activeElement !== input.current) {
            input.current.scrollIntoView?.({ block: "nearest" });
            input.current.focus();
            input.current.select();
        }
    }, [selected]);
    const save = async () => {
        const wanted = name.trim();
        if (saving.current) return;
        if (!wanted || wanted === space.name) return setName(space.name);
        saving.current = true;
        if (!(await onRename(wanted))) setName(space.name);
        saving.current = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Enter") void save();
        if (e.key === "Escape") setName(space.name);
    };
    return (
        <input
            ref={input}
            aria-label={`Name of ${space.name}`}
            value={name}
            maxLength={80}
            style={{ borderColor: selected ? c.accent : undefined, width: "100%", boxSizing: "border-box", flex: "none" }}
            onFocus={onSelect}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void save()}
            onKeyDown={onKeyDown}
        />
    );
};

const download = (name: string, data: unknown) => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/geo+json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name.replace(/[^\p{L}\p{N}_-]+/gu, "_")}.geojson`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const reloadAll = () => {
    reloadTable("buildings");
    reloadTable("floors");
    reloadTable("spaces");
    // (the groups follow their spaces)
    reloadTable("groups");
    reloadTable("groupsManaged");
    reloadTable("assets");
};

const SitesContainer: FC = () => {
    const { send } = useAdminApi();
    const sites = useTable("buildings") as IBuilding[];
    const floors = useTable("floors") as IFloor[];
    const spaces = useTable("spaces") as ISpace[];
    const [search, setSearch] = useState("");
    const [closed, setClosed] = useState<ReadonlySet<number>>(new Set());
    const [chosen, setChosen] = useState<{ siteId: number; floorId: number | null } | null>(null);
    const [spaceId, setSpaceId] = useState<number | null>(null);
    const [panel, setPanel] = useState<Panel>(null);
    const [orgs, setOrgs] = useState<OrgSites[]>([]);
    // the site just made, chosen when the list has it
    const [made, setMade] = useState<string | null>(null);

    const loadOrgs = useCallback(async () => {
        const answer = await send<OrgSites[]>("get", "organization_buildings");
        if (answer.problem) toast.error(answer.problem);
        else setOrgs(answer.data ?? []);
    }, [send]);
    useEffect(() => void loadOrgs(), [loadOrgs]);

    const tree = useMemo(() => sitesOf(sites, floors, spaces, search), [sites, floors, spaces, search]);
    useEffect(() => {
        const site = made === null ? undefined : sites.find((s) => s.name === made);
        if (!site) return;
        setChosen({ siteId: site.id, floorId: null });
        setMade(null);
    }, [made, sites]);

    const site = sites.find((s) => s.id === chosen?.siteId) ?? (chosen ? undefined : tree[0]?.site);
    const ownFloors = useMemo(() => floors.filter((f) => f.buildingId === site?.id), [floors, site]);
    // a land is its ground
    const floor = site?.kind === "land" ? ownFloors[0] : ownFloors.find((f) => f.id === chosen?.floorId);
    const floorSpaces = useMemo(() => spaces.filter((s) => s.floorId === floor?.id).sort((a, b) => a.featureIndex - b.featureIndex), [spaces, floor]);
    const plan = floor?.geoJsonData?.features?.length ? floor.geoJsonData : site?.geoJsonData;
    const selected = useMemo(() => new Set(spaceId === null ? [] : [spaceId]), [spaceId]);
    const siteOrgs = orgs.filter((o) => site && o.buildingIds.includes(site.id));

    const choose = (siteId: number, floorId: number | null) => {
        setChosen({ siteId, floorId });
        setSpaceId(null);
        setPanel(null);
    };
    const done = (message: string) => {
        toast.success(message);
        setPanel(null);
        reloadAll();
    };
    const rename = async (id: number, name: string): Promise<boolean> => {
        const answer = await send("patch", `building_space/${id}`, { name });
        if (answer.problem) toast.error(answer.problem);
        else reloadTable("spaces");
        return !answer.problem;
    };
    const downloadSite = async (s: IBuilding) => {
        const answer = await send<unknown>("get", `building_geojson/${s.id}`);
        if (answer.problem) toast.error(answer.problem);
        else download(s.name, answer.data);
    };
    const toggle = (id: number) =>
        setClosed((old) => {
            const next = new Set(old);
            if (!next.delete(id)) next.add(id);
            return next;
        });

    // what the buttons act on: the floor chosen, or the site (a land is always the site)
    const target = site?.kind === "land" ? undefined : floor;
    const cancel = () => setPanel(null);

    return (
        <Page>
            <Bar>
                <h1>Sites</h1>
                <input type="search" aria-label="Search" placeholder="Search sites, floors and spaces" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 240 }} />
                <button type="button" onClick={() => setPanel("new site")}>
                    <Plus size={14} /> New site
                </button>
                <button
                    type="button"
                    aria-label="Refresh"
                    title="Refresh"
                    onClick={() => {
                        reloadAll();
                        void loadOrgs();
                    }}
                >
                    <RefreshCw size={14} />
                </button>
            </Bar>
            <Body>
                <Tree>
                    {tree.length === 0 && <p style={{ padding: "0 12px", color: c.textMuted }}>{search ? "Nothing has that name." : "There are no sites yet."}</p>}
                    {tree.map(({ site: s, floors: own }) => {
                        const open = search.trim() !== "" || !closed.has(s.id);
                        const foldable = s.kind !== "land" && own.length > 0;
                        const Icon = s.kind === "land" ? Trees : Building;
                        return (
                            <div key={s.id}>
                                <Row $depth={0} $selected={site?.id === s.id && !target}>
                                    <button
                                        type="button"
                                        aria-label={`${open ? "Fold" : "Unfold"} ${s.name}`}
                                        style={{ visibility: foldable ? "visible" : "hidden" }}
                                        onClick={() => toggle(s.id)}
                                    >
                                        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                    </button>
                                    <button type="button" className="name" title={s.name} onClick={() => choose(s.id, null)}>
                                        <Icon size={14} color={s.kind === "land" ? "#7bc47f" : c.accentText} />
                                        <span>{s.name}</span>
                                    </button>
                                </Row>
                                {foldable &&
                                    open &&
                                    own.map((f) => (
                                        <Row key={f.id} $depth={2} $selected={target?.id === f.id}>
                                            <button type="button" className="name" title={floorLabel(f)} onClick={() => choose(s.id, f.id)}>
                                                <Layers size={14} color={c.textMuted} />
                                                <span>{floorLabel(f)}</span>
                                            </button>
                                        </Row>
                                    ))}
                            </div>
                        );
                    })}
                </Tree>
                <Plan>
                    {plan?.features?.length ? (
                        <FloorPlan key={`${site!.id} ${floor?.id}`} plan={plan} spaces={floorSpaces} selected={selected} onSelect={setSpaceId} />
                    ) : (
                        <p>{site ? "It has no plan yet: upload its GeoJSON file." : "Choose a site to see its plan."}</p>
                    )}
                </Plan>
                <Side>
                    {panel === "new site" && (
                        <SiteForm
                            site={null}
                            onCancel={cancel}
                            onDone={(name) => {
                                setMade(name);
                                done(`${name} has been created`);
                            }}
                        />
                    )}
                    {site && panel === "edit" && !target && <SiteForm key={site.id} site={site} onCancel={cancel} onDone={(name) => done(`${name} has been saved`)} />}
                    {site && ((panel === "edit" && target) || panel === "new floor") && (
                        <FloorForm
                            site={site}
                            floor={panel === "edit" ? target! : null}
                            taken={ownFloors.map((f) => f.floorNumber)}
                            onCancel={cancel}
                            onDone={(n) => done(`The floor ${n} has been saved`)}
                        />
                    )}
                    {site && panel === "upload" && <UploadForm site={site} floor={target ?? null} onCancel={cancel} onDone={() => done("The file has been uploaded")} />}
                    {site && panel === "delete" && (
                        <DeleteForm
                            title={target ? `Delete ${floorLabel(target)}` : `Delete ${site.name}`}
                            text={target ? "Its plan and its spaces are deleted." : "The site is deleted with its floors and its spaces."}
                            path={target ? `building_floor/${target.id}` : `building/${site.id}`}
                            onCancel={cancel}
                            onDone={() => {
                                setChosen(target ? { siteId: site.id, floorId: null } : null);
                                done(target ? "The floor has been deleted" : "The site has been deleted");
                                void loadOrgs();
                            }}
                        />
                    )}
                    {panel === null && !site && <p>A site is a building with floors or a land. Create the first one with “New site”.</p>}
                    {panel === null && site && (
                        <>
                            <h2>{target ? `${floorLabel(target)} · ${site.name}` : site.name}</h2>
                            <Bar>
                                {site.kind !== "land" && !target && (
                                    <button type="button" onClick={() => setPanel("new floor")}>
                                        <Plus size={14} /> New floor
                                    </button>
                                )}
                                <button type="button" onClick={() => setPanel("edit")}>
                                    <Pencil size={14} /> Edit
                                </button>
                                <button type="button" onClick={() => setPanel("upload")}>
                                    <Upload size={14} /> New file
                                </button>
                                {!target && (
                                    <button type="button" title="The whole site in a GeoJSON file, with its floors and the names of its spaces" onClick={() => void downloadSite(site)}>
                                        <Download size={14} /> Download
                                    </button>
                                )}
                                <button type="button" onClick={() => setPanel("delete")}>
                                    <Trash2 size={14} /> Delete
                                </button>
                            </Bar>
                            {!target && (
                                <>
                                    <dl>
                                        <dt>Kind</dt>
                                        <dd>{site.kind === "land" ? "Land" : `Building, ${plural(ownFloors.length, "floor")}`}</dd>
                                        <dt>Address</dt>
                                        <dd>{[site.address, site.zipCode, site.city, site.state, site.country].filter(Boolean).join(", ") || "–"}</dd>
                                    </dl>
                                    <h3>Organizations that have it</h3>
                                    {siteOrgs.length ? (
                                        <ul>
                                            {siteOrgs.map((o) => (
                                                <li key={o.orgId}>
                                                    {o.orgName}
                                                    {o.mainBuildingId === site.id && o.buildingIds.length > 1 ? " (main site)" : ""}
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p>None. It is given to them in Organizations, in the form of each one.</p>
                                    )}
                                </>
                            )}
                            {floor && (
                                <>
                                    <h3>{plural(floorSpaces.length, "space")}</h3>
                                    {floorSpaces.length > 0 && <p>Choose one here or on the plan to change its name.</p>}
                                    {floorSpaces.map((s) => (
                                        <SpaceRow key={s.id} space={s} selected={s.id === spaceId} onSelect={() => setSpaceId(s.id)} onRename={(name) => rename(s.id, name)} />
                                    ))}
                                </>
                            )}
                        </>
                    )}
                </Side>
            </Body>
        </Page>
    );
};

export default SitesContainer;

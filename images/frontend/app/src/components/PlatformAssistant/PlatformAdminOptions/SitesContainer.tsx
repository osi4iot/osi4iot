// Account admin → Sites (docs/lugares_y_espacios.md §5): the buildings and lands of the platform with their floors, the
// plan of each one with the names of its spaces, which are changed there, and the organizations that have each site.
import { FC, KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { Building, Building2, ChevronDown, ChevronRight, Download, Layers, MapPin, Pencil, Plus, RefreshCw, Shapes, Trash2, Trees, Upload } from "lucide-react";
import { toast } from "react-toastify";
import { reloadTable, usePersistentState, useTable } from "../../../state";
import { panelColors as c, focusRing } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { ISpace } from "../TableColumns/spaces";
import { ACCOUNT_CHOSEN, accountNames, customerAccounts } from "../AccountAdminOptions/accountModel";
import FloorPlan from "../Utils/FloorPlan";
import { useAdminApi } from "../Utils/useAdminApi";
import { DeleteForm, FloorForm, SiteForm, UploadForm } from "./SitePanels";
import { floorLabel, OrgSites, plural, sitesOf, spaceColor } from "./sitesModel";

type Panel = "new site" | "edit" | "new floor" | "upload" | "delete" | null;

const DANGER = "#c9303f";
const DANGER_HOVER = "#a92533";
const LAND = "#7bc47f";
const FLOOR = "#f0b35a";
const SPACES = "#c792ea";
const ORGS = "#4fc3c7";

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
    /* what makes something, in blue; what deletes, in red */
    button.primary,
    button[type="submit"] {
        color: white;
        background: ${c.accentStrong};
        border-color: ${c.accentStrong};
    }
    button.primary:hover:not(:disabled),
    button[type="submit"]:hover:not(:disabled) {
        background: ${c.accentHover};
    }
    button.danger,
    button[type="submit"].error {
        color: white;
        background: ${DANGER};
        border-color: ${DANGER};
    }
    button.danger:hover:not(:disabled),
    button[type="submit"].error:hover:not(:disabled) {
        background: ${DANGER_HOVER};
    }
    button:disabled,
    button[type="submit"]:disabled {
        color: ${c.textDisabled};
        background: ${c.raised};
        border-color: ${c.border};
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
    background: ${(p) => (p.$selected ? c.accentSoft : "transparent")};
    box-shadow: ${(p) => (p.$selected ? `inset 3px 0 0 ${c.accent}` : "none")};
    &:hover {
        background: ${(p) => (p.$selected ? c.accentSoft : c.hover)};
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
    /* how many floors or spaces it has */
    .count {
        margin-right: 10px;
        padding: 0 7px;
        border-radius: 9px;
        font-size: 11px;
        line-height: 18px;
        color: ${c.textMuted};
        background: ${c.track};
    }
`;

const Plan = styled.div`
    overflow: hidden;

    .leaflet-bar {
        border: 1px solid ${c.border};
    }
    .leaflet-bar a {
        color: ${c.text};
        background: ${c.raised};
        border-color: ${c.border};
    }
    .leaflet-bar a:hover {
        background: ${c.accentStrong};
    }
    .leaflet-bar a.leaflet-disabled {
        color: ${c.textDisabled};
        background: ${c.raised};
    }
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
`;

// What the side panel says first: its kind with its icon, and its numbers
const Heading = styled.div<{ $color: string }>`
    display: flex;
    align-items: center;
    gap: 10px;

    > i {
        flex: none;
        display: grid;
        place-items: center;
        width: 38px;
        height: 38px;
        border-radius: 9px;
        color: ${(p) => p.$color};
        background: ${(p) => p.$color}26;
    }
    span {
        color: ${(p) => p.$color};
        font-size: 12px;
    }
`;

const Tiles = styled.div`
    display: flex;
    gap: 8px;

    > div {
        flex: 1;
        padding: 8px 10px;
        border-radius: 8px;
        background: ${c.raised};
        color: ${c.textMuted};
        font-size: 12px;
    }
    strong {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 18px;
        color: ${c.text};
    }
`;

const Chips = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 6px;

    span {
        padding: 3px 10px;
        border-radius: 12px;
        color: ${ORGS};
        background: ${ORGS}22;
    }
`;

// The name of a space, written in its row: Enter or leaving it saves it; Escape leaves the one it had
const SpaceRow: FC<{ space: ISpace; color: string; selected: boolean; onSelect: () => void; onRename: (name: string) => Promise<boolean> }> = ({
    space,
    color,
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
            // (the colour it has on the plan)
            style={{ borderColor: selected ? c.accent : undefined, borderLeft: `6px solid ${color}`, width: "100%", boxSizing: "border-box", flex: "none" }}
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
    reloadTable("accounts");
    // (the groups follow their spaces)
    reloadTable("groups");
    reloadTable("groupsManaged");
    reloadTable("assets");
};

const NO_ACCOUNTS = "The sites are of the accounts of the customers: the administrator of the platform makes them in Platform admin → Accounts.";

const SitesContainer: FC = () => {
    const { send } = useAdminApi();
    const allAccounts = useTable("accounts");
    const accounts = useMemo(() => customerAccounts(allAccounts), [allAccounts]);
    const names = useMemo(() => accountNames(accounts), [accounts]);
    // the sites are always those of one account
    const [accountChosen, setAccountId] = usePersistentState<number | null>(ACCOUNT_CHOSEN, null);
    const allSites = useTable("buildings") as IBuilding[];
    const accountId = (accounts.find((a) => a.id === accountChosen) ?? accounts[0])?.id;
    const sites = useMemo(() => allSites.filter((s) => s.accountId === accountId), [allSites, accountId]);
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
    const siteSpaces = useMemo(() => spaces.filter((s) => s.buildingId === site?.id).length, [spaces, site]);
    const spacesOfFloor = useMemo(() => {
        const n = new Map<number, number>();
        for (const s of spaces) n.set(s.floorId, (n.get(s.floorId) ?? 0) + 1);
        return n;
    }, [spaces]);
    const colors = useMemo(() => new Map(floorSpaces.map((s, i) => [s.id, spaceColor(i)])), [floorSpaces]);
    const colorOfSpace = useCallback((id: number) => colors.get(id) ?? spaceColor(0), [colors]);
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
                {names.size > 0 && (
                    <select
                        aria-label="Account"
                        value={accountId}
                        onChange={(e) => {
                            setAccountId(Number(e.target.value));
                            setChosen(null);
                            setPanel(null);
                        }}
                    >
                        {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                                {a.name}
                            </option>
                        ))}
                    </select>
                )}
                <input type="search" aria-label="Search" placeholder="Search sites, floors and spaces" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 240 }} />
                <button type="button" className="primary" disabled={accounts.length === 0} onClick={() => setPanel("new site")}>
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
                    {tree.length === 0 && <p style={{ padding: "0 12px", color: c.textMuted }}>{search ? "Nothing has that name." : accounts.length ? "There are no sites yet." : NO_ACCOUNTS}</p>}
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
                                        <Icon size={14} color={s.kind === "land" ? LAND : c.accentText} />
                                        <span>{s.name}</span>
                                    </button>
                                    {foldable && (
                                        <span className="count" title={plural(own.length, "floor")}>
                                            {own.length}
                                        </span>
                                    )}
                                </Row>
                                {foldable &&
                                    open &&
                                    own.map((f) => (
                                        <Row key={f.id} $depth={2} $selected={target?.id === f.id}>
                                            <button type="button" className="name" title={floorLabel(f)} onClick={() => choose(s.id, f.id)}>
                                                <Layers size={14} color={FLOOR} />
                                                <span>{floorLabel(f)}</span>
                                            </button>
                                            <span className="count" title={plural(spacesOfFloor.get(f.id) ?? 0, "space")}>
                                                {spacesOfFloor.get(f.id) ?? 0}
                                            </span>
                                        </Row>
                                    ))}
                            </div>
                        );
                    })}
                </Tree>
                <Plan>
                    {plan?.features?.length ? (
                        <FloorPlan key={`${site!.id} ${floor?.id}`} plan={plan} spaces={floorSpaces} selected={selected} onSelect={setSpaceId} colorOfSpace={colorOfSpace} />
                    ) : (
                        <p>{site ? "It has no plan yet: upload its GeoJSON file." : "Choose a site to see its plan."}</p>
                    )}
                </Plan>
                <Side>
                    {panel === "new site" && (
                        <SiteForm
                            site={null}
                            accounts={accounts}
                            accountId={accountId}
                            onCancel={cancel}
                            onDone={(name, ofAccount) => {
                                if (ofAccount !== undefined) setAccountId(ofAccount);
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
                    {panel === null && !site && accounts.length > 0 && <p>A site is a building with floors or a land. Create the first one with “New site”.</p>}
                    {panel === null && site && (
                        <>
                            <Heading $color={target ? FLOOR : site.kind === "land" ? LAND : c.accentText}>
                                <i>{target ? <Layers size={20} /> : site.kind === "land" ? <Trees size={20} /> : <Building size={20} />}</i>
                                <div>
                                    <h2>{target ? floorLabel(target) : site.name}</h2>
                                    <span>{[target ? site.name : site.kind === "land" ? "Land" : "Building", names.get(site.accountId)].filter(Boolean).join(" · ")}</span>
                                </div>
                            </Heading>
                            <Bar>
                                {site.kind !== "land" && !target && (
                                    <button type="button" className="primary" onClick={() => setPanel("new floor")}>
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
                                <button type="button" className="danger" onClick={() => setPanel("delete")}>
                                    <Trash2 size={14} /> Delete
                                </button>
                            </Bar>
                            {!target && (
                                <>
                                    <Tiles>
                                        {site.kind !== "land" && (
                                            <div>
                                                <strong>
                                                    <Layers size={16} color={FLOOR} /> {ownFloors.length}
                                                </strong>
                                                {ownFloors.length === 1 ? "floor" : "floors"}
                                            </div>
                                        )}
                                        <div>
                                            <strong>
                                                <Shapes size={16} color={SPACES} /> {siteSpaces}
                                            </strong>
                                            {siteSpaces === 1 ? "space" : "spaces"}
                                        </div>
                                        <div>
                                            <strong>
                                                <Building2 size={16} color={ORGS} /> {siteOrgs.length}
                                            </strong>
                                            {siteOrgs.length === 1 ? "organization" : "organizations"}
                                        </div>
                                    </Tiles>
                                    <div style={{ display: "flex", gap: 8 }}>
                                        <MapPin size={16} color={c.danger} style={{ flex: "none" }} aria-label="Address" />
                                        <span>{[site.address, site.zipCode, site.city, site.state, site.country].filter(Boolean).join(", ") || "Without address"}</span>
                                    </div>
                                    <h3>Organizations that have it</h3>
                                    {siteOrgs.length ? (
                                        <Chips>
                                            {siteOrgs.map((o) => (
                                                <span key={o.orgId}>
                                                    {o.orgName}
                                                    {o.mainBuildingId === site.id && o.buildingIds.length > 1 ? " (main site)" : ""}
                                                </span>
                                            ))}
                                        </Chips>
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
                                        <SpaceRow key={s.id} space={s} color={colorOfSpace(s.id)} selected={s.id === spaceId} onSelect={() => setSpaceId(s.id)} onRename={(name) => rename(s.id, name)} />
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

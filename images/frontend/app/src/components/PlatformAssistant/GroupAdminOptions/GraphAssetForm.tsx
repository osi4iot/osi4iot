// The asset forms of the side panel of the asset graph (stage G4b, docs/grafo_assets.md §22.2): a new asset where it
// was asked (at the top, in a folder, or a subasset of an asset) and the changes of an asset. A custom asset has its own
// icon and says whether it moves (§23); one from a template is a copy of it. No topic or sensor files:
// a new asset gets those of its template (the server applies them) and the others are added in the graph. A new
// root asset gets its digital twin (its template's, or the default one); a subasset has none and takes the nature
// and, without a position of its own, the place of its root asset.
import { FC, FormEvent, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import styled from "styled-components";
import { MapPin } from "lucide-react";
import { AxiosError } from "axios";
import { toast } from "react-toastify";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { reloadTable, useTable } from "../../../state";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { IAssetType, isTemplateOfOrg } from "../TableColumns/assetTypesColumns";
import { isControlRoomAssetType } from "./ControlRoomButton";
import { structureSummary, subtreeSummaryText, twinSummaryText } from "./assetTemplateStructure";
import { followTwinCopy } from "./twinCopyProgress";
import { GraphNode } from "./assetGraphModel";
import ComputedTopics from "./ComputedTopics";
import SvgComponent from "../../Tools/SvgComponent";
import AssetStateHistory from "./AssetStateHistory";
import IconField from "./IconField";
import AssetLocator, { useGroupFloors } from "./AssetLocator";
import { AssetPlace, placeIn } from "./assetPlace";
import { floorLabel } from "../PlatformAdminOptions/sitesModel";
import { DEFAULT_ICON, LibraryIcon, ownIcons } from "./iconLibrary";

const domainName = getDomainName();
const protocol = getProtocol();

export type AssetFormMode =
    | { type: "create"; groupId: number; parent: GraphNode | null; rootAsset: GraphNode | null }
    | { type: "edit"; groupId: number; node: GraphNode };

const Form = styled.form`
    display: flex;
    flex-direction: column;
    gap: 10px;

    h2 {
        font-size: 15px;
        margin: 0;
    }
    p,
    .hint {
        margin: 0;
        color: ${c.textMuted};
        font-size: 12px;
    }
    label {
        display: flex;
        flex-direction: column;
        gap: 4px;
        color: ${c.textMuted};
    }
    .row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
    }
    .icon svg {
        width: 48px;
        height: 48px;
    }
    .buttons {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
    }
    .error {
        color: ${c.danger};
    }
    details summary {
        cursor: pointer;
        color: ${c.text};
    }
`;

// the look of the forms of the graph's panel (also those of topics and sensors)
export { Form as GraphForm };

const num = (v: string): number => (v.trim() === "" ? NaN : Number(v));

const GraphAssetForm: FC<{
    mode: AssetFormMode;
    // where the map to place the asset is opened: over the tree or the graph of the page
    mapArea?: HTMLElement | null;
    onDone: (nodeUid?: string | null) => void;
    onCancel: () => void;
}> = ({
    mode,
    mapArea,
    onDone,
    onCancel,
}) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const groupsManaged = useTable("groupsManaged");
    const assetTypes = useTable("assetTypes") as IAssetType[];
    const assets = useTable("assets");
    const group = groupsManaged.find((g) => g.id === mode.groupId);
    const orgId = group?.orgId;
    const orgSiteId = useTable("orgsOfGroupsManaged").find((o) => o.id === orgId)?.buildingId;
    const editing = mode.type === "edit" ? assets.find((a) => a.id === Number(mode.node.assetId)) : undefined;
    const isSubasset = mode.type === "create" ? mode.rootAsset !== null : !!mode.node.isSubasset;
    const isVirtual = mode.type === "edit" && !!editing?.context && editing.context !== "asset";
    // the templates of the organization and of the platform (not those of the control rooms)
    const templates = useMemo(
        () => assetTypes.filter((t) => isTemplateOfOrg(t, orgId) && !isControlRoomAssetType(t.type)).sort((a, b) => a.type.localeCompare(b.type)),
        [assetTypes, orgId],
    );
    const firstTemplate = mode.type === "edit" ? templates.find((t) => t.id === editing?.assetTypeId) : templates[0];
    const [templateId, setTemplateId] = useState<number | null>(firstTemplate?.id ?? null);
    // a custom asset (its own icon, static or dynamic) or a copy of a template (§23)
    const [settings, setSettings] = useState<"custom" | "template">(mode.type === "edit" && editing?.assetTypeId ? "template" : "custom");
    const custom = settings === "custom" && !isVirtual;
    const template = custom ? null : (templates.find((t) => t.id === templateId) ?? null);
    const [icon, setIcon] = useState<LibraryIcon>(
        editing?.iconSvgString ? { name: "Its icon", svg: editing.iconSvgString } : DEFAULT_ICON.asset,
    );
    const [iconChanged, setIconChanged] = useState(mode.type === "create");
    const [mobility, setMobility] = useState<"static" | "dynamic">(editing?.geolocationMode === "dynamic" ? "dynamic" : "static");
    const orgIcons = useMemo(
        () => ownIcons([...templates.map((t) => ({ name: t.type, svg: t.iconSvgString })), ...assets.filter((a) => a.orgId === orgId).map((a) => ({ name: a.description, svg: a.iconSvgString }))]),
        [templates, assets, orgId],
    );
    const rootAsset = mode.type === "create" ? mode.rootAsset : null;
    const rootNature = mode.type === "create" ? mode.rootAsset?.nature : undefined;
    const [description, setDescription] = useState(editing?.description ?? "");
    const [nature, setNature] = useState<"physical" | "conceptual">(
        (editing?.nature ?? rootNature ?? "physical") === "conceptual" ? "conceptual" : "physical",
    );
    const [longitude, setLongitude] = useState(editing && editing.longitude !== 0 ? String(editing.longitude) : "");
    const [latitude, setLatitude] = useState(editing && editing.latitude !== 0 ? String(editing.latitude) : "");
    // the floor and the space it is in, of those of its group (docs/lugares_y_espacios.md): undefined, those it has (or
    // those of its root asset, or the first ones of the group); null, none
    const { floors, first } = useGroupFloors(mode.groupId);
    const [chosenPlace, setChosenPlace] = useState<AssetPlace | null | undefined>(undefined);
    const [iconRadio, setIconRadio] = useState(String(editing?.iconRadio ?? 1));
    const [iconSizeFactor, setIconSizeFactor] = useState(String(editing?.iconSizeFactor ?? 1));
    const [withTwin, setWithTwin] = useState(true);
    const [withSubtree, setWithSubtree] = useState(true);
    const [mapOpen, setMapOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const conceptual = nature === "conceptual";
    // the position written or put on the map
    const given = Math.abs(num(latitude)) < 90 && Math.abs(num(longitude)) < 180 ? { latitude: num(latitude), longitude: num(longitude) } : null;
    const rootOf = assets.find((a) => a.id === Number(rootAsset?.assetId));
    const placeOfAsset = (a: { floorId?: number | null; spaceId?: number | null } | undefined): AssetPlace | null =>
        a?.floorId ? { floorId: a.floorId, spaceId: a.spaceId ?? null } : null;
    const usualPlace = mode.type === "edit" ? placeOfAsset(editing) : isSubasset ? placeOfAsset(rootOf) : first;
    const place = chosenPlace === undefined ? usualPlace : chosenPlace;
    const building = useTable("buildings").find((b) => b.id === orgSiteId);
    const locating = mapOpen && !conceptual;
    const canLocate = floors.length > 0 || !!building?.geoJsonData?.features?.length;
    const placeText = (): string => {
        const f = floors.find((x) => x.floor.id === place?.floorId);
        const space = f?.spaces.find((s) => s.id === place?.spaceId);
        if (!f || !place || (place.spaceId === null ? !f.whole : !space)) return "Out of the places of the group";
        return [f.site.name, floorLabel(f.floor), space?.name].filter(Boolean).join(" · ");
    };
    // a position written: the place it is in, in its floor or else in the only other one that has it
    const write = (lat: string, lon: string) => {
        setLatitude(lat);
        setLongitude(lon);
        if (floors.length === 0) return;
        if (lat.trim() === "" && lon.trim() === "") return setChosenPlace(undefined);
        const p = { latitude: num(lat), longitude: num(lon) };
        if (!Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)) return;
        const current = floors.find((f) => f.floor.id === place?.floorId);
        const others = floors.map((f) => placeIn(f, p)).filter((x) => x !== null);
        setChosenPlace((current && placeIn(current, p)) ?? (others.length === 1 ? others[0] : null));
    };
    const twinText = !isSubasset && mode.type === "create" ? twinSummaryText(template) : "";
    const subtreeText = !isSubasset && mode.type === "create" ? subtreeSummaryText(template) : "";
    const gives = template ? structureSummary(template) : "";

    const problem = (): string | null => {
        if (!description.trim()) return "Write its name";
        if (description.trim().length > 190) return "At most 190 characters in its name";
        if (mode.type === "create" && !custom && !template) return "Choose its template";
        if (!conceptual && (longitude.trim() !== "" || latitude.trim() !== "")) {
            const lon = num(longitude);
            const lat = num(latitude);
            if (!(lon > -180 && lon < 180) || !(lat > -90 && lat < 90)) return "The longitude goes from -180 to 180 and the latitude from -90 to 90";
        }
        const r = num(iconRadio);
        const f = num(iconSizeFactor);
        if (!(r >= 0.2 && r <= 2)) return "The icon ratio goes from 0.2 to 2";
        if (!(f >= 0.1 && f <= 2)) return "The icon size factor goes from 0.1 to 2";
        return null;
    };

    const send = async (e: FormEvent) => {
        e.preventDefault();
        const wrong = problem();
        if (wrong) return setError(wrong);
        setError(null);
        setBusy(true);
        const position = conceptual || (longitude.trim() === "" && latitude.trim() === "") ? { longitude: 0, latitude: 0 } : { longitude: num(longitude), latitude: num(latitude) };
        // (a new root asset without a position goes to the middle of its place)
        const sitePlace = mode.type === "create" && !isSubasset ? place : chosenPlace;
        const where = conceptual || floors.length === 0 || sitePlace === undefined ? {} : { floorId: sitePlace?.floorId ?? null, spaceId: sitePlace?.spaceId ?? null };
        // what a custom asset is drawn with; admin_api makes its marker on the map from the icon
        const look = custom
            ? {
                  assetTypeId: null,
                  geolocationMode: conceptual ? "static" : mobility,
                  ...(iconChanged ? { iconSvgString: icon.svg, iconSvgFileName: icon.name.slice(0, 100) } : {}),
              }
            : null;
        const http = getAxiosInstance(refreshToken, authDispatch);
        const config = axiosAuth(accessToken) as any;
        try {
            if (mode.type === "create") {
                const body = {
                    ...(look ?? { assetTypeId: template?.id }),
                    description: description.trim(),
                    iconRadio: num(iconRadio),
                    iconSizeFactor: num(iconSizeFactor),
                    ...position,
                    ...where,
                    nature,
                    parentNodeUid: mode.parent?.nodeUid ?? null,
                    ...(twinText ? { withTwin } : {}),
                    ...(subtreeText ? { withSubtree } : {}),
                };
                const { data } = await http.post(`${protocol}://${domainName}/admin_api/asset/${mode.groupId}`, body, config);
                toast.success(data.message);
                if (data.digitalTwinId && data.twinFiles > 0) {
                    followTwinCopy(async () =>
                        (await http.get(`${protocol}://${domainName}/admin_api/asset_twin_copy/${mode.groupId}/${data.assetId}`, config)).data,
                    );
                }
                ["assets", "digitalTwins", "assetTopics", "sensors", "topics"].forEach((t) => reloadTable(t as never));
                onDone(data.nodeUid ?? null);
            } else {
                const body = {
                    description: description.trim(),
                    ...(look ?? { assetTypeId: template?.id ?? editing?.assetTypeId ?? null }),
                    iconRadio: num(iconRadio),
                    iconSizeFactor: num(iconSizeFactor),
                    ...position,
                    ...where,
                    ...(isVirtual || isSubasset ? {} : { nature }),
                };
                const { data } = await http.patch(`${protocol}://${domainName}/admin_api/asset/${mode.groupId}/id/${mode.node.assetId}`, body, config);
                toast.success(data.message);
                reloadTable("assets");
                onDone(mode.node.nodeUid);
            }
        } catch (err) {
            const data = (err as AxiosError<{ message?: string }>)?.response?.data;
            setError(data?.message || (err as Error)?.message || "The asset could not be saved");
        } finally {
            setBusy(false);
        }
    };

    const basePosition = rootAsset && rootAsset.latitude && rootAsset.longitude ? { latitude: rootAsset.latitude, longitude: rootAsset.longitude } : null;
    const mapIcon = custom ? icon.svg : (template?.iconSvgString ?? editing?.iconSvgString ?? DEFAULT_ICON.asset.svg);
    const title =
        mode.type === "edit"
            ? `Edit ${mode.node.name}`
            : isSubasset
              ? `New subasset of ${mode.rootAsset?.name}`
              : mode.parent
                ? `New asset in ${mode.parent.name}`
                : "New asset of the group";

    return (
        <Form onSubmit={(e) => void send(e)} aria-label={title} onKeyDown={(e) => e.key === "Escape" && (locating ? setMapOpen(false) : onCancel())}>
            <h2>{title}</h2>
            {mode.type === "create" && isSubasset && (
                <p>
                    A subasset of {mode.rootAsset?.name}: {rootNature === "conceptual" ? "conceptual" : "physical"} as it, without a digital twin of its
                    own (that of {mode.rootAsset?.name} speaks for it).
                </p>
            )}
            {!isVirtual && (
                <label>
                    Asset settings
                    <select
                        value={settings}
                        onChange={(e) => {
                            const next = e.target.value === "template" ? "template" : "custom";
                            setSettings(next);
                            const t = templates.find((x) => x.id === templateId);
                            if (next === "template" && t && mode.type === "create" && !isSubasset) setNature(t.nature === "conceptual" ? "conceptual" : "physical");
                        }}
                    >
                        <option value="custom">Custom asset</option>
                        <option value="template" disabled={templates.length === 0}>
                            From template
                        </option>
                    </select>
                </label>
            )}
            {custom ? (
                <IconField
                    use="asset"
                    value={icon}
                    own={orgIcons}
                    onChange={(i) => {
                        setIcon(i);
                        setIconChanged(true);
                        setError(null);
                    }}
                    onProblem={setError}
                />
            ) : (
                <label>
                    Template
                    <select value={templateId ?? ""} onChange={(e) => {
                        const t = templates.find((x) => x.id === Number(e.target.value));
                        setTemplateId(t?.id ?? null);
                        if (t && mode.type === "create" && !isSubasset) setNature(t.nature === "conceptual" ? "conceptual" : "physical");
                    }} disabled={isVirtual}>
                        {mode.type === "edit" && !firstTemplate && <option value="">{editing?.assetType ?? "—"} (its own copy)</option>}
                        {templates.map((t) => (
                            <option key={t.id} value={t.id}>
                                {t.type}
                                {t.orgId === null || t.orgId === undefined ? " (platform)" : ""}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {template?.iconSvgString && (
                <div className="icon" aria-hidden="true">
                    <SvgComponent svgString={template.iconSvgString} imgWidth="48" imgHeight="48" backgroundColor="transparent" />
                </div>
            )}
            {mode.type === "create" && !custom && <span className="hint">{gives ? `It gives the asset: ${gives}` : "It gives no topics nor sensors: add them in the graph"}</span>}
            <label>
                Name
                <input value={description} maxLength={190} onChange={(e) => setDescription(e.target.value)} autoFocus />
            </label>
            {!isSubasset && !isVirtual && (
                <label>
                    Nature
                    <select value={nature} onChange={(e) => setNature(e.target.value === "conceptual" ? "conceptual" : "physical")}>
                        <option value="physical">Physical (a thing in a place)</option>
                        <option value="conceptual">Conceptual (the frame of a content, without position)</option>
                    </select>
                </label>
            )}
            {twinText && (
                <label>
                    Digital twin ({twinText})
                    <select value={withTwin ? "yes" : "no"} onChange={(e) => setWithTwin(e.target.value === "yes")}>
                        <option value="yes">With the template's viewer data</option>
                        <option value="no">The default one (empty viewer)</option>
                    </select>
                </label>
            )}
            {subtreeText && (
                <label>
                    Folders and subassets ({subtreeText})
                    <select value={withSubtree ? "yes" : "no"} onChange={(e) => setWithSubtree(e.target.value === "yes")}>
                        <option value="yes">Make them under the asset</option>
                        <option value="no">Only the asset</option>
                    </select>
                </label>
            )}
            {custom && !conceptual && (
                <label>
                    Mobility
                    <select value={mobility} onChange={(e) => setMobility(e.target.value === "dynamic" ? "dynamic" : "static")}>
                        <option value="static">Static (it stays in its place)</option>
                        <option value="dynamic">Dynamic (it moves)</option>
                    </select>
                    {mobility === "dynamic" && <span className="hint">Its position comes from a sensor made from the template Geolocation: this place is where it starts.</span>}
                </label>
            )}
            {!conceptual && (
                <>
                    {canLocate ? (
                        <>
                            {floors.length > 0 && <span className={placeText().startsWith("Out") ? "error" : undefined}>{placeText()}</span>}
                            <button type="button" onClick={() => setMapOpen(true)} disabled={locating} style={{ justifyContent: "center" }}>
                                <MapPin size={14} /> Geolocate asset
                            </button>
                            {locating &&
                                createPortal(
                                    <AssetLocator
                                        name={description.trim() || (mode.type === "create" ? "New asset" : mode.node.name)}
                                        orgId={orgId}
                                        assetId={editing?.id}
                                        floors={floors}
                                        building={building}
                                        place={place}
                                        position={given}
                                        fallback={chosenPlace === undefined ? basePosition : null}
                                        icon={mapIcon}
                                        iconRadio={num(iconRadio) > 0 ? num(iconRadio) : 1}
                                        iconSizeFactor={num(iconSizeFactor) > 0 ? num(iconSizeFactor) : 1}
                                        onCancel={() => setMapOpen(false)}
                                        onAccept={(chosen) => {
                                            setMapOpen(false);
                                            if (!chosen) return;
                                            if (chosen.place) setChosenPlace(chosen.place);
                                            setLatitude(chosen.position.latitude.toFixed(7));
                                            setLongitude(chosen.position.longitude.toFixed(7));
                                        }}
                                    />,
                                    mapArea ?? document.body,
                                )}
                        </>
                    ) : (
                        <span className="hint">The organization has no building with a plan: write the latitude and the longitude.</span>
                    )}
                    <div className="row">
                        <label>
                            Latitude
                            <input value={latitude} inputMode="decimal" onChange={(e) => write(e.target.value, longitude)} placeholder="—" />
                        </label>
                        <label>
                            Longitude
                            <input value={longitude} inputMode="decimal" onChange={(e) => write(latitude, e.target.value)} placeholder="—" />
                        </label>
                    </div>
                    {mode.type === "create" && (
                        <span className="hint">
                            {isSubasset ? `Empty: the place of ${mode.rootAsset?.name}.` : "Empty: the middle of its place."}
                        </span>
                    )}
                </>
            )}
            <div className="row">
                <label>
                    Icon ratio (m)
                    <input value={iconRadio} inputMode="decimal" onChange={(e) => setIconRadio(e.target.value)} />
                </label>
                <label>
                    Icon size factor
                    <input value={iconSizeFactor} inputMode="decimal" onChange={(e) => setIconSizeFactor(e.target.value)} />
                </label>
            </div>
            {error && (
                <span className="error" role="alert">
                    {error}
                </span>
            )}
            <div className="buttons">
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" disabled={busy || locating} title={locating ? "Accept or cancel the place on the map first" : undefined}>
                    {mode.type === "create" ? "Create" : "Save"}
                </button>
            </div>
            {mode.type === "edit" && editing && (
                <>
                    <details>
                        <summary>Topics for computed sensors</summary>
                        <ComputedTopics groupId={mode.groupId} assetId={editing.id} />
                    </details>
                    <details>
                        <summary>State history</summary>
                        <AssetStateHistory groupId={mode.groupId} assetId={editing.id} subasset={isSubasset} conceptual={editing.nature === "conceptual"} />
                    </details>
                </>
            )}
        </Form>
    );
};

export default GraphAssetForm;

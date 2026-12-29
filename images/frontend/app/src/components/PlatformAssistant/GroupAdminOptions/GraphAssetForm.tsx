// The asset forms of the side panel of the asset graph (stage G4b, docs/grafo_assets.md §22.2): a new asset where it
// was asked (at the top, in a folder, or a subasset of an asset) and the changes of an asset. It has its
// icon and says whether it moves (§23); its topics and sensors are added in the graph. A new root asset may come from a
// file (§26): the .zip of an asset with its devices, topics, sensors, subassets and digital twin. If not, it gets the
// default digital twin; a subasset has none and takes the nature
// and, without a position of its own, the place of its root asset.
import { ChangeEvent, FC, FormEvent, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styled from "styled-components";
import { FileArchive, MapPin } from "lucide-react";
import { AxiosError } from "axios";
import { toast } from "react-toastify";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { reloadTable, useTable } from "../../../state";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { readModel } from "../DigitalTwin3DViewer/Workspace/viewerDataApi";
import { assetFileSummary, ReadAssetFile, readAssetZip } from "./assetFile";
import { uploadTwinOfFile } from "./assetFileTransfer";
import { viewerDataToTwin } from "./viewerDataTwin";
import { GraphNode } from "./assetGraphModel";
import ComputedTopics from "./ComputedTopics";
import AssetStateHistory from "./AssetStateHistory";
import IconField from "./IconField";
import AssetLocator, { useGroupFloors } from "./AssetLocator";
import { AssetPlace, centreOf, placeIn, Position } from "./assetPlace";
import { contains, PlaceShape } from "../../../tools/placeGeometry";
import { floorLabel } from "../PlatformAdminOptions/sitesModel";
import { DEFAULT_ICON, iconFileProblem, LibraryIcon, ownIcons } from "./iconLibrary";

const domainName = getDomainName();
const protocol = getProtocol();

export type AssetFormMode =
    | { type: "create"; groupId: Id; parent: GraphNode | null; rootAsset: GraphNode | null }
    | { type: "edit"; groupId: Id; node: GraphNode };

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

// how an asset is placed. admin_api keeps whether it moves (static or dynamic); a static one outside the sites has a
// position and no floor
type GeolocationType = "site" | "outside" | "dynamic";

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
    const assets = useTable("assets");
    const group = groupsManaged.find((g) => g.id === mode.groupId);
    const orgId = group?.orgId;
    const orgSiteId = useTable("orgsOfGroupsManaged").find((o) => o.id === orgId)?.buildingId;
    const editing = mode.type === "edit" ? assets.find((a) => a.id === mode.node.assetId) : undefined;
    const isSubasset = mode.type === "create" ? mode.rootAsset !== null : !!mode.node.isSubasset;
    const isVirtual = mode.type === "edit" && !!editing?.context && editing.context !== "asset";
    // a new root asset may come from the .zip of another
    const canLoad = mode.type === "create" && !isSubasset;
    const [settings, setSettings] = useState<"custom" | "file">("custom");
    const [loaded, setLoaded] = useState<(ReadAssetFile & { name: string }) | null>(null);
    const [reading, setReading] = useState(false);
    const zipInput = useRef<HTMLInputElement>(null);
    const [icon, setIcon] = useState<LibraryIcon>(
        editing?.iconSvgString ? { name: "Its icon", svg: editing.iconSvgString } : DEFAULT_ICON.asset,
    );
    const [iconChanged, setIconChanged] = useState(mode.type === "create");
    // undefined: that of the asset or, of a new one, the usual one
    const [chosenType, setChosenType] = useState<GeolocationType | undefined>(undefined);
    const orgIcons = useMemo(
        () => ownIcons(assets.filter((a) => a.orgId === orgId).map((a) => ({ name: a.description, svg: a.iconSvgString }))),
        [assets, orgId],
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
    const [mapOpen, setMapOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const conceptual = nature === "conceptual";
    // the position written or put on the map
    const given = Math.abs(num(latitude)) < 90 && Math.abs(num(longitude)) < 180 ? { latitude: num(latitude), longitude: num(longitude) } : null;
    const rootOf = assets.find((a) => a.id === rootAsset?.assetId);
    const placeOfAsset = (a: { floorId?: Id | null; spaceId?: Id | null } | undefined): AssetPlace | null =>
        a?.floorId ? { floorId: a.floorId, spaceId: a.spaceId ?? null } : null;
    const usualPlace = mode.type === "edit" ? placeOfAsset(editing) : isSubasset ? placeOfAsset(rootOf) : first;
    const place = chosenPlace === undefined ? usualPlace : chosenPlace;
    const building = useTable("buildings").find((b) => b.id === orgSiteId);
    const canLocate = floors.length > 0 || !!building?.geoJsonData?.features?.length;
    // whether a position is in a place of the group or, without floors, in its building
    const isInside = (p: Position): boolean =>
        floors.length > 0
            ? floors.some((f) => placeIn(f, p) !== null)
            : !!building?.geoJsonData?.features?.length && contains(building.geoJsonData.features[0].geometry as PlaceShape, [p.longitude, p.latitude]);
    const usualType = (): GeolocationType => {
        if (isVirtual) return "site";
        if (editing?.geolocationMode === "dynamic") return "dynamic";
        // (a new subasset is where its root asset is)
        const from = editing ?? rootOf;
        if (from?.floorId) return "site";
        if (from && (from.latitude || from.longitude)) return isInside(from) ? "site" : "outside";
        return canLocate ? "site" : "outside";
    };
    const type = chosenType ?? usualType();
    // only one fixed in a site is put on its plan: the position of the others is written
    const locating = mapOpen && !conceptual && type === "site";
    const changeType = (next: GeolocationType) => {
        setChosenType(next);
        setMapOpen(false);
        setError(null);
        if (next === "outside") {
            setChosenPlace(null);
            if (given && isInside(given)) {
                setLatitude("");
                setLongitude("");
            }
        } else if (next === "dynamic" && !given) {
            // it starts where it was or, a new one, in the usual place
            setChosenPlace(undefined);
            setLatitude(editing?.latitude ? String(editing.latitude) : "");
            setLongitude(editing?.longitude ? String(editing.longitude) : "");
        } else if (next === "site" && !place && floors.length > 0) {
            // back to the place it had, or to the first one of the group
            const back = usualPlace ?? first;
            const f = floors.find((x) => x.floor.id === back?.floorId);
            const at = usualPlace ? (editing ?? null) : f && back ? centreOf(f, back.spaceId) : null;
            setChosenPlace(usualPlace ? undefined : back);
            setLatitude(at?.latitude ? String(at.latitude) : "");
            setLongitude(at?.longitude ? String(at.longitude) : "");
        }
    };
    // null: out of the places of the group
    const placeText = (): string | null => {
        const f = floors.find((x) => x.floor.id === place?.floorId);
        const space = f?.spaces.find((s) => s.id === place?.spaceId);
        if (!f || !place || (place.spaceId === null ? !f.whole : !space)) return null;
        return [f.site.name, floorLabel(f.floor), space?.name].filter(Boolean).join(" · ");
    };
    // a position written: the place it is in, in its floor or else in the only other one that has it
    const write = (lat: string, lon: string) => {
        setLatitude(lat);
        setLongitude(lon);
        if (floors.length === 0 || type === "outside") return;
        if (lat.trim() === "" && lon.trim() === "") return setChosenPlace(undefined);
        const p = { latitude: num(lat), longitude: num(lon) };
        if (!Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)) return;
        const current = floors.find((f) => f.floor.id === place?.floorId);
        const others = floors.map((f) => placeIn(f, p)).filter((x) => x !== null);
        setChosenPlace((current && placeIn(current, p)) ?? (others.length === 1 ? others[0] : null));
    };

    // the file fills the form, whose fields can be changed
    const readFile = async (e: ChangeEvent<HTMLInputElement>) => {
        const chosen = e.target.files?.[0];
        e.target.value = "";
        if (!chosen) return;
        setReading(true);
        setError(null);
        try {
            const read = await readAssetZip(chosen, async (zip) => {
                const { twin, ...rest } = await viewerDataToTwin(zip, readModel);
                return { ...rest, twin: { ...twin } };
            });
            if ("error" in read) {
                setLoaded(null);
                return setError(`${chosen.name}: ${read.error}`);
            }
            const from = read.file.asset;
            setLoaded({ ...read, name: chosen.name });
            setDescription(from.description ?? "");
            if (from.iconSvgString && !iconFileProblem(from.iconSvgString)) setIcon({ name: "The icon of the file", svg: from.iconSvgString });
            setNature(from.nature === "conceptual" ? "conceptual" : "physical");
            setChosenType(from.geolocationMode === "dynamic" ? "dynamic" : undefined);
            setIconRadio(String(from.iconRadio ?? 1));
            setIconSizeFactor(String(from.iconSizeFactor ?? 1));
        } catch (err) {
            setLoaded(null);
            setError(`${chosen.name}: ${(err as Error)?.message || "it could not be read"}`);
        } finally {
            setReading(false);
        }
    };

    const problem = (): string | null => {
        if (!description.trim()) return "Write its name";
        if (description.trim().length > 190) return "At most 190 characters in its name";
        if (settings === "file" && !loaded) return "Choose its file";
        if (!conceptual && (longitude.trim() !== "" || latitude.trim() !== "")) {
            const lon = num(longitude);
            const lat = num(latitude);
            if (!(lon > -180 && lon < 180) || !(lat > -90 && lat < 90)) return "The longitude goes from -180 to 180 and the latitude from -90 to 90";
        }
        if (!conceptual && !isVirtual && type === "outside") {
            if (given && isInside(given)) return 'That position is in a place of the group: choose "Fixed in site"';
            // (a subasset without one is where its root asset is)
            if (!given && (canLocate || chosenType) && !(isSubasset && !usualPlace)) return "Write its latitude and its longitude";
        }
        if (!conceptual && !isVirtual && type === "site" && given && floors.length > 0 && !place && (chosenType || chosenPlace === null)) {
            return 'That position is out of the places of the group: choose "Fixed outside site"';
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
        const where = conceptual || (floors.length === 0 && type !== "outside") || sitePlace === undefined ? {} : { floorId: sitePlace?.floorId ?? null, spaceId: sitePlace?.spaceId ?? null };
        // what it is drawn with; admin_api makes its marker on the map from the icon
        const look = isVirtual
            ? {}
            : {
                  geolocationMode: !conceptual && type === "dynamic" ? "dynamic" : "static",
                  ...(iconChanged ? { iconSvgString: icon.svg, iconSvgFileName: icon.name.slice(0, 100) } : {}),
              };
        const file = settings === "file" ? loaded : null;
        const http = getAxiosInstance(refreshToken, authDispatch);
        const config = axiosAuth(accessToken) as any;
        try {
            if (mode.type === "create") {
                const body = {
                    ...look,
                    description: description.trim(),
                    iconRadio: num(iconRadio),
                    iconSizeFactor: num(iconSizeFactor),
                    ...position,
                    ...where,
                    nature,
                    parentNodeUid: mode.parent?.nodeUid ?? null,
                    ...(file ? { file: file.file } : {}),
                };
                const { data } = await http.post(`${protocol}://${domainName}/admin_api/asset/${mode.groupId}`, body, config);
                toast.success(data.message);
                if (file && data.withFiles) {
                    void uploadTwinOfFile(mode.groupId, { id: data.assetId, name: body.description }, file, {
                        http: () => getAxiosInstance(refreshToken, authDispatch),
                        config: (type) => axiosAuth(accessToken, type),
                    }).then(() => reloadTable("digitalTwins"));
                }
                ["assets", "digitalTwins", "assetTopics", "sensors", "topics"].forEach((t) => reloadTable(t as never));
                onDone(data.nodeUid ?? null);
            } else {
                const body = {
                    description: description.trim(),
                    ...look,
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
    const mapIcon = icon.svg;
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
            {canLoad && (
                <label>
                    Asset settings
                    <select
                        value={settings}
                        onChange={(e) => {
                            setSettings(e.target.value === "file" ? "file" : "custom");
                            setError(null);
                        }}
                    >
                        <option value="custom">Custom asset</option>
                        <option value="file">From file</option>
                    </select>
                </label>
            )}
            {canLoad && settings === "file" && (
                <>
                    <button type="button" onClick={() => zipInput.current?.click()} disabled={reading} style={{ justifyContent: "center" }}>
                        <FileArchive size={14} /> {reading ? "Reading the file…" : (loaded?.name ?? "Choose the .zip file…")}
                    </button>
                    <input ref={zipInput} type="file" accept=".zip,application/zip" aria-label="File of the asset" hidden onChange={(e) => void readFile(e)} />
                    <span className="hint">
                        {loaded
                            ? `It has: ${assetFileSummary(loaded.file)}.`
                            : "The .zip of an asset (its Download (.zip) in this page): with its devices, topics, sensors, subassets, icons and digital twin."}
                    </span>
                    {!!loaded?.warnings.length && <span className="hint">Left out of its digital twin: {loaded.warnings.slice(0, 5).join("; ")}</span>}
                </>
            )}
            {!isVirtual && (settings === "custom" || loaded) && (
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
            )}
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
            {!isVirtual && !conceptual && (
                <label>
                    Geolocation type
                    <select value={type} onChange={(e) => changeType(e.target.value as GeolocationType)}>
                        <option value="site">Fixed in site</option>
                        <option value="outside">Fixed outside site</option>
                        <option value="dynamic">Dynamic (it moves)</option>
                    </select>
                    {type === "dynamic" && <span className="hint">Its position comes from a sensor that measures its longitude and latitude: the one written here is where it starts.</span>}
                </label>
            )}
            {!conceptual && (
                <>
                    {type === "outside" ? (
                        <span className="hint">It is in no site of the group: write its latitude and its longitude.</span>
                    ) : type === "dynamic" ? (
                        floors.length > 0 && <span className="hint">{placeText() ? `It starts in ${placeText()}` : "It starts out of the places of the group"}</span>
                    ) : canLocate ? (
                        <>
                            {floors.length > 0 &&
                                (placeText() !== null ? (
                                    <span>{placeText()}</span>
                                ) : (
                                    <span className="error">Out of the places of the group</span>
                                ))}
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
                                            if (floors.length > 0) setChosenPlace(chosen.place);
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
                    {mode.type === "create" && (type !== "outside" || (isSubasset && !usualPlace)) && (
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
                <button type="submit" disabled={busy || reading || locating} title={locating ? "Accept or cancel the place on the map first" : undefined}>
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

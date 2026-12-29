import { OPEN_TWIN_REQUEST_KEY } from "../GroupAdminOptions/openTwinRequest";
import { FC, useEffect, useState, useCallback, Suspense, useMemo } from "react";
import styled from "styled-components";
import { PLATFORM_ASSISTANT_HOME_OPTIONS } from "../Utils/platformAssistantOptions";
import Tutorial from "./Tutorial";
import GeolocationContainer, { IDigitalTwinState, ISensorState } from "../Geolocation/GeolocationContainer";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IDigitalTwin } from "../TableColumns/digitalTwinsColumns";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { filterBuildings } from "../../../tools/filterBuildings";
import { filterFloors } from "../../../tools/filterFloors";
import DigitalTwin3DViewer from "../DigitalTwin3DViewer/Main/DigitalTwin3DViewer";
import { toast } from "react-toastify";
import { IDigitalTwinGltfData } from "../DigitalTwin3DViewer/ViewerTools/ViewerUtils";
import SceneLoader from "../../Tools/SceneLoader";
import { IAsset, isConceptualAsset } from "../TableColumns/assetsColumns";
import ContentsPanel from "../Contents/ContentsPanel";
import fetchFemResFileCode from "../../../webWorkers/fetchFemResFileCode";
import HomeOptionsLoader from "../../Tools/HomeOptionsLoader";
import IAssetS3Folder from "../TableColumns/assetS3FolderColumns";
import WebGLErrorBoundary from "./WebGLErrorBoundary";
import { reloadTable, TableName, usePersistentState, useTable, useTableQuery, useTablesPending } from "../../../state";
import { useFreshSelection } from "../../../state/useFreshSelection";
import { setUiValue } from "../../../state/uiStore";
import { MAP_VIEW_KEY } from "../Geolocation/Map";
import { Search } from "lucide-react";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import AssetSwitcher from "../AssetSwitcher/AssetSwitcher";
import {
    buildSwitcherEntries,
    isSwitcherShortcut,
    readRecentTwins,
    rememberTwin,
    RecentTwins,
    SwitcherEntry,
    SwitcherTwin,
} from "../AssetSwitcher/assetSwitcherData";
import { rememberViewer } from "../../../state/viewerMemoryStore";
import openDigitalTwin from "../Geolocation/openDigitalTwin";
import HomeAssetsGraph from "./HomeAssetsGraph";
import SelectHomeGroup from "./SelectHomeGroup";
import { HOME_GROUP_KEY } from "./homeGroup";
import { buildMapPlaces, floorToEnter, siteToEnter, spotOf, spotsOf } from "../Geolocation/mapPlaces";
import { ISpace } from "../TableColumns/spaces";
import { GroupPlacesRow } from "../OrganizationAdminOptions/groupPlacesModel";
import LiveAssetPositions from "../Geolocation/LiveAssetPositions";
import { assetOfSubjects, LivePosition, withKeptPositions, withLivePositions } from "../Geolocation/liveAssetPositions";

const ContentContainer = styled.div`
    position: relative;
    flex: 1;
    min-height: 0;
    width: 100%;
    box-sizing: border-box;
    background-color: #202226;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: center;
    overflow: auto;

    /* width */
    &::-webkit-scrollbar {
        width: 10px;
        height: 10px;
    }

    /* Track */
    &::-webkit-scrollbar-track {
        background: #202226;
        border-radius: 5px;
    }

    /* Handle */
    &::-webkit-scrollbar-thumb {
        background: #2c3235;
        border-radius: 5px;
    }

    /* Handle on hover */
    &::-webkit-scrollbar-thumb:hover {
        background-color: #343840;
    }

    &::-webkit-scrollbar-corner {
        /* background-color: #0c0d0f; */
        background: #202226;
    }
`;

// Opens the asset switcher from the map (on the Viewer it is the button in the top bar)
const MapSearchPill = styled.button`
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 1001;
    width: min(420px, calc(100% - 140px));
    height: 40px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 12px;
    background: rgba(23, 25, 28, 0.92);
    backdrop-filter: blur(6px);
    border: 1px solid #2f343a;
    border-radius: 20px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    color: #9aa1aa;
    font: 400 14px Roboto, "Helvetica Neue", Arial, sans-serif;
    text-align: left;
    cursor: pointer;

    &:hover {
        border-color: #4a515a;
        color: #c7cbd1;
    }

    &:focus-visible {
        outline: 2px solid #3d82f0;
        outline-offset: 2px;
    }

    span {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    kbd {
        flex: none;
        font: 400 11px Roboto, "Helvetica Neue", Arial, sans-serif;
        border: 1px solid #3a4048;
        border-radius: 4px;
        padding: 1px 6px;
    }

    @media (max-width: 640px) {
        width: calc(100% - 150px);
        kbd {
            display: none;
        }
    }
`;

// the assets drawn with a marker: those that move and have one
const findAssetsWithMarker = (assets: IAsset[]) => assets.filter((asset) => asset.geolocationMode === "dynamic" && !!asset.markerSvgString);

const findBounds = (buildings: IBuilding[], assetsWithMarker: IAsset[]) => {
    let outerBounds: number[][] = [
        [35.55010533588552, -10.56884765625],
        [44.134913443750726, 1.42822265625],
    ];
    let maxLongitude = -180;
    let minLongitude = 180;
    let maxLatitude = -90;
    let minLatitude = 90;
    if (buildings.length !== 0) {
        const buildingsOuterBounds = buildings.map((building) => building.outerBounds);
        buildingsOuterBounds.forEach((buildingOuterBounds) => {
            if (buildingOuterBounds[1][1] > maxLongitude) maxLongitude = buildingOuterBounds[1][1];
            if (buildingOuterBounds[0][1] < minLongitude) minLongitude = buildingOuterBounds[0][1];
            if (buildingOuterBounds[1][0] > maxLatitude) maxLatitude = buildingOuterBounds[1][0];
            if (buildingOuterBounds[0][0] < minLatitude) minLatitude = buildingOuterBounds[0][0];
        });

        if (assetsWithMarker.length !== 0) {
            assetsWithMarker.forEach((asset) => {
                if (asset.longitude > maxLongitude) maxLongitude = asset.longitude;
                if (asset.longitude < minLongitude) minLongitude = asset.longitude;
                if (asset.latitude > maxLatitude) maxLatitude = asset.latitude;
                if (asset.latitude < minLatitude) minLatitude = asset.latitude;
            });
        }
        outerBounds = [
            [minLatitude, minLongitude],
            [maxLatitude, maxLongitude],
        ];
    } else {
        let minMapLatitude = 35.55010533588552;
        let maxMapLatitude = 44.134913443750726;
        let minMapLongitude = -10.56884765625;
        let maxMapLongitude = 1.42822265625;
        if (window._env_.MIN_LONGITUDE) {
            minMapLongitude = parseFloat(window._env_.MIN_LONGITUDE);
        }
        if (window._env_.MAX_LONGITUDE) {
            maxMapLongitude = parseFloat(window._env_.MAX_LONGITUDE);
        }
        if (window._env_.MIN_LATITUDE) {
            minMapLatitude = parseFloat(window._env_.MIN_LATITUDE);
        }
        if (window._env_.MAX_LATITUDE) {
            maxMapLatitude = parseFloat(window._env_.MAX_LATITUDE);
        }
        outerBounds = [
            [minMapLatitude, minMapLongitude],
            [maxMapLatitude, maxMapLongitude],
        ];
    }

    return outerBounds;
};

// Tablas de la capa principal (se piden al entrar; las que ya están en caché se muestran al momento)
const HOME_TABLES: TableName[] = [
    "buildings",
    "floors",
    "spaces",
    "groupPlaces",
    "orgsOfGroupsViewable",
    "groupsViewable",
    "assets",
    "sensors",
    "digitalTwins",
    "mlModels",
    "assetS3Folders",
];

// Un único worker para descargar resultados FEM (antes se creaba uno nuevo cada vez que se montaba la capa)
let fetchFemResFileWorkerSingleton: Worker | null = null;
const getFetchFemResFileWorker = () => {
    if (!fetchFemResFileWorkerSingleton) fetchFemResFileWorkerSingleton = new Worker(fetchFemResFileCode);
    return fetchFemResFileWorkerSingleton;
};

const sameBounds = (a: number[][], b: number[][]) => JSON.stringify(a) === JSON.stringify(b);

const PlatformAssistantHomeOptions: FC<{}> = () => {
    // ---- datos del servidor (TanStack Query, compartidos con el resto de capas)
    const buildingsTable = useTable("buildings");
    const floorsTable = useTable("floors");
    const spacesTable = useTable("spaces") as ISpace[];
    const groupPlacesTable = useTable("groupPlaces") as GroupPlacesRow[];
    // every group the user is a member of, whatever its role (the group admin layer: only those it manages)
    const orgsOfGroupsManagedTable = useTable("orgsOfGroupsViewable");
    const groupsManagedTable = useTable("groupsViewable");
    const assetsOfOrg = useTable("assets");
    // the group chosen in the menu: everything here is only of it
    const [groupId, setGroupId] = usePersistentState<Id | null>(HOME_GROUP_KEY, null);
    const groupSelected = useMemo(() => groupsManagedTable.find((group) => group.id === groupId) ?? null, [groupsManagedTable, groupId]);
    const groupsShown = useMemo(() => (groupSelected ? [groupSelected] : groupsManagedTable), [groupSelected, groupsManagedTable]);
    const allAssetsTable = useMemo(
        () => (groupSelected ? assetsOfOrg.filter((asset) => asset.groupId === groupSelected.id) : assetsOfOrg),
        [groupSelected, assetsOfOrg],
    );
    // the Geolocation page shows the root assets: the subassets of a fleet are seen on the Map panel of their root's
    // digital twin (docs/grafo_assets.md); the conceptual ones, without position, in the Contents view (§18.6)
    const rootAssets = useMemo(() => allAssetsTable.filter((asset) => asset.parentAssetId == null), [allAssetsTable]);
    const onMap = useCallback((assets: IAsset[]) => assets.filter((asset) => asset.parentAssetId == null && !isConceptualAsset(asset)), []);
    const assetsTable = useMemo(() => onMap(allAssetsTable), [onMap, allAssetsTable]);
    const sensorsTable = useTable("sensors");
    const digitalTwinsTable = useTable("digitalTwins");
    const assetS3FoldersTable = useTable("assetS3Folders");
    const tablesPending = useTablesPending(HOME_TABLES);

    const buildingsFiltered = useMemo(() => filterBuildings(buildingsTable), [buildingsTable]);
    const floorsFiltered = useMemo(() => filterFloors(floorsTable), [floorsTable]);

    // the sites, floors and spaces of those groups (docs/lugares_y_espacios.md). The tables of Home are of only one
    // organization: that of the session
    const places = useMemo(
        () =>
            buildMapPlaces({
                orgs: orgsOfGroupsManagedTable,
                groups: groupsShown,
                rows: groupPlacesTable,
                buildings: buildingsFiltered,
                floors: floorsFiltered,
                spaces: spacesTable,
            }),
        [orgsOfGroupsManagedTable, groupsShown, groupPlacesTable, buildingsFiltered, floorsFiltered, spacesTable],
    );
    const own = places.orgs.at(0);
    const orgSelected = own?.org ?? null;

    // Activos con marcador en el mapa: su última geolocalización se pide solo si hay activos de ese tipo
    const assetsWithMarkerCandidates = useMemo(
        () => findAssetsWithMarker(assetsTable),
        [assetsTable],
    );
    const lastGeolocationsEnabled =
        assetsWithMarkerCandidates.length !== 0 && buildingsFiltered.length !== 0 && orgsOfGroupsManagedTable.length !== 0;
    const lastGeolocationsQuery = useTableQuery("lastGeolocations", { enabled: lastGeolocationsEnabled });
    // The assets with the position kept in their state (the assets that move; the others, and those without one, at
    // their own position). An asset that moves is shown with its marker on the map when it is out of the sites of its organization,
    // and on the plan of a floor when it is in one of them.
    const assetsKept = useMemo(
        () => (lastGeolocationsEnabled && lastGeolocationsQuery.data ? withKeptPositions(allAssetsTable, lastGeolocationsQuery.data) : allAssetsTable),
        [lastGeolocationsEnabled, lastGeolocationsQuery.data, allAssetsTable],
    );
    const markersOf = useCallback(
        (assets: IAsset[]) =>
            lastGeolocationsEnabled && lastGeolocationsQuery.data
                ? findAssetsWithMarker(onMap(assets)).filter((asset) => spotOf(places, asset).outside)
                : ([] as IAsset[]),
        [lastGeolocationsEnabled, lastGeolocationsQuery.data, onMap, places],
    );
    // at the kept positions: the bounds of the map
    const assetsWithMarker = useMemo(() => markersOf(assetsKept), [markersOf, assetsKept]);
    const loading = tablesPending || (lastGeolocationsQuery.isPending && lastGeolocationsQuery.fetchStatus !== "idle");

    // ---- estado de la interfaz (Zustand): se conserva al ir a otra capa y volver
    const [optionToShow, setOptionToShow] = usePersistentState("home.optionToShow", PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION);
    const [digitalTwinGltfData, setDigitalTwinGltfData] = usePersistentState<IDigitalTwinGltfData | null>(
        "home.digitalTwinGltfData",
        null,
    );
    const isDigitalTwinViewerOpen = optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.DIGITAL_TWINS && !!digitalTwinGltfData;
    // the live positions of the assets that move (NATS, LiveAssetPositions): for their markers and their floor plans
    // (out of or in their building, decided at that position), not for the bounds of the map (which would move the
    // view with each message)
    const assetOfSubject = useMemo(
        () => (lastGeolocationsEnabled && lastGeolocationsQuery.data ? assetOfSubjects(lastGeolocationsQuery.data) : {}),
        [lastGeolocationsEnabled, lastGeolocationsQuery.data],
    );
    const [livePositions, setLivePositions] = useState<Record<string, LivePosition>>({});
    const addLivePositions = useCallback(
        (positions: Record<string, LivePosition>) => setLivePositions((previous) => ({ ...previous, ...positions })),
        [],
    );
    // a new reading of the kept positions replaces what came live before it
    useEffect(() => setLivePositions({}), [lastGeolocationsQuery.data]);
    const assetsLive = useMemo(() => withLivePositions(assetsKept, livePositions), [assetsKept, livePositions]);
    const spots = useMemo(() => spotsOf(places, assetsLive), [places, assetsLive]);
    const assetsWithMarkerLive = useMemo(() => markersOf(assetsLive), [markersOf, assetsLive]);
    const computedOuterBounds = useMemo(() => findBounds(own?.sites ?? [], assetsWithMarker), [own, assetsWithMarker]);
    const [outerBounds, setOuterBounds] = usePersistentState("home.outerBounds", computedOuterBounds);
    const [initialOuterBounds, setInitialOuterBounds] = usePersistentState("home.initialOuterBounds", computedOuterBounds);
    const [buildingSelected, setBuildingSelected] = usePersistentState<IBuilding | null>("home.buildingSelected", null);
    const [floorSelected, setFloorSelected] = usePersistentState<IFloor | null>("home.floorSelected", null);
    const [spaceSelected, setSpaceSelected] = usePersistentState<Id | null>("home.spaceSelected", null);
    const [assetSelected, setAssetSelected] = usePersistentState<IAsset | null>("home.assetSelected", null);
    const [digitalTwinSelected, setDigitalTwinSelected] = usePersistentState<IDigitalTwin | null>(
        "home.digitalTwinSelected",
        null,
    );
    const [assetS3Folders, setAssetS3Folders] = usePersistentState<IAssetS3Folder[]>("home.assetS3Folders", []);
    const [digitalTwinsState, setDigitalTwinsState] = usePersistentState<IDigitalTwinState[]>("home.digitalTwinsState", []);
    const [sensorsState, setSensorsState] = usePersistentState<ISensorState[]>("home.sensorsState", []);
    const [assetMarkerSelected, setAssetMarkerSelected] = usePersistentState("home.assetMarkerSelected", false);
    const [assetWithCameraSelected, setAssetWithCameraSelected] = usePersistentState("home.assetWithCameraSelected", false);
    // estado transitorio de la carga de un modelo 3D
    const [glftDataLoading, setGlftDataLoading] = useState(false);
    const [gltfFileDownloadProgress, setGltfFileDownloadProgress] = useState(0);
    const fetchFemResFileWorker = useMemo(() => getFetchFemResFileWorker(), []);
    // asset switcher (Ctrl K)
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const [switcherOpen, setSwitcherOpen] = useState(false);
    const [recentTwins, setRecentTwins] = useState<RecentTwins>(() => readRecentTwins());

    // Límites del mapa: al llegar datos nuevos se actualizan los iniciales y, si el usuario no ha movido
    // el mapa a otro sitio, también los actuales
    useEffect(() => {
        if (sameBounds(computedOuterBounds, initialOuterBounds)) return;
        if (sameBounds(outerBounds, initialOuterBounds)) setOuterBounds(computedOuterBounds);
        setInitialOuterBounds(computedOuterBounds);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [computedOuterBounds]);

    const refreshBuildings = useCallback(() => reloadTable("buildings"), []);
    const refreshFloors = useCallback(() => reloadTable("floors"), []);
    const refreshSpaces = useCallback(() => {
        reloadTable("spaces");
        reloadTable("groupPlaces");
    }, []);
    const refreshOrgsOfGroupsManaged = useCallback(() => reloadTable("orgsOfGroupsViewable"), []);
    const refreshGroupsManaged = useCallback(() => reloadTable("groupsViewable"), []);
    const refreshAssets = useCallback(() => reloadTable("assets"), []);
    const refreshAssetsWithMarker = useCallback(() => reloadTable("lastGeolocations"), []);
    const refreshSensors = useCallback(() => reloadTable("sensors"), []);
    const refreshDigitalTwins = useCallback(() => reloadTable("digitalTwins"), []);
    const refreshAssetS3Folders = useCallback(() => reloadTable("assetS3Folders"), []);

    // the page the Viewer was opened from: closed, it goes back to it
    const [viewerFrom, setViewerFrom] = usePersistentState("home.viewerFrom", PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION);
    const openDigitalTwin3DViewer = useCallback((digitalTwinGltfData: IDigitalTwinGltfData) => {
        setDigitalTwinGltfData(digitalTwinGltfData);
        // (another twin opened from the Viewer keeps the page of the first one)
        if (optionToShow !== PLATFORM_ASSISTANT_HOME_OPTIONS.DIGITAL_TWINS) {
            const { ASSETS_GRAPH, GEOLOCATION } = PLATFORM_ASSISTANT_HOME_OPTIONS;
            setViewerFrom(optionToShow === ASSETS_GRAPH ? ASSETS_GRAPH : GEOLOCATION);
        }
        setOptionToShow(PLATFORM_ASSISTANT_HOME_OPTIONS.DIGITAL_TWINS);
    }, [optionToShow, setDigitalTwinGltfData, setOptionToShow, setViewerFrom]);

    const switcherEntries = useMemo(
        () =>
            switcherOpen
                ? buildSwitcherEntries(
                      {
                          assets: rootAssets,
                          digitalTwins: digitalTwinsTable,
                          groups: groupsManagedTable,
                          orgs: orgsOfGroupsManagedTable,
                          buildings: buildingsFiltered,
                          floors: floorsFiltered,
                          spaces: spacesTable,
                          digitalTwinsState,
                          sensorsState,
                      },
                      recentTwins,
                  )
                : [],
        [
            switcherOpen,
            rootAssets,
            digitalTwinsTable,
            groupsManagedTable,
            orgsOfGroupsManagedTable,
            buildingsFiltered,
            floorsFiltered,
            spacesTable,
            digitalTwinsState,
            sensorsState,
            recentTwins,
        ],
    );

    // the twin opened from the map also counts as recent
    useEffect(() => {
        if (!isDigitalTwinViewerOpen || !digitalTwinSelected) return;
        setRecentTwins((recent) => rememberTwin(recent, digitalTwinSelected.id, Date.now()));
    }, [isDigitalTwinViewerOpen, digitalTwinSelected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

    // Ctrl K (or "/") opens the switcher on the map and on the Viewer, unless the user is typing
    const switcherAvailable =
        !loading &&
        !glftDataLoading &&
        (optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION || isDigitalTwinViewerOpen);
    useEffect(() => {
        if (!switcherAvailable) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || !isSwitcherShortcut(e)) return;
            e.preventDefault();
            setSwitcherOpen((open) => !open);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [switcherAvailable]);

    const openFromSwitcher = (entry: SwitcherEntry, twin: SwitcherTwin) => {
        setSwitcherOpen(false);
        const digitalTwin = twin.digitalTwin;
        if (isDigitalTwinViewerOpen && digitalTwinSelected?.id === digitalTwin.id) return;
        // the map keeps the place of the asset: building, floor and asset
        if (entry.building) {
            setBuildingSelected(entry.building);
            setFloorSelected(entry.floor);
            setSpaceSelected(null);
        }
        // (asked from Assets management: of another group, it would not be on the map)
        if (groupSelected && groupSelected.id !== entry.group?.id) setGroupId(null);
        setAssetSelected(entry.asset);
        selectDigitalTwin(digitalTwin);
        setRecentTwins((recent) => rememberTwin(recent, digitalTwin.id, Date.now()));
        openDigitalTwin(digitalTwin, entry.asset, sensorsTable, {
            accessToken,
            refreshToken,
            authDispatch,
            setGlftDataLoading,
            setGltfFileDownloadProgress,
            openDigitalTwin3DViewer,
            setAssetWithCameraSelected,
        });
    };

    // a digital twin of a conceptual asset, from the Contents view: opened as from the switcher (its org and group)
    const openFromContents = (asset: IAsset, digitalTwin: IDigitalTwin) => {
        const [entry] = buildSwitcherEntries(
            {
                assets: [asset],
                digitalTwins: digitalTwinsTable,
                groups: groupsManagedTable,
                orgs: orgsOfGroupsManagedTable,
                buildings: buildingsFiltered,
                floors: floorsFiltered,
                spaces: spacesTable,
                digitalTwinsState,
                sensorsState,
            },
            recentTwins,
        );
        if (entry) openFromSwitcher(entry, { digitalTwin, lastUsedAt: null });
    };

    // the icon of an asset on the map: its digital twin, opened as from Contents (closed, the map is where it was)
    const openAssetOfMap = (asset: IAsset): boolean => {
        const digitalTwin = digitalTwinsTable.find((dt) => dt.assetId === asset.id);
        if (!digitalTwin) return false;
        // the Viewer page, also if its pipeline was what was seen last
        rememberViewer(digitalTwin.digitalTwinUid, { activeViewer: "3D" });
        openFromContents(asset, digitalTwin);
        return true;
    };

    // a digital twin asked to open from another page (Assets management's Open, stage G4b): opened as from Contents
    const [openTwinRequest, setOpenTwinRequest] = usePersistentState<{ assetId: Id; digitalTwinId: Id } | null>(
        OPEN_TWIN_REQUEST_KEY,
        null,
    );
    useEffect(() => {
        if (!openTwinRequest) return;
        const asset = assetsOfOrg.find((a) => a.id === openTwinRequest.assetId);
        const digitalTwin = digitalTwinsTable.find((dt) => dt.id === openTwinRequest.digitalTwinId);
        if (!asset || !digitalTwin) return;
        setOpenTwinRequest(null);
        openFromContents(asset, digitalTwin);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openTwinRequest, assetsOfOrg, digitalTwinsTable]);

    // the twin open, opened again: its Viewer data changed (a 3D model, FEM results, its layout...)
    const reloadDigitalTwin = () => {
        if (!digitalTwinSelected || !assetSelected) return;
        openDigitalTwin(digitalTwinSelected, assetSelected, sensorsTable, {
            accessToken,
            refreshToken,
            authDispatch,
            setGlftDataLoading,
            setGltfFileDownloadProgress,
            openDigitalTwin3DViewer,
            setAssetWithCameraSelected,
        });
    };

    const setNewOuterBounds = (outerBounds: number[][]) => {
        setOuterBounds(outerBounds);
    };

    // where the map is: null, not chosen
    const selectPlace = (site: IBuilding | null, floor: IFloor | null) => {
        setBuildingSelected(site);
        setFloorSelected(floor);
        setSpaceSelected(null);
        setAssetSelected(null);
        setAssetMarkerSelected(false);
    };

    const selectSpace = (spaceId: Id | null) => {
        setSpaceSelected(spaceId);
        setAssetSelected(null);
        setAssetMarkerSelected(false);
    };

    // Without choices the map enters by itself in the only site there is, once for each group (if there is something
    // moving out of it, it shows everything)
    const onlySite = assetsWithMarker.length === 0 ? siteToEnter(own) : null;
    const [enteredIn, setEnteredIn] = usePersistentState<string | null>("home.enteredIn", null);
    const placeToEnter = `${orgSelected?.id}:${groupId}`;
    useEffect(() => {
        if (loading || !orgSelected || enteredIn === placeToEnter) return;
        setEnteredIn(placeToEnter);
        if (!buildingSelected && onlySite) {
            setBuildingSelected(onlySite);
            setFloorSelected(floorToEnter(own, onlySite.id));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, orgSelected, enteredIn, placeToEnter]);

    // the page to go back to from that of the groups
    const { SELECT_GROUP, GEOLOCATION, ASSETS_GRAPH } = PLATFORM_ASSISTANT_HOME_OPTIONS;
    const [pageBefore, setPageBefore] = usePersistentState<string>("home.pageBefore", GEOLOCATION);
    useEffect(() => {
        if (optionToShow !== SELECT_GROUP) setPageBefore(optionToShow);
    }, [optionToShow, SELECT_GROUP, setPageBefore]);

    const selectGroup = (group: IGroupManaged | null) => {
        setOptionToShow(pageBefore === ASSETS_GRAPH ? ASSETS_GRAPH : GEOLOCATION);
        if ((group?.id ?? null) === groupId) return;
        setGroupId(group?.id ?? null);
        setBuildingSelected(null);
        setFloorSelected(null);
        setSpaceSelected(null);
        setAssetMarkerSelected(false);
        // (the Viewer that is open goes on with its asset)
        if (!digitalTwinGltfData) setAssetSelected(null);
        // the map shows what is of the group, not where it was
        setOuterBounds(initialOuterBounds);
        setUiValue(MAP_VIEW_KEY, null);
    };

    const selectAssetMarker = (select: boolean) => {
        setAssetMarkerSelected(select);
    };

    const selectAsset = (asset: IAsset | null) => {
        setAssetSelected(asset);
    };

    const selectDigitalTwin = (digitalTwin: IDigitalTwin | null) => {
        setDigitalTwinSelected(digitalTwin);
        if (digitalTwin) {
            const assetS3FoldersFiltered = assetS3FoldersTable.filter((folder) => {
                return folder.assetId === digitalTwin.assetId && folder.isCurrent === "Yes";
            });
            setAssetS3Folders(assetS3FoldersFiltered);
        }
    };

    const resetBuildingSelection = () => {
        setBuildingSelected(onlySite);
        setFloorSelected(onlySite && floorToEnter(own, onlySite.id));
        setSpaceSelected(null);
        selectAssetMarker(false);
    };

    const handleCloseViewer = () => {
        selectAsset(null);
        if (assetSelected) {
            if (assetSelected.geolocationMode === "dynamic") {
                resetBuildingSelection();
                setOuterBounds(initialOuterBounds);
                setUiValue(MAP_VIEW_KEY, null); // el mapa vuelve a encuadrarse, no a la vista anterior
            }
        }
        // se libera el modelo 3D (ya no hace falta conservarlo)
        setDigitalTwinGltfData(null);
        setOptionToShow(viewerFrom);
    };

    // What is chosen here is kept when going to another layer: changed there, it is seen as it is now (the Viewer that is
    // open, too); deleted, it is chosen no longer
    const buildingsRead = useTableQuery("buildings").isSuccess;
    const floorsRead = useTableQuery("floors").isSuccess;
    const spacesRead = useTableQuery("spaces").isSuccess;
    const groupsRead = useTableQuery("groupsViewable").isSuccess;
    const assetsRead = useTableQuery("assets").isSuccess;
    const digitalTwinsRead = useTableQuery("digitalTwins").isSuccess;
    useFreshSelection(buildingSelected, setBuildingSelected, buildingsFiltered, buildingsRead, () => selectPlace(null, null));
    useFreshSelection(floorSelected, setFloorSelected, floorsFiltered, floorsRead, () => {
        setFloorSelected(null);
        setSpaceSelected(null);
    });
    useFreshSelection(assetSelected, setAssetSelected, assetsOfOrg, assetsRead, () => {
        // (that of the Viewer, with its digital twin)
        if (digitalTwinGltfData) return;
        setAssetSelected(null);
        setAssetMarkerSelected(false);
    });
    useFreshSelection(digitalTwinSelected, setDigitalTwinSelected, digitalTwinsTable, digitalTwinsRead, () => {
        setDigitalTwinSelected(null);
        if (!digitalTwinGltfData) return;
        toast.info("The digital twin that was open has been deleted");
        setDigitalTwinGltfData(null);
        setAssetSelected(null);
        if (optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.DIGITAL_TWINS) setOptionToShow(viewerFrom);
    });
    useEffect(() => {
        if (spacesRead && spaceSelected !== null && !spacesTable.some((space) => space.id === spaceSelected)) setSpaceSelected(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [spacesRead, spacesTable]);
    useEffect(() => {
        if (groupsRead && groupId !== null && !groupsManagedTable.some((group) => group.id === groupId)) setGroupId(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groupsRead, groupsManagedTable]);
    useEffect(() => {
        if (!digitalTwinSelected || assetS3FoldersTable.length === 0) return;
        const current = assetS3FoldersTable.filter((folder) => folder.assetId === digitalTwinSelected.assetId && folder.isCurrent === "Yes");
        if (JSON.stringify(current) !== JSON.stringify(assetS3Folders)) setAssetS3Folders(current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [assetS3FoldersTable]);



    return (
        <>
            <ContentContainer>
                <>
                    {/* Con el visor del gemelo digital abierto, recargar tablas (p. ej. tras "Deploy changes")
                        no debe desmontarlo: se perdería la vista activa (Pipeline) y el estado del visor. */}
                    {glftDataLoading || (!isDigitalTwinViewerOpen && loading) ? (
                        <HomeOptionsLoader
                            key={gltfFileDownloadProgress}
                            glftDataLoading={glftDataLoading}
                            gltfFileDownloadProgress={gltfFileDownloadProgress}
                        />
                    ) : (
                        <>
                            {optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION && (
                                <MapSearchPill
                                    type="button"
                                    aria-haspopup="dialog"
                                    aria-keyshortcuts="Control+K"
                                    onClick={() => setSwitcherOpen(true)}
                                >
                                    <Search size={16} aria-hidden="true" />
                                    <span>Go to an asset or digital twin…</span>
                                    <kbd aria-hidden="true">Ctrl K</kbd>
                                </MapSearchPill>
                            )}
                            {optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION && (
                                <ContentsPanel
                                    groups={groupsShown}
                                    assets={allAssetsTable}
                                    digitalTwins={digitalTwinsTable}
                                    onOpen={openFromContents}
                                />
                            )}
                            {optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION && Object.keys(assetOfSubject).length !== 0 && (
                                <LiveAssetPositions assetOfSubject={assetOfSubject} onPositions={addLivePositions} />
                            )}
                            {optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.GEOLOCATION && (
                                <GeolocationContainer
                                    places={places}
                                    own={own}
                                    spots={spots}
                                    allAssets={assetsLive}
                                    groups={groupsShown}
                                    assets={onMap(assetsLive)}
                                    assetsWithMarker={assetsWithMarkerLive}
                                    buildingSelected={buildingSelected}
                                    floorSelected={floorSelected}
                                    selectPlace={selectPlace}
                                    spaceSelected={spaceSelected}
                                    selectSpace={selectSpace}
                                    groupSelected={groupSelected}
                                    assetSelected={assetSelected}
                                    assetMarkerSelected={assetMarkerSelected}
                                    selectAsset={selectAsset}
                                    selectAssetMarker={selectAssetMarker}
                                    refreshBuildings={refreshBuildings}
                                    refreshFloors={() => {
                                        refreshFloors();
                                        refreshSpaces();
                                    }}
                                    refreshOrgsOfGroupsManaged={refreshOrgsOfGroupsManaged}
                                    refreshGroupsManaged={refreshGroupsManaged}
                                    refreshAssets={refreshAssets}
                                    refreshAssetS3Folders={refreshAssetS3Folders}
                                    refreshAssetsWithMarker={refreshAssetsWithMarker}
                                    refreshSensors={refreshSensors}
                                    refreshDigitalTwins={refreshDigitalTwins}
                                    initialOuterBounds={initialOuterBounds}
                                    outerBounds={outerBounds}
                                    setNewOuterBounds={setNewOuterBounds}
                                    resetBuildingSelection={resetBuildingSelection}
                                    openAsset={openAssetOfMap}
                                    digitalTwinsState={digitalTwinsState}
                                    setDigitalTwinsState={setDigitalTwinsState}
                                    sensorsState={sensorsState}
                                    setSensorsState={setSensorsState}
                                />
                            )}
                            {optionToShow === SELECT_GROUP && (
                                <SelectHomeGroup
                                    groups={groupsManagedTable}
                                    selected={groupSelected}
                                    onAccept={selectGroup}
                                    onCancel={() => setOptionToShow(pageBefore)}
                                    digitalTwinsState={digitalTwinsState}
                                    setDigitalTwinsState={setDigitalTwinsState}
                                    sensorsState={sensorsState}
                                    setSensorsState={setSensorsState}
                                />
                            )}
                            {optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.ASSETS_GRAPH && (
                                <HomeAssetsGraph
                                    groups={groupsShown}
                                    assets={allAssetsTable}
                                    sites={buildingsFiltered}
                                    floors={floorsFiltered}
                                    spaces={spacesTable}
                                    onOpen={openAssetOfMap}
                                    digitalTwinsState={digitalTwinsState}
                                    setDigitalTwinsState={setDigitalTwinsState}
                                    sensorsState={sensorsState}
                                    setSensorsState={setSensorsState}
                                />
                            )}
                            {optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.DIGITAL_TWINS && digitalTwinGltfData && (
                                <WebGLErrorBoundary>
                                    <Suspense fallback={<SceneLoader />}>
                                        <DigitalTwin3DViewer
                                            digitalTwinSelected={digitalTwinSelected}
                                            digitalTwinGltfData={digitalTwinGltfData}
                                            assetS3Folders={assetS3Folders}
                                            orgSelected={orgSelected}
                                            // (its own: the one of the menu is only what is shown)
                                            groupSelected={groupsManagedTable.find((group) => group.id === digitalTwinSelected?.groupId) ?? groupSelected}
                                            close3DViewer={handleCloseViewer}
                                            fetchFemResFileWorker={fetchFemResFileWorker}
                                            refreshDigitalTwins={refreshDigitalTwins}
                                            assetWithCameraSelected={assetWithCameraSelected}
                                            assetName={assetSelected?.description || assetSelected?.assetUid}
                                            onOpenAssetSwitcher={() => setSwitcherOpen(true)}
                                            onReloadDigitalTwin={reloadDigitalTwin}
                                        />
                                    </Suspense>
                                </WebGLErrorBoundary>
                            )}
                            {optionToShow === PLATFORM_ASSISTANT_HOME_OPTIONS.TUTORIAL && <Tutorial />}
                        </>
                    )}
                </>
            </ContentContainer>
            <AssetSwitcher
                open={switcherOpen && switcherAvailable}
                entries={switcherEntries}
                currentDigitalTwinId={isDigitalTwinViewerOpen ? digitalTwinSelected?.id ?? null : null}
                onClose={() => setSwitcherOpen(false)}
                onOpenTwin={openFromSwitcher}
            />
        </>
    );
};

export default PlatformAssistantHomeOptions;

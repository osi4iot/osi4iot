// DigitalTwin3DViewer.tsx
import { Dispatch, FC, lazy, ReactNode, SetStateAction, Suspense, useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTable } from "../../../../state";
import { toMeasurements } from "../../../../tools/measurements";
import type { SensorInfo } from "../Objects/Sensors";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { type NatsConnection, headers } from "@nats-io/nats-core";
import { StringCodec } from "../../../../tools/natsCodec";

// Types and constants
import { IPipelineEdge, IPipelineNode, Viewer3DProps, ViewerOptions } from "../Types/types";
import { LEGACY_COLOR_MANAGEMENT, BUTTON_LABELS } from "../Utils/constants";
import { type NamedView, sendCameraCommand } from "../Utils/cameraControl";
import { hasPendingAnimationCommand, resolvePanel, resolveStep, subscribePendingAnimation, subscribeViewerCommands, type PanelCommand, type StepItem, type StepRef, type ViewerCommand } from "../Utils/viewerCommands";

// Components
import { Stage } from "../Utils/Stage";
import { GlassTweaks, RendererLighting } from "../Utils/SceneLighting";
import { CameraController, FollowStatus, SceneBounds } from "../Utils/CameraController";
import {
    backgroundUnderToneMapping,
    environmentShowsAsBackground,
    LightingOptions,
    lightingOf,
    toneMappingOf,
    twinLighting,
} from "../Utils/lighting";
import { saveTwinLighting } from "../Utils/twinViewerSettings";
import Model, { type IFemSimulationObject } from "./Model";
import SetGltfObjects from "../Objects/SetGlftOjbects";
import { type FemLook, withFemLooks } from "../Objects/femLook";
import { availableResult, barSizeOf, diagramNames, diagramScaleOf, diagramShown, femSpinOf, type FemSizes, hasBars, hasDiagrams, hasLocalAxes, hasReactions, hasSymbols, listedResults, resultNamesOf, modelAxesOf, resolveShown } from "../Objects/femDisplay";
import { applyFemModelUpdate, SAVED_MODEL, fitsModel, sameMeshes, shownFemModel } from "../Objects/femUpdate";
import { type FemScopeOptions, switchFemScope } from "../Utils/femScopeOptions";
import SimulationLegend from "../Utils/SimulationLegend";
import ChatAssistant, { LlmMessage } from "../ChatAssitant/ChatAssistant";
import { createPipelineVoiceService } from "../ChatAssitant/voiceService";
import { useBackgroundListening, useBackgroundListeningStore } from "../ChatAssitant/backgroundListening";
import { wakePhraseOf } from "../ChatAssitant/wakeWord";
import VoiceShortcutsWindow from "../ChatAssitant/VoiceShortcutsWindow";
import PipelineLogs, { PIPELINE_LOGS_WIDTH, PipelineLog, clampLogsWidth } from "../Pipeline/PipelineLogs";
import { levelOf } from "../Pipeline/pipelineLogsModel";
import SimulatorPanel from "../Workspace/SimulatorPanel";
import { ownSimulation } from "../Workspace/ownSimulation";
import SimulatorFormatEditor from "../Workspace/SimulatorFormatEditor";
import EmptyModelPanel, { FEM_FILES, ServerFemJob } from "../Workspace/EmptyModelPanel";
import { FEM_JOB_ACTIVE, FemJob, FemJobInput, cancelFemJobsOfTwin, femJobError, femJobInputOfFile, femJobSummary, getFemJob, submitFemJob } from "../Workspace/femJobsApi";
import ModelRemovalDialog from "../Workspace/ModelRemovalDialog";
import { LostModel, lostModels } from "../Workspace/slideModelFiles";
import { hasSlideModel, loadSlideModel, sameView, slideModelKey, useSlideModel } from "./slideModel";
import { NO_FEM_INFO, resolveSetStateAction, withField } from "./stableState";
import { useModelSwap } from "./modelSwap";
import type { SlideModelInfo } from "../ViewerTools/ViewerUtils";
import NewModelNotice from "../Workspace/NewModelNotice";
import FemStatusNotice from "../Workspace/FemStatusNotice";
import type { PipelineModelProps } from "../Workspace/PipelineModelOption";
import {
    type NewSlideModel,
    REMOVED_SCENE,
    hasNewModel,
    loadsByItself,
    modelPanelOf,
    removedModelMark,
    setFemPlacement,
    setFemLooks,
    setFemSizes,
    setModelFromPipeline,
} from "../Workspace/pipelineModel";
import { femOverlayObjects, hasSceneFemObjects, placeFemModels, syncFemWireframes, turnedAxes } from "./femScene";
import { DEFAULT_FEM_MODEL, femModelViewOf, femSourceLabel, femSourceOfObject, femSourcesOf, mainFemSource } from "./femModels";
import { FemInlineLegend, femInlineLegendOf, FemModelLegends, FemModelObjects, FemModelResultsLoader, type FemModelLegend, type FemModelResults, rangeOfMeshes } from "./FemModelsExtra";
import FemPlacementGizmo, { type FemGizmoMode } from "./FemPlacementGizmo";
import type { FemPlacementProps } from "../AssistantPanel/FemPlacementFields";
import type { ObjectMap } from "../../../../tools/loadAndParseGltfFile";
import { Header } from "../Utils/Headers";
import AssistantPanel, { ASSISTANT_PANEL_CHAT_WIDTH, MODEL_SETTINGS_INSET, VIEWER_GAP, clampChatWidth } from "../AssistantPanel/AssistantPanel";
import { usePersistentState, useUiStore } from "../../../../state/uiStore";

// Styled components
import {
    CanvasContainer,
    FollowCameraBar,
    VIEWER_BACKGROUND_COLOR,
    SelectedObjectInfoContainer,
    ObjectInfoContainer,
    ObjectInfo,
    MaxMinValuesContainer,
    MaxMinFlexContainer,
    FemMaxValue,
    FemMinValue,
} from "../Utils/StyledComponents";

// Custom hooks
import {
    useViewerState,
    useViewerOptions,
    useRefs,
    useChatMessages,
    usePipelineLogs,
    useLegendRenderer,
    useFemResults,
    toStored,
    usePipelineActions,
    useImageFrame,
    usePipelineState,
    useNatsConnection,
} from "../Utils/customHooks";

// Handlers
import { createHandlers } from "../Utils/handlers";
import { useAuthDispatch, useAuthState } from "../../../../contexts/authContext";
import { useLoggedUserLogin } from "../../../../contexts/authContext/authContext";
import { natsUserChatSubject } from "../../../../tools/natsInbox";
import { useMediaQuery } from "../../../../tools/useMediaQuery";
import { animationContext, viewerContents, workspaceContext as whereTheUserIs, type WorkspaceContext } from "../Utils/viewerContents";
import PipelineErrorBoundary from "../Pipeline/PipelineErrorBoundary";
import { type CameraView, forgetViewer, getViewerMemory, pipelineTabKey, rememberViewer } from "../../../../state/viewerMemoryStore";
import { layoutHasSlides, openingViewer } from "./openingViewer";
import {
    AssetState,
    FemSimulationObjectState,
    createFemSimulationInfo,
    generateInitialFemSimObjectsState,
    GenericObjectState,
    SensorState,
} from "../ViewerTools/ViewerUtils";
import Flow from "../Pipeline/Flow";
import ActionRunsDialog, { loadActionRuns } from "../Pipeline/ActionRunsDialog";
import { pipelineActions as actionsOfPipeline } from "../Pipeline/actionNode";
import ViewAsMenu, { NoSlidesNotice, NoTabsNotice } from "../Workspace/ViewAsMenu";
import { actionRefusal, editsTwin, reaches, reachesAll, roleInTwin, seesSomeTab, viewerRoleOf, type ViewAsRole } from "../Workspace/viewerRole";
import { readGroupAccess, readRoleReach, type GroupAccess } from "../../GroupAdminOptions/groupRolesApi";
import { ActionContext, type ActionContextValue } from "../Workspace/ActionButton";
import { createConfirmationService } from "../ChatAssitant/confirmationRequests";
import type { ChatConfirmation, ConfirmationService } from "../ChatAssitant/ChatConfirmations";
import { openFemProposal } from "../FemModels/femProposal";
import { type TabChange, type TabProposal, openProposal, proposedTab, tabChanges } from "../Pipeline/tabProposal";
import { TabChangesDialog } from "../Pipeline/TabChanges";
import { queryClient } from "../../../../state/queryClient";
import { ACTION_TOPIC_REF, type ActionClient, createActionClient } from "../Workspace/actionRequests";
import PipelineTabBar, { TAB_BAR_HEIGHT, TabAction } from "../Pipeline/PipelineTabBar";
import { usePipelineTabs } from "../Pipeline/usePipelineTabs";
import { addTab, discardChanges, changeToView, duplicateTab, editTab, freeTabName, moveTab, newTab, removeTab, tabNameProblem, tabsToLimit, viewProblems } from "../Pipeline/editorTabs";
import LimitTabsDialog from "../Pipeline/LimitTabsDialog";
import ViewTabDialog from "../Pipeline/ViewTabDialog";
import { seenTabs, simulatorHasViewTab } from "../Pipeline/pipelineFile";
import { PALETTE_WIDTH, PALETTE_WIDTH_KEY } from "../Pipeline/usePipelineLayout";
import { ReactFlowProvider } from "@xyflow/react";
import { toast } from "react-toastify";
import { Download, Pencil, SlidersHorizontal, Upload, Video } from "lucide-react";
import FemAnimationBar from "../Objects/FemAnimationBar";
import { FemAnimation, femAnimationFrame, femAnimationOf, femAnimationRest, femScaleAnimation, scaledModalValues } from "../Objects/femAnimation";
import { FemMixAnimation, femHistoryOfMessage, historyAnimation, FemScales, scaledMix, setAnimation, widerScales, withFemMix, withScales } from "../Objects/femPlay";
import type { FemMix } from "../Objects/femContent";
import { ImageFrame } from "../PhotoFrame/PhotoFrame";
import ViewerWorkspace, { PanelAction, StageControls } from "../Workspace/ViewerWorkspace";
import ModelFilesTab from "../AssistantPanel/ModelFilesTab";
import FemJobsBlock from "../AssistantPanel/FemJobsBlock";
import FemRunnerPanel from "../Workspace/FemRunnerPanel";
import ChartPanel from "../Workspace/ChartPanel";
import PanelEditor from "../Workspace/PanelEditor";
import TimePicker from "../Workspace/charts/TimePicker";
import { DEFAULT_PAGE_TIME, PageTime, RefreshClock, TimeRange, createRefreshClock, isLive, refreshMs, resolveRange } from "../Workspace/charts/timeRange";
import HistoryPanel, { HistoryActions } from "../Workspace/HistoryPanel";
import { historyPanelApi } from "../Workspace/historyPanelsApi";
import AssetStatePanel, { AssetStateEditor, settingsOfPanel } from "../Workspace/AssetStatePanel";
import {
    GroupAssetStateEditor,
    GroupAssetStatePanel,
    HealthPanel,
    OrganizationScopeNotice,
    PipelineLogsPanel,
} from "../Workspace/ControlRoomPanels";
import { controlRoomApi, controlRoomLogsApi, scopeOfDigitalTwin } from "../Workspace/controlRoom";
import { orgOverviewApi } from "../Workspace/orgOverview";
import { SYSTEM_MONITORING_ASSET, systemMetricsApi } from "../Workspace/systemMetrics";
import { SystemMetricsPanel } from "../Workspace/SystemMetricsPanel";
import { OrgOverviewEditor, OrgOverviewPanel } from "../Workspace/OrgOverviewPanel";
import { assetStateApi } from "../Workspace/assetStateApi";
import { chartSeriesOptions, sourceSeriesOptions } from "../Workspace/chartSeries";
import { fetchTimeSeries, TimeSeriesQuery } from "../Workspace/timeSeriesApi";
import WorkspaceControls, { SoundToggle } from "../Workspace/WorkspaceControls";
import ViewerDataMenu from "../Workspace/ViewerDataMenu";
import ViewerDataLoadDialog, { ItemState } from "../Workspace/ViewerDataLoadDialog";
import {
    DataFile,
    VIEWER_DATA_FILE_NAME,
    ViewerDataItem,
    ViewerDataPart,
    ViewerDataSet,
    SlideFiles,
    buildViewerDataZip,
    pipelineYamlOf,
    readViewerDataFiles,
    simulatorFormatOf,
} from "../Workspace/viewerData";
import {
    applyViewerData,
    fetchFemResults,
    fetchModel,
    fetchFemModel,
    loadFemModel,
    loadFemResults,
    waitForFemResults,
    loadModel,
    moveSceneFemResults,
    removeFemModel,
    fetchSlideModels,
    listFemResults,
    copySlideModel,
    removeModel as removeTwinModel,
    setMaxFemResults,
} from "../Workspace/viewerDataApi";
import { writeZip } from "../Workspace/zipStream";
import { joinGidFiles } from "../Workspace/gidResults";
import NatsPermissionNotice from "../Workspace/NatsPermissionNotice";
import { soundTopics, SOUND_TOPIC, useViewerSounds } from "../Workspace/viewerSounds";
import {
    ANY_IMAGE_SOURCE,
    WorkspaceLayout,
    WorkspacePanel,
    effectiveWorkspaceLayout,
    imageSourceOptions,
    deviceImageSources,
    DEVICE_IMAGE_SOURCE,
    sameLayout,
    replacePanel,
    setLayoutTime,
    addModelSlide,
    addSlide,
    currentSlideOf,
    duplicateSlide,
    setSlideCanvas,
    WorkspaceSlide,
    removePanel,
    moveSlide,
    removeSlide,
    replaceSlide,
    sanitizeSimulatorFormat,
    setSimulatorFormat,
    SimulatorParameter,
    reorderSlide,
    setSlidesHidden,
    slideTags,
    stepSlide,
    updateSlide,
    visibleSlides,
    WORKSPACE_PHONE_BELOW,
    panelInUse,
    panelScope,
    scopeOf,
    slideOfScope,
    withPanelFrames,
    DEFAULT_FEM_PLACEMENT,
    type FemPlacement,
} from "../Workspace/workspaceLayout";
import SlideBar from "../Workspace/SlideBar";
import AllSlides from "../Workspace/AllSlides";
import ViewerConfigDialog from "../Workspace/ViewerConfigDialog";
import { acknowledgeAlarms, describeAlarmError, resetAlarms, shelveAlarms } from "../Pipeline/alarmCommands";
import { approvalSubject, decideApprovalRequest, describeApprovalError } from "../Pipeline/approvalRequests";
import { MarkdownEditor, MarkdownView } from "../Workspace/MarkdownPanel";
import { PictureEditor, PictureFiles, PictureView } from "../Workspace/PicturePanel";
import {
    deleteViewerImage,
    isPendingViewerImage,
    listViewerImages,
    loadViewerImage,
    onViewerImageChange,
    setPendingViewerImages,
    uploadViewerImage,
    uploadViewerImages,
    viewerImageBytes,
} from "../Workspace/viewerImagesApi";
import {
    PackageImage,
    buildViewerPackage,
    describePackageImages,
    isZipName,
    layoutImageNames,
    packageImageWarnings,
    readViewerPackage,
} from "../Workspace/viewerPackage";
import { formatKey, useSimulatorValues } from "../Workspace/simulatorValues";
import { createLiveValueStore, liveTopicRefs, liveTopicsOf, scopedToSlide, topicRefsOf, useLiveValues, type LiveValueStore } from "../Workspace/liveValues";
import {
    ParsedViewerConfig,
    buildViewerConfig,
    checkViewerConfigRefs,
    downloadBlob,
    parseViewerConfig,
    viewerConfigFileName,
    viewerConfigText,
} from "../Workspace/viewerConfig";
import ModelSlot, { createModelHost } from "../Workspace/ModelSlot";
import { DataChartView } from "../Workspace/dataChart/DataChartPanel";
import { DataChartEditor } from "../Workspace/dataChart/DataChartEditor";
import { MapView } from "../Workspace/map/MapView";
import { MapEditor } from "../Workspace/map/MapEditor";
import { useBaseMaps } from "../Workspace/map/baseMapsApi";
import { useGeoSets } from "../Workspace/map/geoSets";
import { defaultMap, mapTopics } from "../Workspace/map/mapPanel";
import type { MapAsset } from "../Workspace/map/mapOverlays";
import { useFleet } from "../Workspace/map/fleetApi";
import { ASSET_STATE_SOURCE, dataChartSources, dataChartTopics } from "../Workspace/dataChart/dataChart";
import { useWithAssetState, withAssetStateOf } from "../Workspace/dataChart/assetStateSource";
import { OtherFrameNotice } from "../Workspace/OtherFrameNotice";
import { SlideCanvas } from "../Workspace/canvas/SlideCanvas";
import { orbitMouseButtons, usePresenterMouse } from "../Workspace/canvas/presenterMode";
import { useSlideCanvases } from "../Workspace/canvas/useSlideCanvases";
import { sceneTopics } from "../Workspace/canvas/canvasScene";
import { loadSlideCanvas } from "../Workspace/canvas/canvasApi";
import { chartLiveTopics, combineFetchSeries, createLiveSeriesBuffer, numericStatePaths, recordingStore } from "../Workspace/charts/chartSources";
import { useAssetState } from "../Workspace/AssetStatePanel";
import {
    SavedViewerLayout,
    deleteViewerLayout,
    fetchViewerLayout,
    saveViewerLayout,
} from "../Workspace/viewerLayoutApi";
import {
    ChatAttachmentService,
    fetchChatAttachmentsConfig,
    makeChatAttachmentService,
} from "../ChatAssitant/chatAttachments";
import useNatsSubscription from "../NatsHook/useNatsSubcription";
import { filterNatsSubject } from "../NatsHook/tools";
import useDeviceImages from "../NatsHook/useDeviceImages";
import * as THREE from "three";
import { browserTimeZone } from "../../../../tools/timeZones";

const sc = StringCodec();

// the topics whose images an Image panel of the Viewer page can show (any other topic that sends images is
// offered too, once it has sent one)
// the topics with images an Image panel can show: the pipeline's and the asset's device topics (dev2dtm_n)
const isImageTopicRef = (ref: string) => ref === "dtm2sim" || DEVICE_IMAGE_SOURCE.test(ref);


const ShaderPrewarm: FC<{ gltfData: any }> = ({ gltfData }) => {
    const { gl, scene, camera } = useThree();

    useEffect(() => {
        gl.compile(scene, camera);
    }, [gl, scene, camera, gltfData]);

    return null;
};

// The camera left on a slide, if it was on the model shown or on its same scene (sameView): another model of the slide
// is framed again
const cameraOfModel = (view: CameraView | undefined, model: string | undefined): CameraView | undefined =>
    view && (view.model === undefined || sameView(view.model, model)) ? view : undefined;

// Visibilidad por colección: al volver a montar el visor se conserva la que tenía el usuario para las
// colecciones que siguen existiendo
const mergeVisibilityState = <T,>(initial: Record<string, T>, previous: Record<string, T> | undefined) => {
    const merged: Record<string, T> = {};
    for (const key of Object.keys(initial)) merged[key] = { ...initial[key], ...previous?.[key] };
    return merged;
};

// Guarda en la memoria del visor la cámara que deja el usuario (al terminar cada giro, desplazamiento o
// zoom con los controles de órbita): al volver al visor, Stage la recupera en lugar de encuadrar el modelo.
const CameraMemory: FC<{ dtUid: string; slideId?: string; model?: string; controlsRef: { current: any } }> = ({
    dtUid,
    slideId,
    model,
    controlsRef,
}) => {
    const camera = useThree((state) => state.camera);
    const size = useThree((state) => state.size);
    const sizeRef = useRef(size);
    sizeRef.current = size;
    useEffect(() => {
        const ctrl = controlsRef.current;
        if (!ctrl || !dtUid) return;
        const save = () => {
            const viewSize = Math.min(sizeRef.current.width, sizeRef.current.height);
            if (viewSize <= 0) return;
            const view = {
                position: camera.position.toArray() as [number, number, number],
                target: ctrl.target.toArray() as [number, number, number],
                zoom: camera.zoom,
                viewSize,
                model,
            };
            // that of the slide's model (each slide has its own)
            const cameras = slideId ? { ...getViewerMemory(dtUid).cameras, [slideId]: view } : getViewerMemory(dtUid).cameras;
            rememberViewer(dtUid, { camera: view, cameras });
        };
        ctrl.addEventListener("end", save);
        return () => ctrl.removeEventListener("end", save);
    }, [camera, controlsRef, dtUid, slideId, model]);
    return null;
};

// The range of the page at the last refresh, for the components that need it (they alone draw again at
// every tick of the clock)
const PageClock: FC<{ clock: RefreshClock; time: PageTime; children: (range: TimeRange, tick: number) => ReactNode }> = ({ clock, time, children }) => {
    const tick = useSyncExternalStore(clock.subscribe, clock.get);
    const range = useMemo(
        () => resolveRange(time, Date.now()) ?? resolveRange(DEFAULT_PAGE_TIME, Date.now())!,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [time.from, time.to, tick],
    );
    return <>{children(range, tick)}</>;
};

// (with the 3D view of the models: only for who opens the tab)
const StaleResultsNotice = lazy(() => import("../FemModels/StaleResultsNotice"));
const FemModelsView = lazy(() => import("../FemModels/FemModelsView"));

// below this height (CSS pixels) the Viewer page scrolls: a phone held sideways
const VIEWER_LOW_SCREEN_BELOW = 520;

// what the wrapper (DigitalTwin3DViewer, below) adds: the 3D model of the slide shown (slideModel.ts)
interface SceneProps {
    // the slide shown, when it has a 3D Model panel (null: it has none; the model loaded stays)
    onShownSlide?: (slideId: string | null) => void;
    // the model that the pipeline saved in a scope: read again and shown
    // emptied: the slide may be left without a model (its scene was removed)
    onShowNewModel?: (scope: string, emptied?: boolean) => Promise<boolean>;
    // the model of the slide is being read (the fraction of its download), or could not be
    slideModelLoading?: number | null;
    slideModelError?: string | null;
    // the format of the simulator of the slide shown, when it has its own (null: the digital twin's)
    onSlideSimulatorFormat?: (format: Record<string, SimulatorParameter> | null) => void;
}

// the time between two drawings of a FEM model that arrives in messages
const FEM_UPDATE_MS = 100;

const DigitalTwin3DViewerScene: FC<Viewer3DProps & SceneProps> = ({
    digitalTwinSelected,
    digitalTwinGltfData: incomingGltfData,
    onShownSlide,
    onShowNewModel,
    onSlideSimulatorFormat,
    slideModelLoading = null,
    slideModelError = null,
    assetS3Folders,
    orgSelected,
    groupSelected,
    close3DViewer,
    fetchFemResFileWorker,
    refreshDigitalTwins,
    assetWithCameraSelected,
    assetName,
    onOpenAssetSwitcher,
    onReloadDigitalTwin,
}) => {
    // Hooks
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    // a new model of the slide shown is shown when its FEM results are read (modelSwap.ts)
    const [femResultsReady, setFemResultsReady] = useState<string | undefined>(undefined);
    const digitalTwinGltfData = useModelSwap(incomingGltfData, femResultsReady);
    const dtUid = digitalTwinSelected?.digitalTwinUid ?? "";
    // Memoria del visor de este gemelo digital (vista activa, opciones, pipeline sin desplegar, logs): si el
    // visor se vuelve a montar (cambio de capa, recarga de datos) se recupera lo que tenía el usuario.
    const memory = useMemo(() => getViewerMemory(dtUid), [dtUid]);
    const [state, setState] = useViewerState(memory.activeViewer, !!memory.pipeline, memory.panels);
    useEffect(() => {
        rememberViewer(dtUid, { activeViewer: state.activeViewer });
    }, [dtUid, state.activeViewer]);
    useEffect(() => {
        rememberViewer(dtUid, {
            panels: {
                assistantPanel: state.isAssistantPanelOpen,
                chatAssistant: state.isChatAssistantOpen,
                pipelineLogs: state.isPipelineLogsOpen,
            },
        });
    }, [dtUid, state.isAssistantPanelOpen, state.isChatAssistantOpen, state.isPipelineLogsOpen]);
    // El chat es una pestaña del panel del asistente: isChatAssistantOpen indica que esa pestaña es la elegida, y el chat
    // está a la vista cuando además el panel del asistente está abierto. En las vistas Imagen y Pipeline (gemelos sin
    // modelo 3D) el panel del asistente solo tiene el chat.
    // what the user may do here: an editor of the group, or a Viewer, whose role may be one that the group made. An
    // administrator may look through another role ("View as…": Workspace/viewerRole.ts)
    const groupsManagedForViewer = useTable("groupsManaged");
    const [groupAccess, setGroupAccess] = useState<GroupAccess | null | undefined>(undefined);
    const [viewAs, setViewAs] = useState<ViewAsRole | null>(null);
    const managesTwin = !!digitalTwinSelected && groupsManagedForViewer.some((group) => group.id === digitalTwinSelected.groupId) && editsTwin(groupAccess, digitalTwinSelected.id);
    const isTwinEditor = managesTwin && (!viewAs || viewAs.base === "Editor");
    const viewerRole = viewerRoleOf(groupAccess, viewAs, managesTwin);
    const chatEnabled = !!digitalTwinSelected?.chatAssistantEnabled && viewerRole.chat;
    // The Viewer page ("3D"): its slides of panels (Workspace/). Each slide has its own 3D model (at most one, in its
    // 3D Model panel: slideModel.ts); viewerHasModel: that of the slide shown is loaded. A twin without models nor
    // camera opens on its pipeline (its editors have the Viewer page, to load them).
    const twinHasModels = Object.values(digitalTwinGltfData.slideModels ?? {}).some((m) => hasSlideModel(m));
    const viewerHasModel = !!digitalTwinGltfData.gltfFile && !!digitalTwinGltfData.digitalTwinGltfUrl;
    const viewerHasImage = !!assetWithCameraSelected;
    // the scope of the twin (its asset's context, from admin_api; else from the assets table): a group's control
    // room and the organization overview have no model nor camera, but their Viewer page with their panels
    const assetsForScope = useTable("assets");
    const dtScope = useMemo(
        () =>
            digitalTwinGltfData?.assetContext === "group" || digitalTwinGltfData?.assetContext === "organization"
                ? digitalTwinGltfData.assetContext
                : scopeOfDigitalTwin(digitalTwinSelected, assetsForScope),
        [digitalTwinGltfData?.assetContext, digitalTwinSelected, assetsForScope],
    );
    // the digital twin of "System monitoring" (the platform's group): its System metrics panels (G4e); admin_api checks
    // the group and the asset again
    const systemMonitoring = useMemo(() => {
        if (dtScope !== "asset" || !digitalTwinSelected) return false;
        const asset = assetsForScope.find((a) => a.id === digitalTwinSelected.assetId);
        return asset?.description === SYSTEM_MONITORING_ASSET;
    }, [dtScope, digitalTwinSelected, assetsForScope]);
    // the group's editors and administrators always have the Viewer page: to load its Viewer data
    // the group's layout (admin_api), and whether it has been asked for yet (null as well when it could not be read)
    const [savedLayout, setSavedLayout] = useState<SavedViewerLayout | null>(null);
    const [savedLayoutLoaded, setSavedLayoutLoaded] = useState(false);
    // a twin made of panels, without a model nor a camera (a presentation with its Canvas, charts…): its Viewer page
    // is what there is to see, for everybody
    const noSlidesForRole = !!savedLayout?.noSlides;
    const twinHasSlides = layoutHasSlides(savedLayout?.layout) || noSlidesForRole;
    const viewerAvailable = twinHasModels || viewerHasImage || twinHasSlides || dtScope !== "asset" || isTwinEditor || systemMonitoring;
    const showOnlyPipelineViewer = !viewerAvailable;
    // the panel shown full page (by everybody, without editing the layout)
    const [maximizedPanel, setMaximizedPanel] = useState<string | null>(memory.workspaceMaximized ?? null);
    // the user's own changes to the layout (not saved: they last while the viewer is open)
    const [localLayout, setLocalLayout] = useState<WorkspaceLayout | null>(
        (memory.workspaceLayout as WorkspaceLayout | undefined) ?? null,
    );
    // the slide shown and the slides the user hid from the slide bar: remembered while the viewer is open
    const [slideId, setSlideId] = useState<string | null>(memory.workspaceSlide ?? null);
    const [hiddenSlides, setHiddenSlides] = useState<string[]>(memory.workspaceHiddenSlides ?? []);
    useEffect(() => {
        rememberViewer(dtUid, {
            workspaceLayout: localLayout ?? undefined,
            workspaceMaximized: maximizedPanel,
            workspaceSlide: slideId,
            workspaceHiddenSlides: hiddenSlides,
        });
    }, [dtUid, localLayout, maximizedPanel, slideId, hiddenSlides]);
    // the element the 3D model is rendered in (see ModelSlot)
    const modelHost = useMemo(createModelHost, []);
    // the range of time and refresh chosen on the page (not saved: as in a Grafana dashboard, until the layout
    // is saved with them)
    const [localTime, setLocalTime] = useState<PageTime | null>((memory.workspaceTime as PageTime | undefined) ?? null);
    useEffect(() => {
        rememberViewer(dtUid, { workspaceTime: localTime ?? undefined });
    }, [dtUid, localTime]);
    const chatTabSelected = chatEnabled && state.isChatAssistantOpen;
    // a phone held upright: the assistant panel covers the viewer, so it has a button to go back to it
    const narrowScreen = useMediaQuery(`(max-width: ${WORKSPACE_PHONE_BELOW - 1}px)`);
    // the side panel is the chat with the assistant: in the Viewer, and in the pipeline of a twin without viewer
    // (the 3D model's settings are in its own panel: modelSettingsOpen)
    const assistantPanelShown = state.isAssistantPanelOpen && chatEnabled && (state.activeViewer === "3D" || showOnlyPipelineViewer);
    const chatVisible = assistantPanelShown;
    // the settings of the 3D model, over the model in its panel (its gear); for everybody
    const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
    // the Simulator panel shows the editor of its format (its Edit icon, for the group's editors and administrators)
    const [simulatorEditing, setSimulatorEditing] = useState(false);
    const chatVisibleRef = useRef(chatVisible);
    chatVisibleRef.current = chatVisible;
    // con chat el panel lateral es más ancho y tiene el mismo ancho en todas las pestañas (el usuario lo
    // puede cambiar arrastrando su borde izquierdo y se conserva)
    const [chatWidth, setChatWidth] = usePersistentState<number>("assistantPanel.width", ASSISTANT_PANEL_CHAT_WIDTH);
    const assistantPanelWidth = clampChatWidth(chatWidth);
    // respuesta del asistente que ha llegado sin estar el chat a la vista
    const [chatUnread, setChatUnread] = useState(false);
    useEffect(() => {
        if (chatVisible) {
            setChatUnread(false);
            toast.dismiss("chat-answer-unread");
        }
    }, [chatVisible]);

    const handleClose3DViewer = useCallback(() => {
        forgetViewer(dtUid);
        close3DViewer();
    }, [dtUid, close3DViewer]);

    // the user's default time zone (profile); "": the browser's
    const userProfile = useTable("userProfile");
    const userTimeZone = userProfile?.timezone || browserTimeZone();
    // nombre y medidas de los sensores del activo del gemelo, para sus marcadores (por sensorRef)
    const sensorsTable = useTable("sensors");
    const sensorsInfo = useMemo(() => {
        const info: Record<string, SensorInfo> = {};
        const assetId = digitalTwinSelected?.assetId;
        for (const sensor of sensorsTable) {
            if (assetId !== undefined && sensor.assetId !== assetId) continue;
            info[sensor.sensorRef] = {
                description: sensor.description,
                sensorType: sensor.sensorType,
                measurements: toMeasurements(sensor.measurements),
            };
        }
        return info;
    }, [sensorsTable, digitalTwinSelected?.assetId]);
    // the group and organization of the twin (that selected in the map, or by its groupId): among all those the user is a member of (a Viewer manages none)
    const groupsViewableTable = useTable("groupsViewable");
    const orgsOfGroupsManagedTable = useTable("orgsOfGroupsViewable");
    const dtGroup = useMemo(() => {
        const groupId = digitalTwinSelected?.groupId;
        if (groupSelected && (groupId === undefined || groupSelected.id === groupId)) return groupSelected;
        return groupsViewableTable.find((group) => group.id === groupId) ?? groupSelected ?? null;
    }, [groupSelected, groupsViewableTable, digitalTwinSelected?.groupId]);
    const dtOrg = useMemo(() => {
        const orgId = dtGroup?.orgId;
        if (orgSelected && (orgId === undefined || orgSelected.id === orgId)) return orgSelected;
        return orgsOfGroupsManagedTable.find((org) => org.id === orgId) ?? orgSelected ?? null;
    }, [orgSelected, orgsOfGroupsManagedTable, dtGroup]);
    const legendRenderer = useLegendRenderer();
    const { connectionStatus, natsClient, reconnect: reconnectNats } = useNatsConnection();
    const { frameStore, handleImageUrlChange } = useImageFrame();

    const {
        canvasContainerRef,
        canvasRef,
        controlsRef,
        selectedObjTypeRef,
        selectedObjNameRef,
        femMaxValueRef,
        femMinValueRef,
        selectedObjCollectionNameRef,
    } = useRefs();

    // the first time in the session, the twin's own lighting (saved by a group administrator) over the defaults
    const [savedTwinLighting, setSavedTwinLighting] = useState(() => twinLighting(digitalTwinSelected?.viewerSettings));
    const [savingLighting, setSavingLighting] = useState(false);
    const [opts, setOpts] = useViewerOptions([], memory.opts as ViewerOptions | undefined, savedTwinLighting);
    // the camera driven from outside (pipeline poses, AI agent, view buttons): Utils/CameraController
    const sceneBoundsRef = useRef<SceneBounds | null>(null);
    const handleSceneBounds = useCallback((center: THREE.Vector3, radius: number, home?: NamedView) => {
        sceneBoundsRef.current = { center, radius, home };
    }, []);
    const [followStatus, setFollowStatus] = useState<FollowStatus>({ active: false, released: false });
    const [followReleased, setFollowReleased] = useState(false);
    const handleSaveLighting = useCallback(async () => {
        if (!digitalTwinSelected) return;
        setSavingLighting(true);
        const lighting = lightingOf(opts);
        const saved = await saveTwinLighting(digitalTwinSelected, lighting, accessToken, refreshToken, authDispatch);
        if (saved) setSavedTwinLighting(lighting);
        setSavingLighting(false);
    }, [digitalTwinSelected, opts, accessToken, refreshToken, authDispatch]);
    useEffect(() => {
        rememberViewer(dtUid, { opts });
    }, [dtUid, opts]);
    // Cuando el AI Agent cambia el simulador, el visor deja de leer las medidas reales (como "Lock read
    // measurements", pero sin pedir las últimas medidas, que pisarían los valores): si no, la siguiente
    // medida los sustituía y nunca llegaban al pipeline.
    const simulatorRef = useRef<{ format?: any; onChange?: () => void }>({});
    simulatorRef.current = {
        format: digitalTwinGltfData.digitalTwinSimulationFormat,
        onChange: () =>
            setState((prev) =>
                prev.digitalTwinSimulatorSendData
                    ? prev
                    : {
                          ...prev,
                          digitalTwinSimulatorSendData: true,
                          lockReadingButtomLabel: BUTTON_LABELS.UNLOCK_READ_MEASUREMENTS,
                      },
            ),
    };
    const { chatMessages, setChatMessages, handleUpdateChatAssistantMessages } = useChatMessages(setOpts, simulatorRef);
    const { logMessages, setLogMessages, handleUpdateLogMessages } = usePipelineLogs(
        setChatMessages,
        memory.logMessages as PipelineLog[] | undefined,
    );
    useEffect(() => {
        rememberViewer(dtUid, { logMessages });
    }, [dtUid, logMessages]);
    const sim2stateTopic =
        digitalTwinGltfData?.natsSubjectsData?.find((subject) => subject.topicRef === "sim2state")?.natsSubject ||
        "";
    const {
        pipelineStatus,
        pipelineTabStatus,
        pipelineLeaderReplicaIndex,
        handlePipelineStatusChange,
        handlePipelineLeaderReplicaIndexChange,
        queryPipelineStatus,
        queryChatMessages,
        handleSetChatMessages,
        handleRemoveChatAssistantHistory,
    } = usePipelineState(digitalTwinSelected, natsClient, sim2stateTopic, setChatMessages);

    // Initialize FEM results logic
    // the FEM results of the model shown: those of its slide
    // (those of its main FEM model: femModels.ts; the others, FemModelsExtra.tsx)
    const incomingModelInfo = incomingGltfData.slideId ? incomingGltfData.slideModels?.[incomingGltfData.slideId] : undefined;
    const mainFem = mainFemSource(incomingModelInfo);
    const mainFemRef = useRef(mainFem);
    mainFemRef.current = mainFem;
    const femResults = useFemResults(
        digitalTwinSelected,
        legendRenderer,
        opts,
        fetchFemResFileWorker,
        incomingGltfData.gltfFile ? incomingGltfData.slideId : undefined,
        incomingGltfData.gltfFile ? incomingGltfData.modelKey : undefined,
        mainFem,
    );
    // the other FEM models of the slide: their results, and their objects (apart from those of the main one)
    const otherFemSources = incomingGltfData.gltfFile ? femSourcesOf(incomingModelInfo).slice(1) : [];
    const [otherFemResults, setOtherFemResults] = useState<Record<string, FemModelResults>>({});
    const onOtherFemResults = useCallback((name: string, results: FemModelResults | null) => {
        setOtherFemResults((prev) => {
            if (results) return { ...prev, [name]: results };
            const { [name]: _, ...rest } = prev;
            return rest;
        });
    }, []);
    const [otherFemObjects, setOtherFemObjects] = useState<Record<string, IFemSimulationObject[]>>({});
    const mainFemCollections = useRef<Set<string> | null>(null);
    // the minimum and the maximum of each of their meshes, for their legends
    const [otherFemRanges, setOtherFemRanges] = useState<Record<string, { min: number[]; max: number[] }>>({});
    const otherFemRangeSetters = useRef(
        new Map<string, { min: Dispatch<SetStateAction<number[]>>; max: Dispatch<SetStateAction<number[]>> }>(),
    );
    const otherFemRangeSettersOf = (name: string) => {
        let setters = otherFemRangeSetters.current.get(name);
        if (!setters) {
            const setter = (which: "min" | "max") => (values: SetStateAction<number[]>) =>
                setOtherFemRanges((prev) => {
                    const range = prev[name] ?? { min: [], max: [] };
                    const next = resolveSetStateAction(values, range[which]);
                    return next === range[which] ? prev : { ...prev, [name]: { ...range, [which]: next } };
                });
            setters = { min: setter("min"), max: setter("max") };
            otherFemRangeSetters.current.set(name, setters);
        }
        return setters;
    };
    useEffect(() => setFemResultsReady(femResults.ready), [femResults.ready]);

    // The FEM model that the pipeline sends (femModelUpdate), in the place of that of the files: the last one of each
    // scope, for when its model is shown again. At most one each FEM_UPDATE_MS is drawn, the last
    const femUpdates = useRef(new Map<string, any>());
    const femUpdateTimer = useRef<number | undefined>(undefined);
    const [femUpdate, setFemUpdate] = useState<any>(null);
    const femScope = digitalTwinGltfData.gltfFile ? digitalTwinGltfData.slideId : undefined;
    // The FEM settings of each 3D model are its own (femScopeOptions.ts): when another model is shown, those of the one
    // left are kept and those of the new one come back. The first model keeps the options there were (the remembered
    // ones, coming back to the viewer)
    const femOptionsKept = useRef(
        new Map<string, FemScopeOptions>(Object.entries((memory.femOptions?.kept ?? {}) as Record<string, FemScopeOptions>)),
    );
    const femOptionsScope = useRef<string | undefined>(memory.femOptions?.scope);
    useLayoutEffect(() => {
        if (!femScope || femScope === femOptionsScope.current) return;
        const from = femOptionsScope.current;
        femOptionsScope.current = femScope;
        if (from) setOpts((prev) => switchFemScope(prev, from, femScope, femOptionsKept.current));
        rememberViewer(dtUid, { femOptions: { kept: Object.fromEntries(femOptionsKept.current), scope: femScope } });
    }, [femScope, setOpts, dtUid]);
    const femBase = femResults.femResultData;
    const femScopeRef = useRef(femScope);
    femScopeRef.current = femScope;
    const femBaseRef = useRef(femBase);
    femBaseRef.current = femBase;
    // true: the model shown is going to be another
    const onFemModelUpdate = useCallback((update: any): boolean => {
        const scope = femScopeRef.current;
        if (scope && update === SAVED_MODEL) {
            // back to the model saved in the slide, which the values of this message move
            if (!femUpdates.current.delete(scope)) return false;
        } else {
            // only a model like the one shown (the same meshes): not that of another simulator, nor of the model left
            if (!scope || !sameMeshes(femBaseRef.current, update)) return false;
            femUpdates.current.set(scope, update);
        }
        if (femUpdateTimer.current !== undefined) return true;
        femUpdateTimer.current = window.setTimeout(() => {
            femUpdateTimer.current = undefined;
            setFemUpdate(femUpdates.current.get(femScopeRef.current ?? "") ?? null);
        }, FEM_UPDATE_MS);
        return true;
    }, []);
    useEffect(() => () => window.clearTimeout(femUpdateTimer.current), []);
    // another model: the last update of its scope
    useEffect(() => setFemUpdate((femScope && femUpdates.current.get(femScope)) || null), [femScope, femBase]);
    const liveFem = useMemo(() => {
        const data = femUpdate && legendRenderer ? applyFemModelUpdate(femBase, femUpdate) : null;
        return data && legendRenderer ? { data, info: createFemSimulationInfo(legendRenderer, data) } : null;
    }, [femUpdate, femBase, legendRenderer]);

    useEffect(() => {
        const sizes = resolveShown(opts.femBarSizes, femScope);
        const scales = resolveShown(opts.femDiagramScales, femScope);
        if (sizes) setOpts((prev) => ({ ...prev, femBarSizes: sizes }));
        if (scales) setOpts((prev) => ({ ...prev, femDiagramScales: scales }));
    }, [opts.femBarSizes, opts.femDiagramScales, femScope, setOpts]);

    // the colour scales of a set of Parquet files that does not give them (femPlay.ts)
    const [femScales, setFemScales] = useState<FemScales>({});
    useEffect(() => setFemScales({}), [femBase]);
    const onFemRange = useCallback((result: string, low: number, high: number) => setFemScales((prev) => widerScales(femBaseRef.current, prev, result, low, high)), []);
    const scaledFemInfo = useMemo(
        () => (legendRenderer && femBase?.set && Object.keys(femScales).length > 0 ? createFemSimulationInfo(legendRenderer, withScales(femBase, femScales)) : null),
        [legendRenderer, femBase, femScales],
    );

    // Update state with FEM results when they change
    useEffect(() => {
        setState((prev) => ({
            ...prev,
            femResultDates: femResults.femResultDates,
            femResultFileNames: femResults.femResultFileNames,
            femResultData: liveFem?.data ?? femResults.femResultData,
            femResultModel: femResults.femResultModel,
            femSimulationGeneralInfo: liveFem?.info ?? scaledFemInfo ?? femResults.femSimulationGeneralInfo,
        }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        femResults.femResultDates,
        femResults.femResultFileNames,
        femResults.femResultData,
        femResults.femResultModel,
        femResults.femSimulationGeneralInfo,
        liveFem,
        scaledFemInfo,
    ]);

    // The pipeline status and the stored conversation are asked for when another digital twin is opened (or its
    // pipeline or chat is turned on), not each time its data changes: a model saved by the pipeline changes the
    // twin while a question is being answered, and the stored conversation, without that question yet, would
    // replace the one shown.
    const queriesRef = useRef({ queryPipelineStatus, queryChatMessages });
    queriesRef.current = { queryPipelineStatus, queryChatMessages };
    const queryUserName = useLoggedUserLogin();
    const twinQueryKey = digitalTwinSelected
        ? [
              digitalTwinSelected.id,
              digitalTwinSelected.pipelineFileData !== "",
              chatEnabled,
              sim2stateTopic,
              queryUserName,
          ].join("|")
        : "";
    useEffect(() => {
        if (twinQueryKey && natsClient) {
            queriesRef.current.queryPipelineStatus();
            queriesRef.current.queryChatMessages();
        }
    }, [twinQueryKey, natsClient]);

    // Create handlers
    // el panel del asistente estaba abierto al pasar del visor al pipeline (se vuelve a abrir al volver)
    const reopenAssistantPanelRef = useRef(false);
    const handlers = createHandlers(
        {
            digitalTwinSelected,
            digitalTwinGltfData,
            activeViewer: state.activeViewer,
            assetWithCameraSelected,
            viewerHasModel,
            accessToken,
            refreshToken,
            authDispatch: authDispatch,
            sensorObjects: state.sensorObjects,
            assetObjects: state.assetObjects,
            genericObjects: state.genericObjects,
            lockReadingButtomLabel: state.lockReadingButtomLabel,
            getLastMeasurementsButtomLabel: state.getLastMeasurementsButtomLabel,
            initialDigitalTwinSimulatorState: state.initialDigitalTwinSimulatorState,
            generalTransparencyIndex: state.generalTransparencyIndex,
            isAssistantPanelOpen: state.isAssistantPanelOpen,
            isChatAssistantOpen: chatTabSelected,
            isAssistantPanelShown: assistantPanelShown,
            isPipelineLogsOpen: state.isPipelineLogsOpen,
            isPipelineUiChanged: state.isPipelineUiChanged,
            reopenAssistantPanelRef,
        },
        {
            setActiveViewer: (viewer) => setState((prev) => ({ ...prev, activeViewer: viewer })),
            setGetLastMeasurementsButtomLabel: (label) =>
                setState((prev) => ({ ...prev, getLastMeasurementsButtomLabel: label })),
            setInitialDigitalTwinSimulatorState: (state) => {
                initialSimulatorFormatKey.current = formatKey(digitalTwinGltfData.digitalTwinSimulationFormat);
                setState((prev) => ({
                    ...prev,
                    initialDigitalTwinSimulatorState: resolveSetStateAction(
                        state,
                        prev.initialDigitalTwinSimulatorState,
                    ),
                }));
            },
            setLockReadingButtomLabel: (label) => setState((prev) => ({ ...prev, lockReadingButtomLabel: label })),
            setDigitalTwinSimulatorSendData: (send) =>
                setState((prev) => ({
                    ...prev,
                    digitalTwinSimulatorSendData: resolveSetStateAction(send, prev.digitalTwinSimulatorSendData),
                })),
            setInitialSensorsState: (state) => setState((prev) => ({ ...prev, initialSensorsState: state })),
            setInitialAssetsState: (state) => setState((prev) => ({ ...prev, initialAssetsState: state })),
            setInitialGenericObjectsState: (state) =>
                setState((prev) => ({ ...prev, initialGenericObjectsState: state })),
            setIsAssistantPanelOpen: (open) => setState((prev) => ({ ...prev, isAssistantPanelOpen: open })),
            setChatAssistantOpen: (open) =>
                setState((prev) => ({
                    ...prev,
                    isChatAssistantOpen: resolveSetStateAction(open, prev.isChatAssistantOpen),
                })),
            setPipelineLogsOpen: (open) =>
                setState((prev) => ({
                    ...prev,
                    isPipelineLogsOpen: resolveSetStateAction(open, prev.isPipelineLogsOpen),
                })),
            setShowDtSimulatorModal: (show) => setState((prev) => ({ ...prev, showDtSimulatorModal: show })),
            setGeneralTransparencyIndex: (index) => setState((prev) => ({ ...prev, generalTransparencyIndex: index })),
            setIsPipelineUiChanged: (changed) => setState((prev) => ({ ...prev, isPipelineUiChanged: changed })),
            setOpts,
        },
    );

    // Update legend renderer in state when it changes
    useEffect(() => {
        if (legendRenderer) {
            setState((prev) => ({ ...prev, legendRenderer }));
        }
    }, [legendRenderer, setState]);

    // Update visibility states in options when they change
    useEffect(() => {
        if (state.initialGenericObjectsVisibilityState) {
            setOpts((prev) => ({
                ...prev,
                genericObjectsVisibilityState: mergeVisibilityState(state.initialGenericObjectsVisibilityState || {}, prev.genericObjectsVisibilityState),
            }));
        }
    }, [state.initialGenericObjectsVisibilityState, setOpts]);

    useEffect(() => {
        if (state.initialSensorsVisibilityState) {
            setOpts((prev) => ({
                ...prev,
                sensorsVisibilityState: mergeVisibilityState(state.initialSensorsVisibilityState || {}, prev.sensorsVisibilityState),
            }));
        }
    }, [state.initialSensorsVisibilityState, setOpts]);

    useEffect(() => {
        if (state.initialAssetsVisibilityState) {
            setOpts((prev) => ({
                ...prev,
                assetsVisibilityState: mergeVisibilityState(state.initialAssetsVisibilityState || {}, prev.assetsVisibilityState),
            }));
        }
    }, [state.initialAssetsVisibilityState, setOpts]);

    useEffect(() => {
        if (state.initialFemSimObjectsVisibilityState) {
            setOpts((prev) => ({
                ...prev,
                femSimulationObjectsVisibilityState: mergeVisibilityState(
                    state.initialFemSimObjectsVisibilityState || {},
                    prev.femSimulationObjectsVisibilityState,
                ),
            }));
        }
    }, [state.initialFemSimObjectsVisibilityState, setOpts]);

    // Update FEM result names when data changes
    useEffect(() => {
        if (
            state.femSimulationObjects.length !== 0 &&
            Array.isArray(state.femResultData?.metadata?.resultFields)
        ) {
            const femResultNames = resultNamesOf(state.femResultData);
            setState((prev) => ({ ...prev, femResultNames }));
        }
    }, [state.femSimulationGeneralInfo, state.femSimulationObjects, state.femResultData, setState]);

    // Update initial FEM sim objects state when data changes
    useEffect(() => {
        // (from the files: an update by messages does not begin the state again)
        if (digitalTwinSelected && femBase && state.femSimulationObjects.length !== 0) {
            const initialFemSimObjectsState = generateInitialFemSimObjectsState(
                state.femSimulationObjects,
                digitalTwinGltfData,
                femBase,
            );
            setState((prev) => ({ ...prev, initialFemSimObjectsState }));
        }
    }, [femBase, state.femSimulationObjects, digitalTwinSelected, digitalTwinGltfData, setState]);

    // the format that the simulator's initial values are of (simulatorValues.ts)
    const initialSimulatorFormatKey = useRef<string | null>(null);
    // the simulator's values when the viewer set them itself (another frame or slide, another format), not the user:
    // no warning that they are not sent (the send effect, below)
    const programmaticSimulatorValues = useRef<Record<string, number | string> | null>(null);
    // the result and the legend chosen, if this model has them
    const femResultShown = availableResult(state.femResultData, opts.femSimulationResult);
    // the animation of the FEM results, played by the bar over the model: the same while a live update brings the
    // same frames (the bar does not stop with each message)
    // (results without steps: from 0 to their size)
    // a history of the states that the pipeline sent for this model (femResultsHistory): until it sends other coefficients
    const [femHistoryText, setFemHistoryText] = useState("");
    const onFemHistory = useCallback((history: unknown) => setFemHistoryText(history ? JSON.stringify(history) : ""), []);
    useEffect(() => setFemHistoryText(""), [femScope, dtUid]);
    // the variables of the results (femResultsParameters): each message makes the bar again, at its values; and the one
    // that the bar goes along, if the user chose it
    const [femParameters, setFemParameters] = useState({ version: 0, notice: "" });
    const onFemParameters = useCallback((notice: string) => setFemParameters((prev) => ({ version: prev.version + 1, notice })), []);
    const [femVariable, setFemVariable] = useState<string | undefined>(undefined);
    useEffect(() => {
        setFemParameters((prev) => (prev.notice ? { ...prev, notice: "" } : prev));
        setFemVariable(undefined);
    }, [femScope, dtUid]);
    const femMixAnimation = useMemo<FemMixAnimation | null>(() => {
        const history = femHistoryText ? femHistoryOfMessage(state.femResultData, JSON.parse(femHistoryText)) : null;
        return (history && historyAnimation(history)) ?? (state.femResultData?.set ? setAnimation(state.femResultData.set, femVariable) : null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [femHistoryText, state.femResultData, femVariable, femParameters.version]);
    const femAnimationKey = useMemo(() => {
        const a = femAnimationOf(state.femResultData) ?? femScaleAnimation(state.femResultData);
        return a ? JSON.stringify(a) : "";
    }, [state.femResultData]);
    const femFileAnimation = useMemo(
        () => (femAnimationKey ? (JSON.parse(femAnimationKey) as FemAnimation) : null),
        // another model starts again, even with the same frames
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [femAnimationKey, state.femResultModel],
    );
    const femAnimation: FemAnimation | null = femMixAnimation ?? femFileAnimation;
    // the Animation switch of the FEM settings: until it is used, only those with steps have their bar
    const femAnimationShown = !!femAnimation && (opts.showFemAnimation ?? femAnimation.kind !== "scale");
    // a command (of the AI agent, of the pipeline) for a bar that is not shown: it is shown, and takes it
    useEffect(() => {
        if (!femAnimation || femAnimationShown) return;
        const show = () => {
            if (hasPendingAnimationCommand()) setOpts((prev) => ({ ...prev, showFemAnimation: true }));
        };
        show();
        return subscribePendingAnimation(show);
    }, [femAnimation, femAnimationShown, setOpts]);
    // the strips of the diagrams are not objects for the user
    const femObjectsListed = useMemo(() => {
        const strips = diagramNames(state.femResultData);
        return {
            objects: state.femSimulationObjects.filter((obj) => !strips.has(obj.collectionName)),
            names: state.femSimObjectCollectionNames.filter((name) => !strips.has(name)),
        };
    }, [state.femResultData, state.femSimulationObjects, state.femSimObjectCollectionNames]);

    // Update min/max values display
    useEffect(() => {
        if (
            state.femResultData &&
            femResultShown !== "None result" &&
            state.femMinValues.length !== 0 &&
            femMinValueRef.current
        ) {
            const femMinValuesFiltered: number[] = [];
            if (!opts.hideAllFemSimulationObjects) {
                state.femSimulationObjects.forEach((obj, index) => {
                    const collectionName = obj.collectionName;
                    if (!opts.femSimulationObjectsVisibilityState[collectionName]?.hide) {
                        // (not the meshes that do not show it: the bars next to their diagrams)
                        if (Number.isFinite(state.femMinValues[index])) femMinValuesFiltered.push(state.femMinValues[index]);
                    }
                });
            }

            if (femMinValuesFiltered.length !== 0) {
                const sortedFemMinValues = femMinValuesFiltered.slice().sort((a, b) => a - b);
                const resultFields: any[] = state.femResultData?.metadata?.resultFields ?? [];
                const resultFieldFiltered = resultFields.filter(
                    (result: { resultName: string }) => result.resultName === femResultShown,
                )[0];
                let units = "";
                if (resultFieldFiltered !== undefined) {
                    units = resultFieldFiltered.units;
                }
                (femMinValueRef.current as any).innerHTML =
                    `Min value: ${sortedFemMinValues[0].toExponential(4)} ${units}`;
            } else {
                (femMinValueRef.current as any).innerHTML = "Min value: -";
            }
        }
    }, [
        opts.femResultDate,
        femResultShown,
        opts.hideAllFemSimulationObjects,
        opts.femSimulationObjectsVisibilityState,
        state.femMinValues,
        state.femResultData,
        state.femSimulationObjects,
        femMinValueRef,
    ]);

    useEffect(() => {
        if (
            state.femResultData &&
            femResultShown !== "None result" &&
            state.femMaxValues.length !== 0 &&
            femMaxValueRef.current
        ) {
            const femMaxValuesFiltered: number[] = [];
            if (!opts.hideAllFemSimulationObjects) {
                state.femSimulationObjects.forEach((obj, index) => {
                    const collectionName = obj.collectionName;
                    if (!opts.femSimulationObjectsVisibilityState[collectionName]?.hide) {
                        // (not the meshes that do not show it: the bars next to their diagrams)
                        if (Number.isFinite(state.femMaxValues[index])) femMaxValuesFiltered.push(state.femMaxValues[index]);
                    }
                });
            }

            if (femMaxValuesFiltered.length !== 0) {
                const sortedFemMaxValues = femMaxValuesFiltered.slice().sort((a, b) => b - a);
                const resultFields: any[] = state.femResultData?.metadata?.resultFields ?? [];
                const resultFieldFiltered = resultFields.filter(
                    (result: { resultName: string }) => result.resultName === femResultShown,
                )[0];
                if (resultFieldFiltered) {
                    const units = resultFieldFiltered.units;
                    (femMaxValueRef.current as any).innerHTML =
                        `Max value: ${sortedFemMaxValues[0].toExponential(4)} ${units}`;
                }
            } else {
                (femMaxValueRef.current as any).innerHTML = "Max value: -";
            }
        }
    }, [
        opts.femResultDate,
        femResultShown,
        opts.hideAllFemSimulationObjects,
        opts.femSimulationObjectsVisibilityState,
        state.femMaxValues,
        state.femResultData,
        state.femSimulationObjects,
        femMaxValueRef,
    ]);

    const [currentSensorsState, setCurrentSensorsState] = useState<Record<string, SensorState>>({});
    const [currentAssetsState, setCurrentAssetsState] = useState<Record<string, AssetState>>({});
    const [currentGenericObjectsState, setCurrentGenericObjectsState] = useState<Record<string, GenericObjectState>>(
        {},
    );
    const [currentFemSimulationObjectsState, setCurrentFemSimulationObjectsState] = useState<
        FemSimulationObjectState[]
    >([]);

    const [lastNatsMessageSent, setLastNatsMessageSent] = useState("");

    const digitalTwinModelNatsTopic =
        digitalTwinGltfData?.natsSubjectsData?.filter((subject) => subject.topicRef === "sim2dtm")[0] || null;
    const digitalTwinModelChatAssistantTopic =
        digitalTwinGltfData?.natsSubjectsData?.filter((subject) => subject.topicRef === "sim2llm")[0] || null;
    // voz del asistente con el pipeline (peticiones NATS al tópico dev2dtm del gemelo digital) cuando el
    // navegador no tiene reconocimiento de voz o voces para leer las respuestas
    const voiceTopicSubject =
        digitalTwinGltfData?.natsSubjectsData?.find((subject) => subject.topicRef === "dev2dtm")?.natsSubject ?? null;
    // primero el servicio de voz de pipelines (sin nodos: en la copia del usuario del tópico sim2state); si no
    // responde, los nodos de voz del pipeline en dev2dtm
    const voiceUserName = useLoggedUserLogin();
    const voiceBuiltInSubject = sim2stateTopic && voiceUserName ? natsUserChatSubject(voiceUserName, sim2stateTopic) : null;
    const chatVoiceService = useMemo(
        () =>
            natsClient && (voiceTopicSubject || voiceBuiltInSubject)
                ? createPipelineVoiceService(natsClient, voiceTopicSubject, voiceBuiltInSubject)
                : null,
        [natsClient, voiceTopicSubject, voiceBuiltInSubject],
    );

    // The state of the 3D model of each scope (a slide, a frame of its canvas) as it was left: when its model is
    // shown again it gets it back, and then the messages it missed meanwhile (replayModelRef)
    const modelSnapshots = useRef(new Map<string, ModelSnapshot>());
    // (a model of a scope: its file and date; a new upload is another model)
    const snapshotKey =
        digitalTwinGltfData.gltfFile && digitalTwinGltfData.slideId
            ? slideModelKey(digitalTwinGltfData.slideId, digitalTwinGltfData.slideModels?.[digitalTwinGltfData.slideId]) ??
              `${digitalTwinGltfData.slideId}|${digitalTwinGltfData.gltfFileName}|`
            : null;
    const modelKeyRef = useRef(snapshotKey);
    modelKeyRef.current = snapshotKey;
    // the model each part of the state is of (once its initial state has come)
    const statesOf = useRef<Record<keyof ModelSnapshot, string | null>>({ sensors: null, assets: null, generic: null, fem: null });
    const replayModelRef = useRef<((scope: string) => void) | null>(null);
    const replayedFor = useRef<string | null>(null);
    // the initial state of a part, or the one kept for that model when it comes back
    const syncPart = <K extends keyof ModelSnapshot>(part: K, initial: ModelSnapshot[K], set: (value: NonNullable<ModelSnapshot[K]>) => void) => {
        const key = modelKeyRef.current;
        const kept = key && statesOf.current[part] !== key ? modelSnapshots.current.get(key)?.[part] : undefined;
        set((kept ?? initial) as NonNullable<ModelSnapshot[K]>);
        statesOf.current[part] = key;
        // a model shown: the messages it missed, once its state is there
        if (key && replayedFor.current !== key) {
            replayedFor.current = key;
            const scope = key.split("|")[0];
            window.setTimeout(() => replayModelRef.current?.(scope), 120);
        }
    };
    const keepPart = <K extends keyof ModelSnapshot>(part: K, value: ModelSnapshot[K]) => {
        const key = statesOf.current[part];
        if (!key) return;
        modelSnapshots.current.set(key, { ...modelSnapshots.current.get(key), [part]: value });
    };
    useEffect(() => keepPart("sensors", currentSensorsState), [currentSensorsState]);
    useEffect(() => keepPart("assets", currentAssetsState), [currentAssetsState]);
    useEffect(() => keepPart("generic", currentGenericObjectsState), [currentGenericObjectsState]);
    useEffect(() => keepPart("fem", currentFemSimulationObjectsState), [currentFemSimulationObjectsState]);
    // a frame of the FEM animation: the same coefficients for every mesh and field (pipelines fem/viewer_animation.go)
    const femStateRef = useRef(currentFemSimulationObjectsState);
    femStateRef.current = currentFemSimulationObjectsState;
    // what the results of a single state were shown with, at their size (scaled: the factor they are drawn with now)
    const femScaled = useRef<{ model?: string; base: Record<string, number[]>[]; mix?: FemMix; factor: number } | null>(null);
    const playFemFrame = useCallback(
        (coefs: number[], time: number) => {
            if (femMixAnimation) {
                const mix = femMixAnimation.mixAt(time);
                setFemParameters((prev) => (prev.notice ? { ...prev, notice: "" } : prev));
                setCurrentFemSimulationObjectsState((prev) => withFemMix(state.femResultData, prev, mix));
                return;
            }
            if (femAnimation?.kind === "scale") {
                const factor = coefs[0];
                const model = state.femResultModel;
                if (!femScaled.current || femScaled.current.factor === 1 || femScaled.current.model !== model) {
                    femScaled.current = {
                        model,
                        base: femStateRef.current.map((obj) => obj.resultFieldModalValues),
                        mix: femStateRef.current[0]?.femMix ?? state.femResultData?.set?.mix,
                        factor,
                    };
                }
                femScaled.current.factor = factor;
                const { base, mix } = femScaled.current;
                if (mix) {
                    setCurrentFemSimulationObjectsState((prev) => withFemMix(state.femResultData, prev, scaledMix(mix, factor)));
                    return;
                }
                setCurrentFemSimulationObjectsState((prev) =>
                    prev.map((obj, i) => ({
                        ...obj,
                        resultFieldModalValues: { ...obj.resultFieldModalValues, ...scaledModalValues(state.femResultData, i, base[i], factor) },
                    })),
                );
                return;
            }
            const fields: string[] = (state.femResultData?.metadata?.resultFields ?? []).map((f: { resultName: string }) => f.resultName);
            setCurrentFemSimulationObjectsState((prev) =>
                prev.map((obj) => ({
                    ...obj,
                    resultFieldModalValues: { ...obj.resultFieldModalValues, ...Object.fromEntries(fields.map((name) => [name, coefs])) },
                })),
            );
        },
        [state.femResultData, state.femResultModel, femAnimation, femMixAnimation],
    );
    // the bar hidden: the results as they were before playing (the last step; a mode at its largest)
    const femPlayed = useRef<{ shown: boolean; animation: FemAnimation | null }>({ shown: false, animation: null });
    useEffect(() => {
        const before = femPlayed.current;
        femPlayed.current = { shown: femAnimationShown, animation: femAnimation };
        if (!before.shown || femAnimationShown || !femAnimation || before.animation !== femAnimation) return;
        const rest = femAnimationRest(femAnimation);
        playFemFrame(femAnimationFrame(femAnimation, rest), rest);
    }, [femAnimationShown, femAnimation, playFemFrame]);

    // Sync initial states with current states when they change
    useEffect(() => {
        if (state.initialSensorsState) syncPart("sensors", state.initialSensorsState, setCurrentSensorsState);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.initialSensorsState]);

    useEffect(() => {
        if (state.initialAssetsState) syncPart("assets", state.initialAssetsState, setCurrentAssetsState);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.initialAssetsState]);

    useEffect(() => {
        if (state.initialGenericObjectsState) syncPart("generic", state.initialGenericObjectsState, setCurrentGenericObjectsState);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.initialGenericObjectsState]);

    useEffect(() => {
        if (state.initialFemSimObjectsState) syncPart("fem", state.initialFemSimObjectsState, setCurrentFemSimulationObjectsState);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.initialFemSimObjectsState]);

    // Valores del simulador como texto comparable: solo sus campos (los del formato del gemelo), en orden fijo
    const simulatorFields = useMemo(
        () => Object.keys(digitalTwinGltfData.digitalTwinSimulationFormat ?? {}).sort(),
        [digitalTwinGltfData.digitalTwinSimulationFormat],
    );
    const simulatorValuesKey = useCallback(
        (values: unknown) => {
            let record = values as Record<string, unknown> | null | undefined;
            if (typeof values === "string") {
                try {
                    record = values ? JSON.parse(values) : null;
                } catch {
                    record = null;
                }
            }
            if (!record || typeof record !== "object") return "";
            return JSON.stringify(simulatorFields.map((field) => record?.[field] ?? null));
        },
        [simulatorFields],
    );
    const lastSimulatorValuesRef = useRef<string | null>(null);
    // The simulator's values are sent by useSimulatorValues (below); without the simulation started, a warning
    useLayoutEffect(() => {
        if (natsClient && opts.digitalTwinSimulatorState !== undefined) {
            if (digitalTwinModelNatsTopic && Object.keys(opts.digitalTwinSimulatorState).length !== 0) {
                if (!state.digitalTwinSimulatorSendData) {
                    // Aviso solo cuando el usuario cambia un valor del simulador sin bloquear la lectura de los
                    // sensores. Se comparan solo los campos del simulador, en un orden fijo: el estado inicial
                    // (último mensaje) puede traer otros campos (timestamp) o en otro orden, y antes el aviso
                    // salía cada vez que se volvía a evaluar este efecto, p. ej. al abrir el panel del asistente.
                    const current = simulatorValuesKey(opts.digitalTwinSimulatorState);
                    const previous = lastSimulatorValuesRef.current;
                    if (
                        previous !== null &&
                        current !== previous &&
                        opts.digitalTwinSimulatorState !== programmaticSimulatorValues.current &&
                        current !== simulatorValuesKey(state.initialDigitalTwinSimulatorState) &&
                        current !== simulatorValuesKey(lastNatsMessageSent) &&
                        !(chatVisible || state.activeViewer !== "3D") &&
                        // (its values may be for the button of an action, which sends them itself)
                        !Object.values(digitalTwinGltfData.digitalTwinSimulationFormat ?? {}).some((p: any) => p?.type === "button" && p.action)
                    ) {
                        toast.warning(
                            "To send these values to the digital twin, start the simulation in the Simulator panel.",
                            { toastId: "simulator-locked-warning" },
                        );
                    }
                }
                lastSimulatorValuesRef.current = simulatorValuesKey(opts.digitalTwinSimulatorState);
            }
        }
    }, [
        natsClient,
        opts.digitalTwinSimulatorState,
        state.digitalTwinSimulatorSendData,
        digitalTwinModelNatsTopic,
        lastNatsMessageSent,
        state.initialDigitalTwinSimulatorState,
        chatVisible,
        state.showDtSimulatorModal,
        state.activeViewer,
    ]);

    // the FEM model drawn (pipelines fem.ShownModel, of the file or of the last live update): it goes with each
    // question, and the AI agent solves it again to answer about what the user sees (model_id "shown")
    const femModelShownRef = useRef<unknown>(null);
    // Lo que contiene el visor, para el AI Agent (en una ref: si cambia no se reenvía la última pregunta)
    const viewerContentsRef = useRef(viewerContents({}));
    // the slides, the frames and the panels (set below, where the slide shown is known)
    const workspaceContextRef = useRef<WorkspaceContext>({});
    viewerContentsRef.current = viewerContents({
        sensorCollectionNames: state.sensorCollectionNames,
        assetCollectionNames: state.assetCollectionNames,
        animatedObjectNames: Object.keys(opts.animatedObjectsVisibilityState ?? {}),
        genericObjectCollectionNames: state.genericObjectCollectionNames,
        femSimObjectCollectionNames: femObjectsListed.names,
        femResultNames: listedResults(state.femResultNames),
        simulationFormat: digitalTwinGltfData.digitalTwinSimulationFormat,
        simulatorState: opts.digitalTwinSimulatorState,
        slideId: digitalTwinGltfData.gltfFile ? digitalTwinGltfData.slideId : undefined,
    });

    // 2. Send chat assistant messages via NATS, on the user's own copy of the sim2llm topic: pipelines takes
    // from it who asks (the "userName" field is only informative) and sends the answer to the user's inbox
    // Solo se envía la pregunta que el usuario acaba de añadir, una vez: no al cargar el historial ni al cambiar
    // de pestaña en el panel del asistente (antes, al abrir y cerrar el chat se volvía a enviar la última pregunta)
    const promptUserName = useLoggedUserLogin();
    const lastSentMessageRef = useRef<unknown>(null);
    const prevChatLengthRef = useRef(chatMessages.length);
    useLayoutEffect(() => {
        const prevLength = prevChatLengthRef.current;
        prevChatLengthRef.current = chatMessages.length;
        if (natsClient && promptUserName) {
            if (digitalTwinModelChatAssistantTopic) {
                const natsSubject = natsUserChatSubject(promptUserName, digitalTwinModelChatAssistantTopic.natsSubject);
                const lastMessage = chatMessages[chatMessages.length - 1];
                const sentAt = lastMessage ? Date.parse(lastMessage.time) : NaN;
                const isNewQuestion =
                    !!lastMessage &&
                    lastMessage !== lastSentMessageRef.current &&
                    chatMessages.length === prevLength + 1 &&
                    (Number.isNaN(sentAt) || Date.now() - sentAt < 60_000);
                // las preguntas de voz transcritas en el pipeline ya las ha enviado él al AI Agent
                if (isNewQuestion && lastMessage.sender === "user" && lastMessage.source !== "pipeline" && !lastMessage.shortcut) {
                    lastSentMessageRef.current = lastMessage;
                    // timeZone: the AI agent writes the times in the user's zone (the
                    // group's when the question comes without it, e.g. from Telegram)
                    // viewer: what the 3D viewer holds, so that the AI agent names it exactly in uiOpts
                    // attachments: only the references of the images (they are in the bucket, chatAttachments.ts)
                    const messageToSend = JSON.stringify({
                        userName: chatMessages[chatMessages.length - 1].userName,
                        message: chatMessages[chatMessages.length - 1].message,
                        timeZone: userTimeZone,
                        // (and where the user is: the slides and frames, the panels, the simulator, the animation)
                        viewer: { ...viewerContentsRef.current, ...workspaceContextRef.current, ...animationContext() },
                        ...(femModelShownRef.current ? { femModel: femModelShownRef.current } : {}),
                        ...(lastMessage.attachments?.length ? { attachments: lastMessage.attachments } : {}),
                    });
                    const h = headers();
                    h.set("Content-Type", "application/json");
                    h.set("Json-Structure", "object");
                    natsClient.publish(natsSubject, sc.encode(messageToSend), { headers: h });
                }
            }
        }
    }, [natsClient, chatMessages, digitalTwinModelChatAssistantTopic, userTimeZone, promptUserName]);

    // Botón Stop del chat: en la copia del usuario del tema sim2llm, como las preguntas (solo para las suyas). El
    // pipeline lo confirma por llm2sim con el campo "stopped"
    const handleStopChat = useCallback(() => {
        if (!natsClient || !promptUserName || !digitalTwinModelChatAssistantTopic) return false;
        const h = headers();
        h.set("Content-Type", "application/json");
        h.set("Json-Structure", "object");
        try {
            natsClient.publish(
                natsUserChatSubject(promptUserName, digitalTwinModelChatAssistantTopic.natsSubject),
                sc.encode(JSON.stringify({ stop: true, message: "" })),
                { headers: h },
            );
        } catch (error) {
            console.error("The question could not be stopped:", error);
            return false;
        }
        return true;
    }, [natsClient, promptUserName, digitalTwinModelChatAssistantTopic]);

    // Pregunta de voz (sensor "Mobile audio", nota de voz de Telegram) transcrita por el pipeline: llega por
    // llm2sim con el campo "transcription" y el pipeline ya la ha enviado al AI Agent, así que aquí solo se
    // muestra, en todos los visores abiertos (la respuesta del AI Agent también les llega a todos). Antes la
    // enviaba cada visor y, con el gemelo abierto en dos pestañas o dispositivos, el AI Agent contestaba dos
    // veces. El chat se abre solo en el visor de quien la hizo. La suscripción NATS conserva el primer
    // manejador, por eso el usuario se lee de una ref.
    // Abre el panel del asistente en la pestaña del chat (en una ref: la suscripción NATS conserva el primer manejador)
    const openChatTabRef = useRef<() => void>(() => {});
    openChatTabRef.current = () => {
        if (!chatEnabled) return;
        if (state.activeViewer !== "3D" && !showOnlyPipelineViewer) return;
        // in the pipeline view the assistant panel takes the place of the logs (both dock on the right)
        const inPipeline = state.activeViewer === "pipeline";
        setState((prev) =>
            prev.isAssistantPanelOpen && prev.isChatAssistantOpen && !(inPipeline && prev.isPipelineLogsOpen)
                ? prev
                : {
                      ...prev,
                      isAssistantPanelOpen: true,
                      isChatAssistantOpen: true,
                      isPipelineLogsOpen: inPipeline ? false : prev.isPipelineLogsOpen,
                  },
        );
    };
    const loggedUserName = useLoggedUserLogin();
    const loggedUserNameRef = useRef(loggedUserName);
    loggedUserNameRef.current = loggedUserName;
    // Background mode of the chat (ChatAssitant/backgroundListening.ts): Vosk listens for "asistente" here, with
    // the chat closed too; a shortcut said after it is done at once and written in the chat (not sent to the agent)
    useBackgroundListening({
        enabled: chatEnabled,
        chatLanguage: digitalTwinSelected?.chatAssistantLanguage,
        canTranscribeAudio: !!chatVoiceService,
        openChat: () => openChatTabRef.current(),
        onShortcut: (said, shortcut) => {
            const now = new Date().toISOString();
            setChatMessages((prev) => [
                ...prev,
                { userName: loggedUserNameRef.current, message: said, sender: "user", time: now, mcpToolCalls: [], shortcut: true },
                { userName: "Assistant", message: `⚡ ${shortcut.label}`, sender: "system", time: now, mcpToolCalls: [], shortcut: true },
            ]);
        },
        onError: (message) => toast.warn(message),
    });
    const backgroundStatus = useBackgroundListeningStore((s) => s.status);
    const backgroundOn = useBackgroundListeningStore((s) => s.on);
    const setBackgroundOn = useBackgroundListeningStore((s) => s.setOn);
    // the background mode ends with the viewer
    useEffect(() => () => useBackgroundListeningStore.getState().setOn(false), []);
    const handleChatNatsMessage = useCallback(
        (newMessage: LlmMessage) => {
            if (newMessage.sender !== "user") {
                handleUpdateChatAssistantMessages(newMessage);
                // sin el chat a la vista: punto en la pestaña del chat y aviso con un botón para abrirlo
                if (newMessage.sender === "assistant" && !newMessage.stopped && !chatVisibleRef.current && (newMessage.message ?? "").trim()) {
                    setChatUnread(true);
                    toast.info(
                        ({ closeToast }) => (
                            <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                                <span>OSI has answered in the chat</span>
                                <button
                                    type="button"
                                    style={{
                                        marginLeft: "auto",
                                        padding: "4px 10px",
                                        border: 0,
                                        borderRadius: 6,
                                        background: "#3d82f0",
                                        color: "#fff",
                                        cursor: "pointer",
                                        font: "500 12px Roboto, Arial, sans-serif",
                                    }}
                                    onClick={() => {
                                        openChatTabRef.current();
                                        closeToast?.();
                                    }}
                                >
                                    Open chat
                                </button>
                            </span>
                        ),
                        { toastId: "chat-answer-unread", autoClose: 6000 },
                    );
                }
                return;
            }
            const text = (newMessage.message ?? "").trim();
            // una foto enviada a Telegram puede venir sin texto
            if (text === "" && !newMessage.attachments?.length) return;
            const author = newMessage.userName || loggedUserNameRef.current;
            setChatMessages((prev) => [
                ...prev,
                {
                    userName: author,
                    message: text,
                    sender: "user",
                    time: new Date().toISOString(),
                    mcpToolCalls: [],
                    source: "pipeline",
                    // canal por el que llegó (móvil, Telegram)
                    ...(newMessage.via ? { via: newMessage.via } : {}),
                    ...(newMessage.attachments?.length ? { attachments: newMessage.attachments } : {}),
                },
            ]);
            if (author === loggedUserNameRef.current) openChatTabRef.current();
        },
        [handleUpdateChatAssistantMessages, setChatMessages, setState],
    );

    // the pipeline logs (dtmlog) only for the editors and administrators of the group (README, "Permissions";
    // auth_callout denies them to a Viewer)
    const canSeePipelineLogs =
        !!digitalTwinSelected &&
        groupAccess !== undefined && // (a role may not have them, and NATS would refuse the subscription)
        managesTwin &&
        reachesAll(viewerRole, "see");
    // the slide of the model shown: the messages of other slides do not move it
    const modelSlideRef = useRef<string | undefined>(undefined);
    modelSlideRef.current = digitalTwinGltfData.gltfFile ? digitalTwinGltfData.slideId : undefined;
    // the models that the pipeline saved in the slides while the viewer is open: their versions, by scope
    const [newModels, setNewModels] = useState<Record<string, string>>({});
    const [newModelLoading, setNewModelLoading] = useState(false);
    const newModelLoadingRef = useRef(false);
    const [failedModels, setFailedModels] = useState<Record<string, string>>({});
    const onNewSlideModel = useCallback(
        ({ slide, version, fem, removed, scene }: NewSlideModel, update: any) => {
            // a FEM model that the pipeline removed, or the scene: the slide is loaded again without it
            if (removed) {
                setNewModels((prev) => ({ ...prev, [slide]: scene ? REMOVED_SCENE : removedModelMark(fem) }));
                return;
            }
            // the same structure with other data: the model shown changes, and it is not loaded (only the main FEM model
            // of the slide is changed so: the others are loaded again)
            if (
                update &&
                slide === femScopeRef.current &&
                fem === mainFemRef.current &&
                !newModelLoadingRef.current &&
                fitsModel(femBaseRef.current, update)
            ) {
                onFemModelUpdate(update);
                setNewModels((prev) => Object.fromEntries(Object.entries(prev).filter(([s]) => s !== slide)));
            } else setNewModels((prev) => ({ ...prev, [slide]: version }));
        },
        [onFemModelUpdate],
    );
    useEffect(() => {
        setNewModels({});
        setFailedModels({});
    }, [dtUid]);
    const showNewModel = async (scope: string) => {
        const version = newModels[scope];
        newModelLoadingRef.current = true;
        setNewModelLoading(true);
        // what came for the model left is not for this one
        femUpdates.current.delete(scope);
        const shown = (await onShowNewModel?.(scope, version === REMOVED_SCENE)) ?? false;
        newModelLoadingRef.current = false;
        setNewModelLoading(false);
        if (!shown) setFailedModels((prev) => ({ ...prev, [scope]: version }));
        // (not a newer one that came meanwhile)
        if (shown) setNewModels((prev) => (prev[scope] === version ? Object.fromEntries(Object.entries(prev).filter(([s]) => s !== scope)) : prev));
    };
    useNatsSubscription(
        natsClient,
        digitalTwinGltfData?.natsSubjectsData
            ?.filter((subject) => canSeePipelineLogs || subject.topicRef !== "dtmlog")
            .map((subject) => subject.natsSubject)
            .filter(filterNatsSubject) || [],
        digitalTwinGltfData?.natsSubjectsData || [],
        digitalTwinGltfData?.topicIdBySensorRef || {},
        currentSensorsState,
        currentAssetsState,
        currentGenericObjectsState,
        currentFemSimulationObjectsState,
        state.digitalTwinSimulatorSendData,
        state.sensorObjects,
        state.assetObjects,
        state.genericObjects,
        state.femSimulationObjects,
        setCurrentAssetsState,
        setCurrentSensorsState,
        setCurrentGenericObjectsState,
        setCurrentFemSimulationObjectsState,
        state.femResultData,
        (date) => setState((prev) => ({ ...prev, femResFilesLastUpdate: date })),
        digitalTwinGltfData?.isGroupDTDemo || false,
        (digitalTwinState) =>
            setState((prev) => ({
                ...prev,
                digitalTwinState: resolveSetStateAction(digitalTwinState, prev.digitalTwinState),
            })),
        handleImageUrlChange,
        handleChatNatsMessage,
        handleUpdateLogMessages,
        handlePipelineStatusChange,
        handlePipelineLeaderReplicaIndexChange,
        handleSetChatMessages,
        loggedUserName,
        modelSlideRef,
        replayModelRef,
        onNewSlideModel,
        onFemModelUpdate,
        onFemHistory,
        onFemParameters,
    );

    const pipelineTabs = usePipelineTabs(digitalTwinSelected, natsClient, digitalTwinGltfData.natsSubjectsData);
    const { pipeline, setPipeline, active: activeTab, allNodes: allPipelineNodes, show: showPipelineTab } = pipelineTabs;
    useEffect(() => {
        handlers.handlePipelineUiChanged(pipelineTabs.changed);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pipelineTabs.changed]);

    // where a twin opens: decided once for each twin opened (later changes of its layout do not move the user)
    const openedViewerFor = useRef<string | null>(null);
    useEffect(() => {
        if (!digitalTwinSelected) return;
        const key = `${digitalTwinSelected.id}:${dtScope}`;
        if (openedViewerFor.current === key) return;
        const viewer = openingViewer({
            systemMonitoring,
            scope: dtScope,
            hasModels: twinHasModels,
            hasImage: viewerHasImage,
            layoutLoaded: savedLayoutLoaded,
            hasSlides: twinHasSlides,
        });
        if (viewer === "wait") return;
        if (viewer) handlers.handleSetActiveViewer(viewer);
        openedViewerFor.current = key;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [digitalTwinSelected, systemMonitoring, dtScope, savedLayoutLoaded, twinHasSlides]);

    // El editor de pipelines (Flow) registra aquí la función que coloca con el ratón los nodos importados
    const pipelineImportRef = useRef<((nodes: any[], edges: any[]) => void) | null>(null);

    // Pipeline logs: only in the pipeline view, docked on the right (width kept while the app is open)
    const logsShown =
        !!digitalTwinSelected && canSeePipelineLogs && state.isPipelineLogsOpen && state.activeViewer === "pipeline";

    // The Viewer page: panels on a grid (Workspace/), below the top bar (it wraps on narrow pages) and left of
    // the assistant panel. The layout: the user's temporary one, else the group's (admin_api), else automatic.
    const [topBarHeight, setTopBarHeight] = useState(52);
    const viewerRightInset = assistantPanelShown ? assistantPanelWidth + 2 * VIEWER_GAP : VIEWER_GAP;
    const panelsTop = VIEWER_GAP + Math.round(topBarHeight) + VIEWER_GAP;
    const inViewer = state.activeViewer === "3D";
    // A low screen (a phone held sideways): the bars above the panels would leave them no room, so the viewer
    // is made taller than the screen and the page scrolls. Its height lets the panels fill the whole visible area
    // once the bars have scrolled out of sight.
    const lowScreen = useMediaQuery(`(max-height: ${VIEWER_LOW_SCREEN_BELOW - 1}px)`);
    const [scrollMinHeight, setScrollMinHeight] = useState<number | undefined>(undefined);
    useEffect(() => {
        const page = canvasContainerRef.current?.parentElement;
        if (!lowScreen || !inViewer || !page) {
            setScrollMinHeight(undefined);
            return;
        }
        const update = () => setScrollMinHeight(Math.round(page.clientHeight + panelsTop - VIEWER_GAP));
        update();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(update);
        observer.observe(page);
        return () => observer.disconnect();
    }, [lowScreen, inViewer, panelsTop, canvasContainerRef]);
    const [draftLayout, setDraftLayout] = useState<WorkspaceLayout | null>(null);
    const [layoutSaving, setLayoutSaving] = useState(false);
    // a viewer configuration file being loaded (its dialog), and the lighting it brought while the layout is
    // edited: "Save for the group" saves it for the twin, Cancel puts back the one before
    // a configuration file being loaded: a .zip also brings images (and the twin's own, to tell which it replaces)
    const [configLoad, setConfigLoad] = useState<{
        fileName: string;
        result: ParsedViewerConfig | { error: string };
        images?: PackageImage[];
        ignored?: string[];
        twinImages?: string[] | null;
    } | null>(null);
    // the images of a .zip loaded and not saved yet: the Picture panels show them; saving uploads them
    const [pendingImages, setPendingImages] = useState<PackageImage[] | null>(null);
    const [configLighting, setConfigLighting] = useState<{ before: LightingOptions } | null>(null);
    const [workspacePhone, setWorkspacePhone] = useState(false);
    // the editors and administrators of the group (README, "Permissions") save the layout for the whole group, act on
    // the alarms and requests and edit the pipeline; the viewers change the layout only for themselves
    const canSaveLayout = isTwinEditor;
    const layoutAuth = useMemo(
        () => ({ accessToken, refreshToken, authDispatch }),
        [accessToken, refreshToken, authDispatch],
    );
    // adjuntos del chat: si el grupo los permite se pueden enviar imágenes; las de los mensajes se ven siempre
    const [chatAttachmentService, setChatAttachmentService] = useState<ChatAttachmentService | null>(null);
    const chatAttachmentsGroupId = digitalTwinSelected?.groupId;
    const chatAttachmentsDtId = digitalTwinSelected?.id;
    useEffect(() => {
        setChatAttachmentService(null);
        if (!chatEnabled || chatAttachmentsGroupId === undefined || chatAttachmentsDtId === undefined) return;
        let cancelled = false;
        fetchChatAttachmentsConfig(chatAttachmentsGroupId, chatAttachmentsDtId, layoutAuth).then((config) => {
            if (cancelled || !config) return;
            setChatAttachmentService(
                makeChatAttachmentService(chatAttachmentsGroupId, chatAttachmentsDtId, config, layoutAuth),
            );
        });
        return () => {
            cancelled = true;
        };
    }, [chatEnabled, chatAttachmentsGroupId, chatAttachmentsDtId, layoutAuth]);
    useEffect(() => {
        if (!digitalTwinSelected) return;
        let cancelled = false;
        setSavedLayoutLoaded(false);
        setViewAs(null);
        fetchViewerLayout(digitalTwinSelected.groupId, digitalTwinSelected.id, layoutAuth).then((saved) => {
            if (cancelled) return;
            setSavedLayout(saved);
            setSavedLayoutLoaded(true);
        });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [digitalTwinSelected?.id]);
    const accessGroupId = digitalTwinSelected?.groupId;
    useEffect(() => {
        setGroupAccess(undefined);
        if (accessGroupId === undefined) return;
        let cancelled = false;
        readGroupAccess(accessGroupId, layoutAuth).then(
            (access) => !cancelled && setGroupAccess(access),
            () => !cancelled && setGroupAccess(null),
        );
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [accessGroupId]);
    // An administrator changed the roles or the folders: what the user may do here changes at once, and NATS gives its new
    // permissions in another connection. (The message says that something of the graph changed, not what.)
    const accessGroupUid = dtGroup?.groupUid;
    useEffect(() => {
        if (!natsClient || !accessGroupUid || accessGroupId === undefined || !groupAccess || groupAccess.role === "Admin") return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const readAgain = () => {
            timer = null;
            readGroupAccess(accessGroupId, layoutAuth).then(
                (access) => {
                    if (stopped || JSON.stringify(access) === JSON.stringify(groupAccess)) return;
                    setGroupAccess(access);
                    refreshDigitalTwins();
                    void reconnectNats();
                },
                () => undefined,
            );
        };
        const sub = natsClient.subscribe(`assetgraph.Group_${accessGroupUid}`);
        (async () => {
            // (not all the browsers at once)
            for await (const _msg of sub) timer ??= setTimeout(readAgain, 1000 + Math.random() * 2000);
        })().catch(() => undefined);
        return () => {
            stopped = true;
            if (timer !== null) clearTimeout(timer);
            sub.unsubscribe();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [natsClient, accessGroupUid, accessGroupId, groupAccess]);
    // Looking through another role, and back (null). The layout of the role comes first, and both change at once: the one
    // of a role lacks slides, and must never be the one that is edited and saved
    const localLayoutBefore = useRef<WorkspaceLayout | null>(null);
    const shownTwinRef = useRef(digitalTwinSelected?.id);
    shownTwinRef.current = digitalTwinSelected?.id;
    const changeViewAs = async (role: ViewAsRole | null) => {
        if (!digitalTwinSelected || editingLayout) return;
        const { groupId, id } = digitalTwinSelected;
        if (role?.id && role.permissions?.byFolders) {
            const { name } = role;
            try {
                role = roleInTwin(role, await readRoleReach(groupId, role.id, layoutAuth), id);
            } catch {
                toast.error("The folders of the role could not be read: try again");
                return;
            }
            if (!role) {
                toast.info(`The role ${name} does not see this digital twin: its folder is hidden for it`);
                return;
            }
        }
        const layout = await fetchViewerLayout(groupId, id, layoutAuth, role?.id);
        if (shownTwinRef.current !== id) return;
        if (!layout) {
            toast.error("The layout could not be read: try again");
            return;
        }
        if (!viewAs) localLayoutBefore.current = localLayout;
        setSavedLayout(layout);
        setLocalLayout(role ? null : localLayoutBefore.current);
        setViewAs(role);
        if (role) handlers.handleSetActiveViewer("3D");
    };
    useEffect(() => {
        if (state.activeViewer === "fem" && !viewerRole.femModels) handlers.handleSetActiveViewer("3D");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.activeViewer, viewerRole.femModels]);
    // the tabs of the pipeline that the role of who looks sees, and the one of them that is shown
    const seenPipeline = useMemo(() => {
        const tabs = pipeline.tabs.filter((tab) => viewerRole.tabs[tab.class] !== "hidden");
        return { ...pipeline, tabs, active: tabs.some((tab) => tab.tabUid === pipeline.active) ? pipeline.active : tabs[0]?.tabUid ?? "" };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pipeline, viewerRole.tabs.View, viewerRole.tabs.Operate]);
    const noTabShown = seenPipeline.active !== activeTab.tabUid;
    useEffect(() => {
        if (noTabShown && seenPipeline.active) showPipelineTab(seenPipeline.active);
    }, [noTabShown, seenPipeline.active, showPipelineTab]);
    const seesPipeline = canSaveLayout && seesSomeTab(viewerRole);
    useEffect(() => {
        if (state.activeViewer === "pipeline" && managesTwin && viewerAvailable && !seesPipeline) handlers.handleSetActiveViewer("3D");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.activeViewer, managesTwin, viewerAvailable, seesPipeline]);
    const runsPipeline = reaches(viewerRole, "View", "run") || reaches(viewerRole, "Operate", "run");
    const workspaceContext = useMemo(
        () => ({
            // the automatic layout shows a 3D model only when the twin has one; a 3D Model panel can be added to any
            // slide of an asset's twin (empty, its editors load the slide's model in it)
            hasModel: dtScope === "asset" && twinHasModels,
            modelPanels: dtScope === "asset" && (twinHasModels || canSaveLayout),
            hasCamera: viewerHasImage,
            controlRoom: dtScope === "group",
            organization: dtScope === "organization",
            systemMonitoring,
            // the simulator floats over the automatic layout, and over the layouts saved before simulator panels
            hasSimulator: dtScope === "asset" && Object.keys(digitalTwinGltfData.digitalTwinSimulationFormat ?? {}).length > 0,
        }),
        [twinHasModels, canSaveLayout, viewerHasImage, dtScope, systemMonitoring, digitalTwinGltfData.digitalTwinSimulationFormat],
    );
    const { layout: shownLayout, origin: layoutOrigin } = useMemo(
        () => effectiveWorkspaceLayout(localLayout, savedLayout?.layout, workspaceContext),
        [localLayout, savedLayout, workspaceContext],
    );
    const editingLayout = draftLayout !== null;
    const workspaceLayout = draftLayout ?? shownLayout;
    const currentSlide = currentSlideOf(workspaceLayout, slideId, hiddenSlides);
    // the frame of the canvas whose step is shown (SlideCanvas): each frame can have its own 3D model and simulator
    const [canvasFrame, setCanvasFrame] = useState<{ slide: string; frame: string | null } | null>(null);
    const shownFrame = currentSlide.canvas && canvasFrame?.slide === currentSlide.id ? canvasFrame.frame : null;
    // the scope shown: the slide, or the frame of its canvas (the live values of its panels, the charts' live series)
    const shownScope = scopeOf(currentSlide.id, shownFrame);
    const shownScopeRef = useRef(shownScope);
    shownScopeRef.current = shownScope;
    // the 3D model shown is that of the slide shown, or of the frame of its canvas shown (DigitalTwin3DViewer loads
    // it: its scope); a slide (a frame) without a 3D Model panel keeps the last one
    const modelPanelInUse = panelInUse(currentSlide, "model", shownFrame);
    const modelScopeInUse = modelPanelInUse ? panelScope(currentSlide.id, modelPanelInUse) : null;
    // the simulator in use: its values carry its scope ("$slide"), and the answers with it go to that scope
    const simulatorPanelInUse = panelInUse(currentSlide, "simulator", shownFrame);
    const simulatorScope = simulatorPanelInUse ? panelScope(currentSlide.id, simulatorPanelInUse) : currentSlide.id;
    // the simulator of the slide shown, with its own format or the twin's (DigitalTwin3DViewer gives it as the
    // twin's data's format: the sliders, the values sent and what the AI agent is told follow it)
    const slideSimulatorFormat = simulatorPanelInUse?.format ?? null;
    const simulatorFormat = slideSimulatorFormat ?? digitalTwinGltfData.twinSimulationFormat ?? digitalTwinGltfData.digitalTwinSimulationFormat ?? {};
    const setSimulatorValues = useCallback(
        (digitalTwinSimulatorState: Record<string, number | string>) => {
            programmaticSimulatorValues.current = digitalTwinSimulatorState;
            setOpts((prev) => ({ ...prev, digitalTwinSimulatorState }));
        },
        [setOpts],
    );
    // Each person simulates for itself, and sees its own results; an editor can choose that everybody sees it. A Viewer
    // reaches only the View tabs of the pipeline
    const [simulationShared, setSimulationShared] = useState(false);
    const isShared = simulationShared && canSaveLayout;
    const canSimulate = viewerRole.simulators && (canSaveLayout || simulatorHasViewTab(digitalTwinSelected?.pipelineFileData));
    const simulatesForItself = state.digitalTwinSimulatorSendData && !isShared;
    // (before useSimulatorValues, which sends the first message)
    useLayoutEffect(() => {
        if (!simulatesForItself) return;
        ownSimulation.start();
        return () => ownSimulation.stop();
    }, [simulatesForItself, dtUid]);
    const changeSimulationShared = (shared: boolean) => {
        setSimulationShared(shared);
        setLastNatsMessageSent(""); // (the values go again, now to the others)
    };
    const sendSimulatorMessage = (message: string) => {
        if (!isShared) {
            if (natsClient && promptUserName && digitalTwinModelNatsTopic) {
                ownSimulation.send(natsClient, promptUserName, digitalTwinModelNatsTopic.natsSubject, message);
            }
            return;
        }
        const h = headers();
        h.set("Content-Type", "application/json");
        h.set("Json-Structure", "object");
        natsClient?.publish(digitalTwinModelNatsTopic?.natsSubject ?? "", sc.encode(message), { headers: h });
    };
    // The buttons that launch the actions of the pipeline. Their results are seen by who launches them, or by everybody as
    // the simulator says
    const twinPipelineFile = digitalTwinSelected?.pipelineFileData;
    const twinActions = useMemo(() => actionsOfPipeline(twinPipelineFile), [twinPipelineFile]);
    const [showActionRuns, setShowActionRuns] = useState(false);
    const actionSubject = digitalTwinGltfData?.natsSubjectsData?.find((subject) => subject.topicRef === ACTION_TOPIC_REF)?.natsSubject ?? "";
    const [actionClient, setActionClient] = useState<ActionClient | null>(null);
    useEffect(() => {
        if (!natsClient || !promptUserName || !actionSubject) return;
        const client = createActionClient(natsClient, promptUserName, actionSubject);
        setActionClient(client);
        return () => {
            client.close();
            setActionClient(null);
        };
    }, [natsClient, promptUserName, actionSubject]);
    useEffect(() => () => ownSimulation.stop(), [dtUid]);
    const actionContextOf = (panel: WorkspacePanel): ActionContextValue => ({
        client: actionClient,
        slide: panelScope(currentSlide.id, panel),
        prepare: () => {
            if (isShared) return undefined;
            ownSimulation.act();
            return ownSimulation.window;
        },
        refusal: viewAs ? (action, minRole) => actionRefusal(viewAs, action, minRole) : undefined,
    });
    // The cards of what the AI agent wants to launch: the answer goes as the questions of the chat, on the user's own copy of
    // its topic, which says who it is
    const chatSubject = digitalTwinModelChatAssistantTopic?.natsSubject ?? "";
    const prepareAction = actionContextOf({} as WorkspacePanel).prepare;
    const prepareActionRef = useRef(prepareAction);
    prepareActionRef.current = prepareAction;
    const slidesRef = useRef(workspaceLayout.slides);
    slidesRef.current = workspaceLayout.slides;
    // what the agent proposes to change is opened here, as a draft of the user
    const openDraftRef = useRef<(card: ChatConfirmation) => Promise<void>>(async () => {});
    const proposedChangesRef = useRef<(tab: TabProposal) => TabChange[] | string>(() => []);
    const drafts = useMemo(
        () =>
            canSaveLayout
                ? { open: (card: ChatConfirmation) => openDraftRef.current(card), tabChanges: (tab: TabProposal) => proposedChangesRef.current(tab) }
                : null,
        [canSaveLayout],
    );
    const chatConfirmationService = useMemo(
        (): ConfirmationService | null =>
            natsClient && promptUserName && chatSubject
                ? createConfirmationService(
                      natsClient,
                      promptUserName,
                      chatSubject,
                      actionClient,
                      () => prepareActionRef.current?.(),
                      (slide) => slidesRef.current.find((s) => s.id === slide.split(":")[0])?.title ?? "",
                      drafts,
                  )
                : null,
        [natsClient, promptUserName, chatSubject, actionClient, drafts],
    );
    const { press: pressSimulatorButton } = useSimulatorValues({
        scope: simulatorScope,
        format: simulatorFormat,
        sceneFormat: digitalTwinGltfData.digitalTwinSimulationFormat ?? {},
        values: opts.digitalTwinSimulatorState,
        setValues: setSimulatorValues,
        initial: state.initialDigitalTwinSimulatorState,
        initialFormatKey: initialSimulatorFormatKey,
        send: natsClient && digitalTwinModelNatsTopic && canSimulate && state.digitalTwinSimulatorSendData ? sendSimulatorMessage : null,
        lastSent: lastNatsMessageSent,
        setLastSent: setLastNatsMessageSent,
        stop: handlers.handleStopSimulator,
    });
    const slideSimulatorFormatKey = slideSimulatorFormat ? JSON.stringify(slideSimulatorFormat) : "";
    useEffect(() => {
        onSlideSimulatorFormat?.(slideSimulatorFormat);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onSlideSimulatorFormat, slideSimulatorFormatKey]);
    useEffect(() => {
        onShownSlide?.(modelScopeInUse);
    }, [onShownSlide, modelScopeInUse]);
    // the scene is loaded when some slide shows the model
    const layoutHasModel = workspaceLayout.slides.some((slide) => slide.panels.some((panel) => panel.type === "model"));
    // where the results of a FEM model can be shown
    const modelSlides = useMemo(
        () =>
            workspaceLayout.slides.flatMap((slide, i) =>
                slide.panels
                    .filter((panel) => panel.type === "model")
                    .map((panel) => ({ scope: panelScope(slide.id, panel), title: `${i + 1}. ${slide.title || slide.id}${panel.frame ? ` (${panel.frame})` : ""}` })),
            ),
        [workspaceLayout],
    );
    const goToSlide = useCallback((id: string) => {
        setSlideId(id);
        setMaximizedPanel(null);
        setCanvasStartAtEnd(false);
    }, []);
    // a canvas reached going back (from the next slide) shows its last step, as a presentation
    const [canvasStartAtEnd, setCanvasStartAtEnd] = useState(false);
    // all the slides as thumbnails (search, order)
    const [slidesOverview, setSlidesOverview] = useState(false);
    // the topics an Image panel can show, and those that have sent images
    const [liveImageSources, setLiveImageSources] = useState<string[]>([]);
    useEffect(() => frameStore.subscribeSources(setLiveImageSources), [frameStore]);
    const imageSources = useMemo(() => {
        const refs = (digitalTwinGltfData?.natsSubjectsData ?? [])
            .filter((data) => data.natsSubject && isImageTopicRef(data.topicRef))
            .map((data) => data.topicRef);
        return imageSourceOptions(refs, liveImageSources);
    }, [digitalTwinGltfData?.natsSubjectsData, liveImageSources]);
    // the device topics shown by some Image panel: the viewer listens to them only then
    const shownDeviceImages = useMemo(() => deviceImageSources(workspaceLayout), [workspaceLayout]);
    useDeviceImages(natsClient, digitalTwinGltfData?.natsSubjectsData ?? [], shownDeviceImages, handleImageUrlChange);

    // the fields of the asset's sensors a chart panel can show, and how it reads them
    const chartOptions = useMemo(
        () => chartSeriesOptions(sensorsTable as any, digitalTwinSelected?.assetId),
        [sensorsTable, digitalTwinSelected?.assetId],
    );
    const historyApi = useMemo(() => historyPanelApi(layoutAuth), [layoutAuth]);
    const loadAssetState = useMemo(() => assetStateApi(layoutAuth), [layoutAuth]);
    const loadControlRoom = useMemo(() => controlRoomApi(layoutAuth), [layoutAuth]);
    const loadControlRoomLogs = useMemo(() => controlRoomLogsApi(layoutAuth), [layoutAuth]);
    const loadOrgOverview = useMemo(() => orgOverviewApi(layoutAuth), [layoutAuth]);
    const loadSystemMetrics = useMemo(() => systemMetricsApi(layoutAuth), [layoutAuth]);
    // the subjects of a control room (states, pipelines' status and logs), with the JSON of each message
    const controlRoomLive = useMemo(() => {
        if (!natsClient || !dtGroup?.groupUid) return undefined;
        const listen = (subject: string, onMessage: (data: unknown) => void) => {
            const sub = natsClient.subscribe(subject);
            (async () => {
                for await (const msg of sub) {
                    let data: unknown = null;
                    try {
                        data = JSON.parse(new TextDecoder().decode(msg.data));
                    } catch {
                        // not JSON
                    }
                    onMessage(data);
                }
            })().catch(() => undefined);
            return () => sub.unsubscribe();
        };
        return { groupUid: dtGroup.groupUid, listen };
    }, [natsClient, dtGroup?.groupUid]);
    // the changes of the asset's state that pipelines tells (NATS): the Asset state panel reads it at once
    const assetStateLive = useMemo(() => {
        if (!natsClient || !dtGroup?.groupUid) return undefined;
        const watch = (subject: string, onMessage: () => void) => {
            const sub = natsClient.subscribe(subject);
            (async () => {
                for await (const _msg of sub) onMessage();
            })().catch(() => undefined);
            return () => sub.unsubscribe();
        };
        return { groupUid: dtGroup.groupUid, watch };
    }, [natsClient, dtGroup?.groupUid]);
    // the group's administrators manage the alarms and requests from their panels, by the pipeline (as the
    // Alarms and Approvals pages: on the twin's approval subject, as the user)
    const historyActions = useMemo<HistoryActions | undefined>(() => {
        const subject = approvalSubject(digitalTwinGltfData?.natsSubjectsData);
        if (!canSaveLayout || !natsClient || !subject || !loggedUserName) return undefined;
        const run = async (what: () => Promise<void>, describe: (e: unknown) => string) => {
            try {
                await what();
            } catch (e) {
                throw new Error(describe(e));
            }
        };
        return {
            acknowledge: (nodeUid, key) => run(() => acknowledgeAlarms(natsClient, loggedUserName, subject, nodeUid, key), describeAlarmError),
            shelve: (nodeUid, key, minutes) => run(() => shelveAlarms(natsClient, loggedUserName, subject, nodeUid, minutes, key), describeAlarmError),
            reset: (nodeUid, key) => run(() => resetAlarms(natsClient, loggedUserName, subject, nodeUid, key), describeAlarmError),
            decide: (nodeUid, requestId, approve, comment) =>
                run(() => decideApprovalRequest(natsClient, loggedUserName, subject, nodeUid, requestId, approve, comment), describeApprovalError),
        };
    }, [canSaveLayout, natsClient, loggedUserName, digitalTwinGltfData?.natsSubjectsData]);
    // the viewer configuration (.json): the layout shown (the one being edited, if any) and the lighting shown
    // with the images of its Picture panels, a .zip
    const configImageNames = useMemo(() => layoutImageNames(workspaceLayout), [workspaceLayout]);
    // the viewer configuration as a file: a .json, or a .zip with the images of its Picture panels
    const buildConfigFile = async (): Promise<DataFile> => {
        const now = new Date();
        const config = buildViewerConfig({
            layout: workspaceLayout,
            lighting: lightingOf(opts),
            digitalTwinUid: digitalTwinSelected?.digitalTwinUid,
            description: digitalTwinSelected?.description,
            now,
        });
        const fileName = viewerConfigFileName(digitalTwinSelected?.digitalTwinUid, now);
        if (configImageNames.length === 0 || !digitalTwinSelected) {
            return { name: fileName, data: new Blob([viewerConfigText(config)], { type: "application/json" }) };
        }
        const images: PackageImage[] = [];
        const missing: string[] = [];
        for (const name of configImageNames) {
            const data = await viewerImageBytes(digitalTwinSelected.groupId, digitalTwinSelected.id, name, layoutAuth);
            if (data) images.push({ fileName: name, data });
            else missing.push(name);
        }
        if (missing.length > 0) toast.warning(`Images not found, left out of the zip: ${missing.join(", ")}`);
        const zip = buildViewerPackage("viewer_config.json", viewerConfigText(config), images);
        return { name: fileName.replace(/\.json$/i, "") + ".zip", data: new Blob([zip as BlobPart], { type: "application/zip" }) };
    };
    const downloadConfig = async () => {
        const file = await buildConfigFile();
        downloadBlob(file.data, file.name);
    };

    // ---------------------------------------------------------------------------------------------------------
    // Viewer data (viewerData.ts): load the .zip of all of it (or loose parts), download it all or a part
    const viewerDataInputRef = useRef<HTMLInputElement>(null);
    const [viewerDataLoad, setViewerDataLoad] = useState<{ set: ViewerDataSet; source: string } | null>(null);
    const [viewerDataStates, setViewerDataStates] = useState<ItemState[] | null>(null);
    const [viewerDataBusy, setViewerDataBusy] = useState<string | null>(null);
    const [femCount, setFemCount] = useState<number | null>(null);
    const twinRef = digitalTwinSelected ? { groupId: digitalTwinSelected.groupId, digitalTwinId: digitalTwinSelected.id } : null;
    // the canvases of the slides (canvas/): the scene of the slide shown is read when it has one
    const slideCanvases = useSlideCanvases(twinRef, layoutAuth, currentSlide.canvas ? currentSlide.id : null);
    // drawing on the canvas (the panels let it be drawn under them), while the layout is edited
    const [canvasEditing, setCanvasEditing] = useState(false);
    // presenter mode of the slides' canvases (presenterMode.ts): off by default, not saved; whether the right button
    // pans the 3D model in it (or zooms)
    const [presenterMode, setPresenterMode] = useState(false);
    const [presenterPan, setPresenterPan] = useState(false);
    useEffect(() => {
        if (!editingLayout || !currentSlide.canvas) setCanvasEditing(false);
    }, [editingLayout, currentSlide.canvas]);
    const currentCanvas = currentSlide.canvas ? slideCanvases.entryOf(currentSlide.id) : undefined;
    // the topics of the live values of the canvas shown
    const canvasTopics = useMemo(() => (currentCanvas?.scene ? sceneTopics(currentCanvas.scene.elements) : []), [currentCanvas?.scene]);
    // the slides one step before or after (the slide bar, the canvas past its last step)
    const stepSlideBy = (delta: number) => {
        goToSlide(stepSlide(workspaceLayout, currentSlide.id, delta, hiddenSlides));
        if (delta < 0) setCanvasStartAtEnd(true);
    };
    // the frames of the canvas shown (SlideCanvas), and the frame the AI agent asked to go to (once its slide is shown)
    const [canvasFrames, setCanvasFrames] = useState<{ slide: string; frames: StepItem[] } | null>(null);
    const [frameRequest, setFrameRequest] = useState<{ slide: string; ref: StepRef; key: number } | null>(null);
    const shownSlides = visibleSlides(workspaceLayout, hiddenSlides);
    const shownFrames = currentSlide.canvas && canvasFrames?.slide === currentSlide.id ? canvasFrames.frames : [];
    const simulating = state.lockReadingButtomLabel === BUTTON_LABELS.UNLOCK_READ_MEASUREMENTS;
    // the panels in sight: those of the slide, or of the frame of its canvas shown
    const panelsInSight = currentSlide.canvas && shownFrame ? currentSlide.panels.filter((panel) => panel.frame === shownFrame) : currentSlide.panels;
    // what is in full screen (ViewerWorkspace): a panel's id or "slide"; and the full screen asked by the AI agent
    const [fullscreenShown, setFullscreenShown] = useState<string | null>(null);
    const [fullscreenRequest, setFullscreenRequest] = useState<{ on: boolean; panelId?: string; key: number } | null>(null);
    // the view of a panel asked by the AI agent (uiOpts.panel): applied once the slide asked with it is shown
    const [panelRequest, setPanelRequest] = useState<{ command: PanelCommand; key: number } | null>(null);
    useEffect(() => {
        if (!panelRequest) return;
        const { view, panel: ref } = panelRequest.command;
        const key = panelRequest.key;
        const named = ref !== undefined ? resolvePanel(panelsInSight, ref) : null;
        // (on a slide with a canvas only the slide goes full screen: the panel named does not matter)
        if (ref !== undefined && named === null && !(currentSlide.canvas && view !== "maximized")) {
            toast.info(`There is no panel "${ref}" in sight.`);
            return;
        }
        // without a name: the only panel in sight, the one maximized, or the 3D model
        const target =
            named !== null
                ? panelsInSight[named]
                : panelsInSight.length === 1
                  ? panelsInSight[0]
                  : panelsInSight.find((panel) => panel.id === maximizedPanel) ?? panelsInSight.find((panel) => panel.type === "model");
        if (view === "normal") {
            setMaximizedPanel(null);
            setFullscreenRequest({ on: false, key });
        } else if (view === "maximized") {
            if (currentSlide.canvas) toast.info("The panels of a slide with a canvas are not shown full page: the slide can be shown in full screen.");
            else if (target) {
                if (fullscreenShown) setFullscreenRequest({ on: false, key });
                setMaximizedPanel(target.id);
            }
        } else if (currentSlide.canvas) setFullscreenRequest({ on: true, key });
        else if (target) setFullscreenRequest({ on: true, panelId: target.id, key });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [panelRequest?.key]);
    // the commands of the AI agent (uiOpts.goTo, uiOpts.simulator: Utils/viewerCommands.ts)
    const viewerCommandRef = useRef<(command: ViewerCommand) => void>(() => {});
    viewerCommandRef.current = (command) => {
        if (command.goTo) {
            let slide = currentSlide;
            if (command.goTo.slide !== undefined) {
                const index = resolveStep(shownSlides, shownSlides.indexOf(currentSlide), command.goTo.slide);
                if (index !== null) slide = shownSlides[index];
            }
            if (slide.id !== currentSlide.id) {
                if (editingLayout) {
                    toast.info("The slide is not changed while the layout is being edited.");
                    return;
                }
                goToSlide(slide.id);
            }
            if (command.goTo.frame !== undefined && slide.canvas) setFrameRequest({ slide: slide.id, ref: command.goTo.frame, key: Date.now() });
        }
        if (command.simulatorRunning !== undefined && Object.keys(simulatorFormat).length > 0 && command.simulatorRunning !== simulating) {
            handlers.handleLockReadMeasurementsButtonClick();
        }
        if (command.step) {
            // as the arrows: the next or previous frame of the canvas shown, else the slide
            const at = shownFrames.findIndex((frame) => frame.id === shownFrame);
            const next = at + command.step;
            if (currentSlide.canvas && at !== -1 && next >= 0 && next < shownFrames.length) {
                setFrameRequest({ slide: currentSlide.id, ref: next + 1, key: Date.now() });
            } else if (editingLayout) toast.info("The slide is not changed while the layout is being edited.");
            else stepSlideBy(command.step);
        }
        if (command.panel) setPanelRequest({ command: command.panel, key: Date.now() });
        if (command.timeRange) {
            const next: PageTime = { ...pageTime, ...command.timeRange };
            const refreshValid = next.refresh === "" || refreshMs(next.refresh) !== null;
            if (resolveRange(next, Date.now()) && refreshValid) changePageTime(next);
            else toast.info(`The range of time asked for is not valid: ${next.from} to ${next.to}${next.refresh ? `, refreshed every ${next.refresh}` : ""}.`);
        }
    };
    useEffect(() => subscribeViewerCommands((command) => viewerCommandRef.current(command)), []);
    // the slide whose 3D model is shown: its files (each slide has its own model and FEM results)
    const modelSlideId = viewerHasModel ? digitalTwinGltfData.slideId : undefined;
    const slideRef = twinRef && modelSlideId ? { ...twinRef, slideId: modelSlideId } : null;
    const readFemCount = () => {
        if (!slideRef) return;
        void listFemResults(slideRef, layoutAuth).then((list) => setFemCount(list.length));
    };
    // the slide where a model is loaded from its panel (the empty 3D Model panel, or the Files tab of its settings)
    const slideModelInput = useRef<HTMLInputElement>(null);
    const slideFemInput = useRef<HTMLInputElement>(null);
    const [modelLoadSlide, setModelLoadSlide] = useState<string | null>(null);
    const openViewerDataPicker = () => viewerDataInputRef.current?.click();
    // the Viewer data menu takes the .zip of all the viewer data (every slide's model with it) and a configuration;
    // the panels take their own files: a 3D Model panel its slide's model and FEM results ("model"), the Simulator
    // its format ("panel"). "fem": the files of a FEM model, of an empty 3D Model panel
    // the .json of a FEM model loaded in an empty 3D Model panel: sent to fem_runner, whose results go to the FEM model of
    // the slide (scope); the panel follows the job until they arrive
    const [serverFem, setServerFem] = useState<{ scope: string; name: string; job: FemJob } | null>(null);
    const calculateOnServer = async (name: string, input: FemJobInput, scope: string) => {
        if ("error" in input) {
            toast.error(`${name}: ${input.error}`);
            return;
        }
        if (!twinRef) return;
        if (!viewerRole.femModelsEdit) {
            toast.warning(`The role ${viewerRole.name} does not calculate the FEM models`);
            return;
        }
        setViewerDataBusy("Sending to the server…");
        try {
            const job = await submitFemJob({ ...twinRef, slideId: scope, fem: DEFAULT_FEM_MODEL }, input, 0, layoutAuth);
            setServerFem({ scope, name, job });
        } catch (error) {
            toast.error(`${name} was not sent to the server: ${femJobError(error)}`);
        } finally {
            setViewerDataBusy(null);
        }
    };
    const serverJobId = serverFem?.job.id;
    const serverJobActive = !!serverFem && FEM_JOB_ACTIVE.includes(serverFem.job.state);
    const serverGroupId = twinRef?.groupId;
    useEffect(() => {
        if (!serverJobId || !serverJobActive || serverGroupId === undefined) return;
        const timer = setInterval(() => {
            getFemJob(serverGroupId, serverJobId, layoutAuth)
                .then((job) => setServerFem((current) => (current && current.job.id === job.id ? { ...current, job } : current)))
                .catch(() => undefined); // read again in the next turn
        }, 5000);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serverJobId, serverJobActive, serverGroupId]);
    // its results arrived: the panel shows them
    const gltfSlide = digitalTwinGltfData.slideId;
    useEffect(() => {
        if (serverFem && serverFem.job.state === "done" && viewerHasModel && gltfSlide === serverFem.scope) setServerFem(null);
    }, [serverFem, viewerHasModel, gltfSlide]);
    // what the empty panel of a scope says of it
    const serverJobOf = (scope: string): ServerFemJob | null => {
        if (!serverFem || serverFem.scope !== scope) return null;
        const { name, job } = serverFem;
        if (FEM_JOB_ACTIVE.includes(job.state)) return { name, active: true, text: femJobSummary(job) };
        if (job.state === "done" && !job.saveError) return { name, active: true, text: "done, loading its results…" };
        return { name, active: false, failed: true, text: job.saveError || job.error || femJobSummary(job) };
    };
    const onViewerDataFiles = async (files: File[], from: "menu" | "panel" | "model" | "fem" = "menu") => {
        if (files.length === 0) return;
        if (from === "fem" && files.length === 1) {
            const input = await femJobInputOfFile(files[0]);
            if (input) {
                await calculateOnServer(files[0].name, input, modelScopeInUse ?? currentSlide.id);
                return;
            }
        }
        setViewerDataBusy("Reading files…");
        // (the scope of the 3D Model panel in use: the slide, or the frame of its canvas shown)
        setModelLoadSlide(from === "model" || from === "fem" ? modelScopeInUse ?? currentSlide.id : null);
        try {
            // a File is a Blob: nothing is read into memory here (the .zip is read entry by entry)
            const dataFiles: DataFile[] = files.map((file) => ({ name: file.name, data: file, lastModified: file.lastModified }));
            const set = await readViewerDataFiles(dataFiles, {
                loosePipeline: false,
                looseSimulator: from === "panel",
                looseModel: from === "model" || from === "fem",
                looseFem: from === "fem",
            });
            setViewerDataStates(null);
            setViewerDataLoad({ set, source: files.length === 1 ? files[0].name : `${files.length} files` });
        } catch (error) {
            toast.error(`The files could not be read: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            setViewerDataBusy(null);
        }
    };
    const loadViewerData = async (items: ViewerDataItem[]) => {
        if (!twinRef || !viewerDataLoad) return;
        const all = viewerDataLoad.set.items;
        const states: ItemState[] = all.map((item) => ({ status: items.includes(item) ? "waiting" : "done" }));
        setViewerDataStates(states);
        setViewerDataBusy("Loading viewer data…");
        // a new pipeline or layout: the calculations of the old one stop (queued and running)
        if (items.some((item) => item.part === "pipeline" || item.part === "config")) {
            try {
                const cancelled = await cancelFemJobsOfTwin(twinRef, layoutAuth);
                if (cancelled > 0) toast.info(`${cancelled} FEM job(s) of this digital twin cancelled`);
            } catch {
                toast.warning("The FEM jobs of this digital twin could not be cancelled: they go on");
            }
        }
        const { loaded } = await applyViewerData(twinRef, items, {
            auth: layoutAuth,
            // a model without a slide of its own (a .zip of an older version): the first slide with a 3D Model panel
            slideId:
                modelLoadSlide ??
                workspaceLayout.slides.find((slide) => slide.panels.some((panel) => panel.type === "model"))?.id,
            viewerSettings: digitalTwinSelected?.viewerSettings as Record<string, unknown> | null | undefined,
            onStep: (item, fraction) => {
                const i = all.indexOf(item);
                setViewerDataStates((current) => {
                    if (!current) return current;
                    const next = [...current];
                    // the previous one ended (loaded or not: applyViewerData says it at the end)
                    for (let j = 0; j < i; j++) if (next[j].status === "loading") next[j] = { status: "done" };
                    next[i] = { status: "loading", fraction };
                    return next;
                });
            },
        });
        setViewerDataStates(all.map((item) => (items.includes(item) ? { status: loaded.includes(item) ? "done" : "failed" } : { status: "done" })));
        setViewerDataBusy(null);
        if (loaded.length > 0) {
            refreshDigitalTwins();
            readFemCount();
            if (loaded.some((item) => item.part === "canvas")) slideCanvases.reload();
            // the model, the FEM results, the layout and the formats come again with the twin
            onReloadDigitalTwin?.();
        }
    };
    const downloadFile = (file: DataFile) => downloadBlob(file.data, file.name);
    const percent = (fraction: number) => `${Math.round(Math.min(1, fraction) * 100)}%`;
    // the simulator format written in the Simulator panel: saved like a loaded file, then the twin is read again
    // the format of the slide's simulator (written in its panel, or uploaded): in the layout, with its slide; saved
    // for the group at once, or with the layout being edited
    const setSlideSimulatorFormat = (format: Record<string, SimulatorParameter>) => {
        const deck = draftLayout ?? shownLayout;
        const slide = deck.slides.find((sl) => sl.id === currentSlide.id);
        if (!slide) return;
        // the simulator in use (that of the frame of the canvas shown)
        const next = replaceSlide(deck, setSimulatorFormat(slide, format, simulatorPanelInUse?.id));
        if (draftLayout) setDraftLayout(next);
        else changeSlides(next, currentSlide.id);
    };
    const saveEditedSimulatorFormat = async (format: Record<string, unknown>) => {
        const clean = sanitizeSimulatorFormat(format);
        if (!clean) return false;
        setSlideSimulatorFormat(clean);
        setSimulatorEditing(false);
        return true;
    };
    const uploadSlideSimulatorFormat = async (file: File) => {
        const text = await file.text();
        const format = sanitizeSimulatorFormat(simulatorFormatOf(text));
        if (!format) {
            toast.error(`${file.name}: each parameter needs label, units, minValue, maxValue, defaultValue and step (min < default ≤ max, step > 0)`);
            return;
        }
        setSlideSimulatorFormat(format);
        toast.success(`${file.name}: the simulator format of this slide`);
    };
    // the simulator format, from the Simulator panel
    const downloadSimulatorFormat = () => {
        const format = digitalTwinGltfData.digitalTwinSimulationFormat ?? {};
        if (Object.keys(format).length === 0) return;
        const uid = digitalTwinSelected?.digitalTwinUid ?? "digital_twin";
        downloadFile({ name: `simulator_format_${uid}.json`, data: new Blob([JSON.stringify(format, null, 2)], { type: "application/json" }) });
    };
    const downloadViewerDataPart = async (part: ViewerDataPart) => {
        if (!twinRef || !digitalTwinSelected) return;
        const uid = digitalTwinSelected.digitalTwinUid;
        if (part === "config") return downloadConfig();
        setViewerDataBusy(part === "model" ? "Downloading 3D model…" : "Downloading FEM results…");
        try {
            if (part === "model") {
                if (!slideRef) return;
                const model = await fetchModel(slideRef, digitalTwinGltfData.gltfFileName ?? "", layoutAuth, (f) =>
                    setViewerDataBusy(`Downloading 3D model… ${percent(f)}`),
                );
                if (model) downloadFile(model);
            } else if (part === "fem") {
                if (!slideRef) return;
                const files = await fetchFemResults(slideRef, layoutAuth);
                if (files.length === 1) downloadFile(files[0]);
                else if (files.length > 1) {
                    const zipped = await writeZip(files.map((f) => ({ path: f.name, data: f.data, deflate: f.data.size <= 50 * 1024 * 1024 })));
                    downloadFile({ name: `fem_results_${uid}.zip`, data: zipped });
                }
            }
        } finally {
            setViewerDataBusy(null);
        }
    };
    const downloadAllViewerData = async () => {
        if (!twinRef || !digitalTwinSelected) return;
        setViewerDataBusy("Preparing the zip…");
        try {
            const now = new Date();
            const config = await buildConfigFile();
            // the model and FEM results of every slide
            const slides: SlideFiles[] = [];
            const models = Object.entries(digitalTwinGltfData.slideModels ?? {});
            for (const [index, [slideId, info]] of models.entries()) {
                const ref = { ...twinRef, slideId };
                const step = `(${index + 1}/${models.length})`;
                const model = info.gltfFileName
                    ? await fetchModel(ref, info.gltfFileName, layoutAuth, (f) => setViewerDataBusy(`Downloading 3D models ${step}… ${percent(f)}`))
                    : null;
                const femModels: NonNullable<SlideFiles["femModels"]> = [];
                for (const m of info.femModels ?? []) {
                    const femRef = { ...ref, fem: m.name };
                    const file = m.gltfFileName
                        ? await fetchFemModel(femRef, m.gltfFileName, layoutAuth, (f) =>
                              setViewerDataBusy(`Downloading FEM models ${step}… ${percent(f)}`),
                          )
                        : null;
                    setViewerDataBusy(`Downloading FEM results ${step}…`);
                    femModels.push({ name: m.name, model: file, fem: m.femResults > 0 ? await fetchFemResults(femRef, layoutAuth) : [] });
                }
                setViewerDataBusy(`Downloading FEM results ${step}…`);
                const fem = info.femResults > 0 ? await fetchFemResults(ref, layoutAuth) : [];
                slides.push({ slideId, model, femModels, fem });
            }
            // the canvases of the slides of the group's layout (the scenes saved)
            const canvasSlides = (savedLayout?.layout?.slides ?? []).filter((sl: { canvas?: unknown }) => !!sl.canvas).map((sl: { id: string }) => sl.id);
            for (const [index, slideId] of canvasSlides.entries()) {
                setViewerDataBusy(`Downloading canvases (${index + 1}/${canvasSlides.length})…`);
                const scene = await loadSlideCanvas({ ...twinRef, slideId }, layoutAuth).catch(() => null);
                if (!scene) continue;
                const data = new Blob([JSON.stringify(scene)], { type: "application/json" });
                const entry = slides.find((sl) => sl.slideId === slideId);
                if (entry) entry.canvas = { name: "scene.json", data };
                else slides.push({ slideId, canvas: { name: "scene.json", data } });
            }
            setViewerDataBusy("Preparing the zip…");
            const zip = await buildViewerDataZip(
                {
                    config,
                    slides,
                    // the twin's own format (those of the slides are in the layout of the configuration)
                    simulator: (digitalTwinGltfData.twinSimulationFormat ?? digitalTwinGltfData.digitalTwinSimulationFormat) as unknown as Record<string, unknown>,
                    // (a Viewer does not have it)
                    pipelineYaml: canSaveLayout && reachesAll(viewerRole, "edit") ? pipelineYamlOf(digitalTwinSelected.pipelineFileData) : null,
                },
                { digitalTwinUid: digitalTwinSelected.digitalTwinUid, description: digitalTwinSelected.description, now },
                (f) => setViewerDataBusy(`Preparing the zip… ${percent(f)}`),
            );
            downloadFile({ name: VIEWER_DATA_FILE_NAME(digitalTwinSelected.digitalTwinUid, now), data: zip });
        } catch (error) {
            toast.error(`The zip could not be made: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            setViewerDataBusy(null);
        }
    };
    const removeViewerModel = async () => {
        if (!slideRef) return;
        setViewerDataBusy("Removing 3D model…");
        const ok = await removeTwinModel(slideRef, layoutAuth);
        setViewerDataBusy(null);
        if (ok) {
            toast.success("The 3D model has been removed");
            refreshDigitalTwins();
            onReloadDigitalTwin?.();
        }
    };
    // the FEM models over the scene of the slide shown (femModels.ts, femScene.ts)
    const slideModelInfo = digitalTwinGltfData.slideId ? digitalTwinGltfData.slideModels?.[digitalTwinGltfData.slideId] : undefined;
    const femRefOf = (name: string) => (slideRef ? { ...slideRef, fem: name } : null);
    const filesChanged = (message: string) => {
        toast.success(message);
        refreshDigitalTwins();
        onReloadDigitalTwin?.();
    };
    const loadViewerFemModel = async (name: string, file: File) => {
        const ref = femRefOf(name);
        if (!ref) return;
        setViewerDataBusy(`Loading FEM model ${name}…`);
        const ok = await loadFemModel(ref, { name: file.name, data: file }, layoutAuth, (f) =>
            setViewerDataBusy(`Loading FEM model ${name}… ${percent(f)}`),
        );
        setViewerDataBusy(null);
        if (ok) filesChanged(`The FEM model ${name} has been loaded over the 3D model`);
    };
    const downloadViewerFemModel = async (name: string) => {
        const ref = femRefOf(name);
        const file = (slideModelInfo?.femModels ?? []).find((m) => m.name === name)?.gltfFileName;
        if (!ref || !file) return;
        setViewerDataBusy(`Downloading FEM model ${name}…`);
        try {
            const model = await fetchFemModel(ref, file, layoutAuth, (f) => setViewerDataBusy(`Downloading FEM model ${name}… ${percent(f)}`));
            if (model) downloadFile(model);
        } finally {
            setViewerDataBusy(null);
        }
    };
    const removeViewerFemModel = async (name: string) => {
        const ref = femRefOf(name);
        if (!ref) return;
        setViewerDataBusy(`Removing FEM model ${name}…`);
        const ok = await removeFemModel(ref, layoutAuth);
        setViewerDataBusy(null);
        if (ok) filesChanged(`The FEM model ${name} has been removed (the 3D model stays)`);
    };
    const loadViewerFemResults = async (name: string, files: File[]) => {
        const ref = femRefOf(name);
        if (!ref) return;
        let loaded = 0;
        // the two files of GiD go together, in a .zip
        setViewerDataBusy("Reading files…");
        const gid = await joinGidFiles(files.map((file) => ({ name: file.name, data: file })));
        gid.problems.forEach((problem) => toast.error(problem));
        const toLoad = [...gid.others, ...gid.projects];
        for (const [i, file] of toLoad.entries()) {
            const step = toLoad.length > 1 ? ` (${i + 1}/${toLoad.length})` : "";
            setViewerDataBusy(`Loading FEM results of ${name}${step}…`);
            const uploaded = await loadFemResults(ref, file, layoutAuth, (f) => setViewerDataBusy(`Loading FEM results of ${name}${step}… ${percent(f)}`));
            if (!uploaded) continue;
            if (/\.zip$/i.test(file.name)) {
                setViewerDataBusy(`Converting FEM results of ${name}${step}…`);
                if (!(await waitForFemResults(ref, layoutAuth))) continue;
            }
            loaded++;
        }
        setViewerDataBusy(null);
        if (loaded) filesChanged(`${loaded} FEM results ${loaded === 1 ? "file" : "files"} of ${name} loaded`);
    };
    const downloadViewerFemResults = async (name: string) => {
        const ref = femRefOf(name);
        if (!ref) return;
        setViewerDataBusy(`Downloading FEM results of ${name}…`);
        try {
            const files = await fetchFemResults(ref, layoutAuth);
            if (files.length === 1) downloadFile(files[0]);
            else if (files.length > 1) {
                const zipped = await writeZip(files.map((f) => ({ path: f.name, data: f.data, deflate: f.data.size <= 50 * 1024 * 1024 })));
                downloadFile({ name: `fem_results_${name}_${slideRef?.slideId ?? ""}.zip`, data: zipped });
            }
        } finally {
            setViewerDataBusy(null);
        }
    };
    // the FEM objects of the scene become the FEM model "fem", with the scene's results; the scene keeps the rest
    const separateSceneFem = async () => {
        const sceneFile = slideModelInfo?.gltfFileName;
        if (!slideRef || !sceneFile) return;
        if (!/\.glb$/i.test(sceneFile)) {
            toast.error("Only a .glb scene can be separated: export it as .glb");
            return;
        }
        try {
            setViewerDataBusy("Downloading the 3D model…");
            const scene = await fetchModel(slideRef, sceneFile, layoutAuth, (f) => setViewerDataBusy(`Downloading the 3D model… ${percent(f)}`));
            if (!scene) return;
            setViewerDataBusy("Separating the FEM objects…");
            const { splitSceneFem } = await import("./femSplit");
            const split = await splitSceneFem(new Uint8Array(await scene.data.arrayBuffer()));
            if (!split) {
                toast.warning("The 3D model has no FEM objects of its own");
                return;
            }
            const base = sceneFile.replace(/\.glb$/i, "");
            const femRef = { ...slideRef, fem: DEFAULT_FEM_MODEL };
            const glb = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: "model/gltf-binary" });
            setViewerDataBusy("Loading the FEM model…");
            if (!(await loadFemModel(femRef, { name: `${base}_fem.glb`, data: glb(split.fem) }, layoutAuth))) return;
            setViewerDataBusy("Moving the FEM results…");
            if (!(await moveSceneFemResults(femRef, layoutAuth))) return;
            setViewerDataBusy("Loading the scene…");
            if (!(await loadModel(slideRef, { name: sceneFile, data: glb(split.scene) }, layoutAuth))) return;
            filesChanged(
                `${split.count} FEM ${split.count === 1 ? "object" : "objects"} separated: the FEM model "${DEFAULT_FEM_MODEL}" has them and their results`,
            );
        } catch (error) {
            toast.error(`The FEM could not be separated: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            setViewerDataBusy(null);
        }
    };
    // the scene has FEM objects of its own (kept as FEM objects or drawn as generic ones: femScene.ts)
    const sceneHasFem = hasSceneFemObjects(digitalTwinGltfData.gltfFile as ObjectMap | undefined);
    const saveFemMax = async (max: number) => {
        if (!twinRef) return;
        if (await setMaxFemResults(twinRef, max, layoutAuth)) {
            toast.success(`The digital twin keeps its ${max} newest FEM result files`);
            refreshDigitalTwins();
            readFemCount();
        }
    };

    // ---------------------------------------------------------------------------------------------------------
    // The 3D model's settings, over the model in its panel: opened with the gear of the panel (also in full screen)
    const toggleModelSettings = () => {
        if (!modelSettingsOpen && state.lockReadingButtomLabel !== BUTTON_LABELS.UNLOCK_READ_MEASUREMENTS) {
            // the simulator shows the last measurements, unless the reading is locked: then it keeps the values being
            // simulated (set in the Sim tab or by the AI agent)
            handlers.handleGetLastMeasurementsButton();
        }
        setModelSettingsOpen((open) => !open);
    };
    // the sizes of the bars and the diagrams of the model shown: in its panel, saved as the rest of the slide
    const femPanel = modelPanelOf(draftLayout ?? shownLayout, femScope);
    // the options of its collections, with the look saved in the slide
    const femSavedLooks = femPanel?.panel.femLooks;
    const femOptionsShown = useMemo(
        () => withFemLooks(opts.femSimulationObjectsVisibilityState, femSavedLooks),
        [opts.femSimulationObjectsVisibilityState, femSavedLooks],
    );
    // Where the FEM model over the scene goes (femScene.ts): the placement of its panel, or the one being changed (in
    // the fields or with the handles), seen at once and saved with "Save placement in the slide"
    // (each FEM model has its own: the fields and the handles are those of the one chosen)
    const overlayModels = femSourcesOf(slideModelInfo).filter(
        (name) => femOverlayObjects(digitalTwinGltfData.gltfFile as ObjectMap | undefined, name).length > 0,
    );
    const hasFemOverlay = overlayModels.length > 0;
    const [femPlacementChosen, setFemPlacementChosen] = useState<string | null>(null);
    const femPlacementModel = femPlacementChosen && overlayModels.includes(femPlacementChosen) ? femPlacementChosen : overlayModels[0] ?? "";
    const savedFemPlacements = femPanel?.panel.femPlacements ?? {};
    const savedFemPlacement = savedFemPlacements[femPlacementModel] ?? DEFAULT_FEM_PLACEMENT;
    // those being changed, by FEM model, of the scope shown
    const [femPlacementDraft, setFemPlacementDraft] = useState<{ scope: string; placements: Record<string, FemPlacement> } | null>(null);
    const draftPlacements = femPlacementDraft && femPlacementDraft.scope === femScope ? femPlacementDraft.placements : {};
    const femPlacementOfModel = (name: string): FemPlacement | undefined => draftPlacements[name] ?? savedFemPlacements[name];
    const femPlacementShown = femPlacementOfModel(femPlacementModel) ?? DEFAULT_FEM_PLACEMENT;
    const femPlacementsKey = JSON.stringify(overlayModels.map((name) => femPlacementOfModel(name) ?? null));
    const [femGizmo, setFemGizmo] = useState<FemGizmoMode | null>(null);
    useEffect(() => {
        if (!modelSettingsOpen) setFemGizmo(null);
    }, [modelSettingsOpen]);
    useEffect(() => setFemGizmo(null), [femScope]);
    useLayoutEffect(() => {
        placeFemModels(digitalTwinGltfData.gltfFile as ObjectMap | undefined, femPlacementOfModel);
        // the wireframes are drawn apart, with a copy of the transform their mesh had
        syncFemWireframes(state.femSimulationObjects);
        for (const objects of Object.values(otherFemObjects)) syncFemWireframes(objects);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [digitalTwinGltfData.gltfFile, femPlacementsKey, state.femSimulationObjects, otherFemObjects]);
    const femPlacementProps: FemPlacementProps | undefined =
        hasFemOverlay && femScope
            ? {
                  models: overlayModels,
                  model: femPlacementModel,
                  onModel: setFemPlacementChosen,
                  placement: femPlacementShown,
                  saved: savedFemPlacement,
                  onChange: (placement) =>
                      setFemPlacementDraft({ scope: femScope, placements: { ...draftPlacements, [femPlacementModel]: placement } }),
                  gizmo: canSaveLayout ? femGizmo : null,
                  onGizmo: setFemGizmo,
                  saving: layoutSaving,
                  onSave:
                      canSaveLayout && femPanel
                          ? (placement) => {
                                const same = JSON.stringify(placement) === JSON.stringify(DEFAULT_FEM_PLACEMENT);
                                const next = replaceSlide(
                                    draftLayout ?? shownLayout,
                                    setFemPlacement(femPanel.slide, femPanel.panel.id, femPlacementModel, same ? null : placement),
                                );
                                if (draftLayout) setDraftLayout(next);
                                else changeSlides(next, currentSlide.id);
                            }
                          : undefined,
              }
            : undefined;
    const femSizeProps = {
        femBarScope: hasBars(state.femResultData) ? femScope : undefined,
        femHasDiagrams: hasDiagrams(state.femResultData),
        femDiagramShown: diagramShown(state.femResultData, [
            opts.femSimulationResult,
            ...Object.values(opts.femSimulationObjectsVisibilityState ?? {}).map((o) => o?.femSimulationResult),
        ]),
        femHasSymbols: hasSymbols(state.femResultData),
        femAnimation: femAnimation ? (femAnimation.kind === "scale" ? ("scale" as const) : ("steps" as const)) : undefined,
        femHasForceReactions: hasReactions(state.femResultData, "reactions"),
        femHasMomentReactions: hasReactions(state.femResultData, "reaction_moments"),
        femTurns: femSpinOf(state.femResultData) !== null,
        // the collections with shells, which can show their local axes
        femAxesCollections: state.femSimulationObjects
            .filter((obj, i) => hasLocalAxes(state.femResultData, i))
            .map((obj) => obj.collectionName),
        // those with bars, which can be drawn as the solids of their sections
        femBarCollections: state.femSimulationObjects
            .filter((obj, i) => !!state.femResultData?.meshResults?.[i]?.rings)
            .map((obj) => obj.collectionName),
        femSavedSizes: femPanel?.panel,
        femPlacement: femPlacementProps,
        femMainModel: mainFemSource(slideModelInfo),
        femOtherModels: Object.keys(otherFemObjects).map((name) => ({
            name,
            dates: otherFemResults[name]?.dates ?? [],
            resultNames: resultNamesOf(otherFemResults[name]?.data),
        })),
        femSavedLooks: femPanel?.panel.femLooks,
        onSaveFemLooks:
            canSaveLayout && femPanel
                ? (looks: Record<string, FemLook>) => {
                      const next = replaceSlide(draftLayout ?? shownLayout, setFemLooks(femPanel.slide, femPanel.panel.id, looks));
                      if (draftLayout) setDraftLayout(next);
                      else changeSlides(next, currentSlide.id);
                  }
                : undefined,
        savingFemSizes: layoutSaving,
        onSaveFemSizes:
            canSaveLayout && femPanel
                ? (sizes: Required<FemSizes>) => {
                      const next = replaceSlide(draftLayout ?? shownLayout, setFemSizes(femPanel.slide, femPanel.panel.id, sizes));
                      if (draftLayout) setDraftLayout(next);
                      else changeSlides(next, currentSlide.id);
                  }
                : undefined,
    };
    // whether the pipeline can replace the model of the panel in use: saved for the group at once, or with the layout
    // being edited
    const pipelineModel = (model: string | null): PipelineModelProps | undefined =>
        canSaveLayout && modelPanelInUse && modelScopeInUse
            ? {
                  checked: !!modelPanelInUse.modelFromPipeline,
                  scope: modelScopeInUse,
                  model,
                  disabled: layoutSaving,
                  onChange: (on) => {
                      const deck = draftLayout ?? shownLayout;
                      const slide = deck.slides.find((sl) => sl.id === currentSlide.id);
                      if (!slide) return;
                      const next = replaceSlide(deck, setModelFromPipeline(slide, modelPanelInUse.id, on));
                      if (draftLayout) setDraftLayout(next);
                      else changeSlides(next, currentSlide.id);
                  },
              }
            : undefined;
    const panelActions = (panel: WorkspacePanel): PanelAction[] =>
        panel.type === "simulator"
            ? canSaveLayout
                ? [
                      {
                          label: simulatorEditing ? "Close the editor of the simulator format" : "Edit the simulator parameters",
                          icon: <Pencil aria-hidden="true" />,
                          active: simulatorEditing,
                          onClick: () => setSimulatorEditing((editing) => !editing),
                      },
                      {
                          label: "Upload a simulator format (.json or .yaml)",
                          icon: <Upload aria-hidden="true" />,
                          onClick: () => simulatorFormatInput.current?.click(),
                      },
                      ...(Object.keys(digitalTwinGltfData.digitalTwinSimulationFormat ?? {}).length > 0
                          ? [{ label: "Download the simulator format", icon: <Download aria-hidden="true" />, onClick: downloadSimulatorFormat }]
                          : []),
                  ]
                : []
            : panel.type === "model" && viewerHasModel
            ? [
                  {
                      label: modelSettingsOpen ? "Close the 3D model settings" : "3D model settings",
                      icon: <SlidersHorizontal aria-hidden="true" />,
                      active: modelSettingsOpen,
                      onClick: toggleModelSettings,
                  },
              ]
            : [];
    const modelSettingsView =
        modelSettingsOpen && viewerHasModel ? (
            <AssistantPanel
                placement="panel"
                fullWidth={workspacePhone}
                onClose={() => setModelSettingsOpen(false)}
                opts={opts}
                setOpts={setOpts}
                sensorObjects={state.sensorObjects}
                sensorCollectionNames={state.sensorCollectionNames}
                assetObjects={state.assetObjects}
                assetCollectionNames={state.assetCollectionNames}
                genericObjects={state.genericObjects}
                genericObjectCollectionNames={state.genericObjectCollectionNames}
                femSimulationObjects={femObjectsListed.objects}
                femSimObjectCollectionNames={femObjectsListed.names}
                femResultDates={state.femResultDates}
                femResultNames={state.femResultNames}
                {...femSizeProps}
                digitalTwinSimulationFormat={digitalTwinGltfData.digitalTwinSimulationFormat}
                getLastMeasurementsButtomLabel={state.getLastMeasurementsButtomLabel}
                lockReadingButtomLabel={state.lockReadingButtomLabel}
                handleGetLastMeasurementsButton={handlers.handleGetLastMeasurementsButton}
                handleLockReadMeasurementsButtonClick={handlers.handleLockReadMeasurementsButtonClick}
                twinLighting={savedTwinLighting}
                onSaveLighting={digitalTwinSelected && canSaveLayout ? handleSaveLighting : undefined}
                savingLighting={savingLighting}
                filesContent={
                    canSaveLayout ? (
                        <ModelFilesTab
                            model={slideModelInfo?.gltfFileName || null}
                            femCount={femCount}
                            femMax={Number(digitalTwinSelected?.maxNumResFemFiles) || 1}
                            busy={viewerDataBusy}
                            onShow={readFemCount}
                            onLoadFiles={(files) => void onViewerDataFiles(files, "model")}
                            onDownloadModel={() => void downloadViewerDataPart("model")}
                            onRemoveModel={() => void removeViewerModel()}
                            onDownloadFem={() => void downloadViewerDataPart("fem")}
                            onSetFemMax={(max) => void saveFemMax(max)}
                            pipelineModel={pipelineModel(digitalTwinGltfData.gltfFileName || null)}
                            femModels={(slideModelInfo?.femModels ?? []).map((m) => ({ name: m.name, file: m.gltfFileName, results: m.femResults }))}
                            onLoadFemModel={(name, file) => void loadViewerFemModel(name, file)}
                            onDownloadFemModel={(name) => void downloadViewerFemModel(name)}
                            onRemoveFemModel={(name) => void removeViewerFemModel(name)}
                            onLoadFemResults={(name, files) => void loadViewerFemResults(name, files)}
                            onDownloadFemResults={(name) => void downloadViewerFemResults(name)}
                            onSeparateFem={sceneHasFem ? () => void separateSceneFem() : undefined}
                            serverJobs={slideRef && viewerRole.femModelsEdit ? <FemJobsBlock slide={slideRef} auth={layoutAuth} /> : undefined}
                        />
                    ) : undefined
                }
            />
        ) : null;
    // a file chosen to load: a .json, or a .zip with the configuration and its images
    const openConfigFile = async (file: File) => {
        if (!isZipName(file.name)) {
            setConfigLoad({ fileName: file.name, result: parseViewerConfig(await file.text()) });
            return;
        }
        const read = readViewerPackage(new Uint8Array(await file.arrayBuffer()));
        if ("error" in read) {
            setConfigLoad({ fileName: file.name, result: read });
            return;
        }
        const load = { fileName: file.name, result: parseViewerConfig(read.configText), images: read.images, ignored: read.ignored, twinImages: null };
        setConfigLoad(load);
        if (digitalTwinSelected && read.images.length > 0) {
            const twinImages = (await listViewerImages(digitalTwinSelected.groupId, digitalTwinSelected.id, layoutAuth)).map((image) => image.fileName);
            setConfigLoad((current) => (current === load || current?.images === read.images ? { ...current, twinImages } : current));
        }
    };
    // the images of a .zip not saved: back to the twin's
    const dropPendingImages = () => {
        if (!pendingImages || !digitalTwinSelected) return;
        void setPendingViewerImages(digitalTwinSelected.groupId, digitalTwinSelected.id, null);
        setPendingImages(null);
    };
    const loadConfig = () => {
        if (!configLoad || "error" in configLoad.result) return;
        const { layout, lighting } = configLoad.result;
        if (digitalTwinSelected) {
            const images = configLoad.images ?? [];
            void setPendingViewerImages(digitalTwinSelected.groupId, digitalTwinSelected.id, images.length > 0 ? images : null);
            setPendingImages(images.length > 0 ? images : null);
        }
        setMaximizedPanel(null);
        setDraftLayout(layout ?? shownLayout);
        if (layout) setSlideId(layout.slides[0]?.id ?? null);
        if (lighting) {
            setConfigLighting((pending) => pending ?? { before: lightingOf(opts) });
            setOpts((prev) => ({ ...prev, ...lighting }));
        }
        setConfigLoad(null);
    };
    const cancelLayoutEdit = () => {
        dropPendingImages();
        slideCanvases.discard();
        setCanvasEditing(false);
        if (configLighting) {
            const { before } = configLighting;
            setOpts((prev) => ({ ...prev, ...before }));
            setConfigLighting(null);
        }
        setDraftLayout(null);
    };
    const fetchChartSeries = useCallback(
        (query: TimeSeriesQuery, signal: AbortSignal) => fetchTimeSeries(query, layoutAuth, signal),
        [layoutAuth],
    );

    // The time of the page: while editing the layout it is the layout's (saved with it); otherwise the one
    // chosen now, else the layout's, else the last hour refreshed every 10 s
    const pageTime: PageTime = editingLayout ? (draftLayout?.time ?? localTime ?? DEFAULT_PAGE_TIME) : (localTime ?? shownLayout.time ?? DEFAULT_PAGE_TIME);
    const changePageTime = (time: PageTime) => {
        if (draftLayout) setDraftLayout(setLayoutTime(draftLayout, time));
        else setLocalTime(time);
    };
    // the refresh tick lives in a clock, not in this component's state: at every refresh only the chart
    // panels and the panel editor draw again (see PageClock)
    const refreshClock = useMemo(createRefreshClock, []);
    const refreshNow = refreshClock.bump;
    useEffect(() => {
        const every = refreshMs(pageTime.refresh);
        if (!every || !isLive(pageTime) || !inViewer) return;
        const timer = window.setInterval(() => {
            if (typeof document === "undefined" || !document.hidden) refreshClock.bump();
        }, every);
        return () => window.clearInterval(timer);
    }, [pageTime.refresh, pageTime.from, pageTime.to, inViewer]); // eslint-disable-line react-hooks/exhaustive-deps
    const hasCharts = workspaceLayout.slides.some((slide) => slide.panels.some((panel) => panel.type === "chart"));
    // where the user is, for the AI agent (sent with each question)
    const panelLabel = (id: string | null) => {
        const panel = id ? currentSlide.panels.find((p) => p.id === id) : undefined;
        return panel ? panel.title || panel.type : undefined;
    };
    workspaceContextRef.current = {
        ...whereTheUserIs({
            slides: shownSlides,
            current: currentSlide,
            frames: shownFrames,
            frame: shownFrame,
            simulator: Object.keys(simulatorFormat).length > 0 ? simulating : undefined,
            maximized: currentSlide.canvas ? undefined : panelLabel(maximizedPanel),
            fullscreen: fullscreenShown === "slide" ? "the slide" : panelLabel(fullscreenShown),
            time: hasCharts ? pageTime : undefined,
        }),
        ...(modelScopeInUse ? { modelSlide: modelScopeInUse } : {}),
    };
    // the chart panel open in the editor (full page)
    const [editingPanelId, setEditingPanelId] = useState<string | null>(null);
    const editingPanel = editingPanelId ? currentSlide.panels.find((panel) => panel.id === editingPanelId) ?? null : null;
    // the values of the NATS messages for the Text panels: the topics they name (all of them while one is edited,
    // so that its editor offers their fields)
    // the numbers of the messages since the viewer was opened: the live series of the Time series charts
    const liveSeriesBuffer = useMemo(() => createLiveSeriesBuffer(), []);
    const liveStore = useMemo(() => recordingStore(createLiveValueStore(), liveSeriesBuffer), [liveSeriesBuffer]);
    // the panels of the slide shown see its messages ("$slide") and those of no slide
    const slideLiveStore = useMemo(() => scopedToSlide(liveStore, currentSlide.id), [liveStore, currentSlide.id]);
    // those of the frame of its canvas shown too (its live texts, the sounds)
    const shownLiveStore = useMemo(() => scopedToSlide(liveStore, shownScope), [liveStore, shownScope]);
    const twinLiveTopics = useMemo(() => liveTopicRefs(digitalTwinGltfData?.natsSubjectsData ?? []), [digitalTwinGltfData?.natsSubjectsData]);
    // the same topics with what is known of them: the fields of the sensors of each dev2pdb topic
    const liveTopics = useMemo(() => {
        const topicOfSensor: Record<string, string> = {};
        for (const sensor of (sensorsTable ?? []) as { sensorRef: string; topicRef: string }[]) topicOfSensor[sensor.sensorRef] = sensor.topicRef;
        return liveTopicsOf(digitalTwinGltfData?.natsSubjectsData ?? [], chartOptions, topicOfSensor);
    }, [digitalTwinGltfData?.natsSubjectsData, chartOptions, sensorsTable]);
    // the sounds the pipeline asks for (dtm2sim "sound"), while the user has the sound on
    const viewerSound = useViewerSounds(shownLiveStore, twinLiveTopics.includes(SOUND_TOPIC));
    const shownLiveTopics = useMemo(() => {
        const sounds = soundTopics(viewerSound.enabled, twinLiveTopics);
        // drawing a canvas: every topic, so that its live texts show their values once presented
        if (canvasEditing || editingPanel?.type === "markdown" || editingPanel?.type === "picture" || editingPanel?.type === "dataChart" || editingPanel?.type === "chart" || editingPanel?.type === "map") {
            return Array.from(new Set([...twinLiveTopics, ...chartLiveTopics(workspaceLayout)])).sort();
        }
        const panels = workspaceLayout.slides.flatMap((slide) => slide.panels);
        const texts = panels.filter((p) => p.type === "markdown").map((p) => p.text ?? "");
        const animated = panels.flatMap((p) => (p.type === "picture" ? (p.bindings ?? []).map((b) => b.topicRef) : []));
        const surfaces = panels.flatMap((p) => (p.type === "dataChart" ? dataChartTopics(p.data) : []));
        const maps = panels.flatMap((p) => (p.type === "map" ? mapTopics(p.map) : []));
        // the live series of the charts of every slide: kept from the opening of the viewer
        return Array.from(new Set([...topicRefsOf(texts), ...animated, ...surfaces, ...maps, ...sounds, ...chartLiveTopics(workspaceLayout), ...canvasTopics])).sort();
    }, [editingPanel?.type, twinLiveTopics, workspaceLayout, viewerSound.enabled, canvasTopics, canvasEditing]);
    // the state of the twin's asset as a source of the Data charts ("@assetState"): read while the slide shown has
    // one that uses it, or one is being edited
    const assetStateWanted = useMemo(
        () =>
            editingPanel?.type === "dataChart" ||
            editingPanel?.type === "chart" ||
            currentSlide.panels.some((p) => p.type === "dataChart" && dataChartSources(p.data).includes(ASSET_STATE_SOURCE)),
        [editingPanel?.type, currentSlide.panels],
    );
    const chartAssetState = useAssetState(
        loadAssetState,
        digitalTwinSelected?.groupId ?? "",
        digitalTwinSelected?.id ?? "",
        !inViewer || !assetStateWanted || !digitalTwinSelected || dtScope === "group",
        assetStateLive,
    );
    const dataChartStore = useWithAssetState(slideLiveStore, chartAssetState.view);
    // the Map panels: the base maps of the platform (read while the layout has a map), and the assets of the twin's
    // group where they are
    const hasMapPanels = editingPanel?.type === "map" || workspaceLayout.slides.some((slide) => slide.panels.some((p) => p.type === "map"));
    const baseMaps = useBaseMaps(hasMapPanels && digitalTwinSelected ? digitalTwinSelected.groupId : undefined, layoutAuth);
    // and the geo sets of the slide shown (its field and vectors layers)
    const slideHasMap = editingPanel?.type === "map" || currentSlide.panels.some((p) => p.type === "map");
    const geoSets = useGeoSets(
        slideHasMap && digitalTwinSelected ? { groupId: digitalTwinSelected.groupId, digitalTwinId: digitalTwinSelected.id, slide: currentSlide.id } : undefined,
        layoutAuth,
    );
    const mapAssets = useMemo<MapAsset[]>(
        () =>
            (assetsForScope ?? [])
                // the root assets of the group (the subassets are the layers of scope subassets: useFleet); the
                // conceptual ones have no position (docs/grafo_assets.md §18)
                .filter(
                    (a) =>
                        digitalTwinSelected &&
                        a.groupId === digitalTwinSelected.groupId &&
                        (a.context ?? "asset") === "asset" &&
                        a.nature !== "conceptual" &&
                        (a.parentAssetId == null || a.id === digitalTwinSelected.assetId),
                )
                .map((a) => ({
                    name: a.description || a.assetUid,
                    lon: Number(a.longitude),
                    lat: Number(a.latitude),
                    twin: a.id === digitalTwinSelected?.assetId,
                })),
        [assetsForScope, digitalTwinSelected],
    );
    // the subassets of the digital twin's asset, when a map of the slide (or the one edited) draws them
    const fleetHours = useMemo(() => {
        const maps = [...currentSlide.panels, ...(editingPanel ? [editingPanel] : [])].flatMap((p) => (p.type === "map" && p.map ? p.map.layers : []));
        const layers = maps.filter((l) => l.type === "assets" && l.scope === "subassets");
        if (layers.length === 0) return null;
        return Math.max(0, ...layers.map((l) => (l.type === "assets" ? (l.trailHours ?? 0) : 0)));
    }, [currentSlide.panels, editingPanel]);
    const fleetTarget = useMemo(
        () =>
            fleetHours !== null && digitalTwinSelected && dtGroup?.groupUid
                ? { groupId: digitalTwinSelected.groupId, groupUid: dtGroup.groupUid, assetId: digitalTwinSelected.assetId, trailHours: fleetHours }
                : null,
        [fleetHours, digitalTwinSelected, dtGroup?.groupUid],
    );
    const { fleet, now: fleetNow } = useFleet(fleetTarget, layoutAuth, natsClient);
    // the panels of a frame of a canvas see the messages of that frame ("$slide": "<slide>:<frame>") too
    const frameStores = useMemo(() => new Map<string, { live: LiveValueStore; data: LiveValueStore }>(), [liveStore, dataChartStore]);
    const storesOfPanel = (panel: WorkspacePanel): { live: LiveValueStore; data: LiveValueStore } => {
        if (!panel.frame || !currentSlide.canvas) return { live: slideLiveStore, data: dataChartStore };
        const scope = panelScope(currentSlide.id, panel);
        let stores = frameStores.get(scope);
        if (!stores) {
            const live = scopedToSlide(liveStore, scope);
            stores = { live, data: withAssetStateOf(live, dataChartStore) };
            frameStores.set(scope, stores);
        }
        return stores;
    };

    // the series of the Time series charts: the sensors' fields, those of the asset's state (its history) and those of
    // the topics since the viewer was opened
    const chartSeriesChoices = useMemo(() => {
        const hasAsset = !!digitalTwinSelected?.assetId && dtScope !== "group";
        const stateFields = hasAsset && chartAssetState.view ? numericStatePaths(chartAssetState.view.state) : [];
        const liveFields = Array.from(new Set([...twinLiveTopics, ...chartLiveTopics(workspaceLayout)])).map((topic) => ({ topic, fields: liveSeriesBuffer.fields(topic) }));
        return [...chartOptions, ...sourceSeriesOptions(stateFields, liveFields)];
        // the fields seen grow with the messages: read again when the editor opens or the state is read
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chartOptions, chartAssetState.view, twinLiveTopics, workspaceLayout, editingPanelId, dtScope, digitalTwinSelected?.assetId]);
    const chartFetch = useMemo(
        () =>
            combineFetchSeries(fetchChartSeries, {
                assetId: dtScope !== "group" ? digitalTwinSelected?.assetId : undefined,
                buffer: liveSeriesBuffer,
                slideId: () => shownScopeRef.current,
            }),
        [fetchChartSeries, dtScope, digitalTwinSelected?.assetId, liveSeriesBuffer],
    );
    // the images of the Picture panels: files of the twin
    const pictureFiles = useMemo<PictureFiles | undefined>(() => {
        if (!digitalTwinSelected) return undefined;
        const { groupId, id } = digitalTwinSelected;
        return {
            load: (fileName) => loadViewerImage(groupId, id, fileName, layoutAuth),
            list: () => listViewerImages(groupId, id, layoutAuth),
            upload: (file, fileName) => uploadViewerImage(groupId, id, file, fileName, layoutAuth),
            remove: (fileName) => deleteViewerImage(groupId, id, fileName, layoutAuth),
            subscribe: (listener) => onViewerImageChange((g, dt, fileName) => g === groupId && dt === id && listener(fileName)),
        };
    }, [digitalTwinSelected, layoutAuth]);
    useLiveValues(natsClient, digitalTwinGltfData?.natsSubjectsData ?? [], shownLiveTopics, liveStore, promptUserName);

    const changeCurrentSlide = (slide: WorkspaceSlide) => setDraftLayout(replaceSlide(draftLayout ?? shownLayout, slide));
    const slideCanvas = currentSlide.canvas;
    const canvasLayer = slideCanvas ? (stage: StageControls) => (
        <SlideCanvas
            fullscreen={stage.fullscreen}
            onFullscreen={stage.toggleFullscreen}
            page={currentSlide}
            renderPanel={stage.renderPanel}
            onPanelsRemoved={(ids) => {
                let slide = currentSlide;
                for (const id of ids) slide = removePanel(slide, id);
                changeCurrentSlide(slide);
            }}
            onInsertPanel={(frame) => {
                setInsertFrame(frame);
                setAddingPanel(true);
            }}
            slideId={currentSlide.id}
            canvas={slideCanvas}
            scene={currentCanvas?.scene}
            sceneKey={currentCanvas?.key ?? 0}
            error={currentCanvas?.error}
            layoutEditing={editingLayout && !workspacePhone}
            canvasEditing={canvasEditing}
            store={shownLiveStore}
            startAtEnd={canvasStartAtEnd}
            onShownFrame={(frame) => setCanvasFrame({ slide: currentSlide.id, frame })}
            onFrames={(frames) => setCanvasFrames({ slide: currentSlide.id, frames })}
            frameRequest={frameRequest?.slide === currentSlide.id ? frameRequest : null}
            onPanelFrames={(frames) => {
                // the 3D model and the simulator of each frame: the layout knows which frame each panel is in
                if (!editingLayout) return;
                const placed = withPanelFrames(currentSlide, frames);
                if (placed !== currentSlide) changeCurrentSlide(placed);
            }}
            active={inViewer && editingPanelId === null && !slidesOverview}
            onCanvasEditing={setCanvasEditing}
            onSceneChange={(scene) => slideCanvases.setScene(currentSlide.id, scene)}
            onStyleChange={(style) => changeCurrentSlide({ ...currentSlide, canvas: { style } })}
            onRemove={() => {
                setCanvasEditing(false);
                changeCurrentSlide(setSlideCanvas(currentSlide, null));
            }}
            onLeave={stepSlideBy}
            presenterMode={presenterMode}
            onPresenterMode={setPresenterMode}
            presenterPan={presenterPan}
            onPresenterPan={setPresenterPan}
        />
    ) : null;
    // presenter mode applies to the canvas being presented (not while the layout is edited)
    const presenting = presenterMode && !!slideCanvas && !editingLayout;
    // the panels' 3D charts follow it too
    useEffect(() => {
        usePresenterMouse.setState({ on: presenting, pan: presenterPan });
        return () => usePresenterMouse.setState({ on: false, pan: false });
    }, [presenting, presenterPan]);
    const startLayoutEdit = useCallback(() => {
        setMaximizedPanel(null);
        setDraftLayout(shownLayout);
    }, [shownLayout]);
    // a chart opens in the editor; its changes go to the layout being edited
    const editPanel = (id: string) => {
        if (!draftLayout) startLayoutEdit();
        setEditingPanelId(id);
    };
    const applyPanel = (panel: WorkspacePanel) => {
        setDraftLayout((draft) => {
            const deck = draft ?? shownLayout;
            const slide = deck.slides.find((sl) => sl.id === currentSlide.id);
            return slide ? replaceSlide(deck, replacePanel(slide, panel)) : deck;
        });
        setEditingPanelId(null);
    };
    // Saving a layout without some slides, or without their 3D Model panels, removes their models' files: asked first
    const [modelRemoval, setModelRemoval] = useState<{ lost: LostModel[]; proceed: () => void } | null>(null);
    const checkModelRemoval = (next: WorkspaceLayout | null, proceed: () => void) => {
        const lost = lostModels(savedLayout?.layout ?? null, next, workspaceLayout, digitalTwinGltfData.slideModels);
        if (lost.length === 0) proceed();
        else setModelRemoval({ lost, proceed });
    };
    // the twin's models changed (admin_api removed those of the slides gone): read again
    const afterModelsRemoved = (removed: string[] | undefined) => {
        if (!removed || removed.length === 0) return;
        refreshDigitalTwins();
        onReloadDigitalTwin?.();
    };
    const saveLayoutForGroup = () => {
        if (!draftLayout) return;
        checkModelRemoval(draftLayout, () => void saveLayoutForGroupNow());
    };
    const saveLayoutForGroupNow = async () => {
        if (!digitalTwinSelected || !draftLayout) return;
        setLayoutSaving(true);
        // the images of a .zip first, so that the layout finds them (not those uploaded since by hand, under the
        // same name, from a Picture panel)
        if (pendingImages) {
            const { groupId, id } = digitalTwinSelected;
            const stillPending = pendingImages.filter((image) => isPendingViewerImage(groupId, id, image.fileName));
            const failed = await uploadViewerImages(groupId, id, stillPending, layoutAuth);
            if (failed.length > 0) {
                toast.error(`Images not uploaded: ${failed.join(", ")}. The layout is not saved.`);
                setLayoutSaving(false);
                return;
            }
            void setPendingViewerImages(digitalTwinSelected.groupId, digitalTwinSelected.id, null);
            setPendingImages(null);
        }
        // the scenes of the canvases edited, before the layout (its save removes those of the canvases it no longer has)
        const canvasesFailed = await slideCanvases.saveEdited(draftLayout);
        if (canvasesFailed.length > 0) {
            toast.error(`The canvas of ${canvasesFailed.map((id) => draftLayout.slides.find((sl) => sl.id === id)?.title ?? id).join(", ")} could not be saved. The layout is not saved.`);
            setLayoutSaving(false);
            return;
        }
        // saved with simulator panels: from now on a simulator removed by the editor stays removed (withSimulatorPanel)
        const saved = await saveViewerLayout(digitalTwinSelected.groupId, digitalTwinSelected.id, { ...draftLayout, simulatorPlaced: true }, layoutAuth);
        // the lighting of a configuration file loaded, with the layout
        if (saved && configLighting) {
            const lighting = lightingOf(opts);
            if (await saveTwinLighting(digitalTwinSelected, lighting, accessToken, refreshToken, authDispatch)) {
                setSavedTwinLighting(lighting);
                setConfigLighting(null);
            }
        }
        setLayoutSaving(false);
        if (!saved) return;
        setSavedLayout(saved);
        setLocalLayout(null);
        setLocalTime(null);
        setDraftLayout(null);
        setCanvasEditing(false);
        afterModelsRemoved(saved.removedSlideModels);
    };
    // the others: their changes stay while the viewer is open (none when they are the group's layout again)
    const finishLayoutEdit = () => {
        if (draftLayout) {
            const groupLayout = effectiveWorkspaceLayout(null, savedLayout?.layout, workspaceContext).layout;
            setLocalLayout(sameLayout(draftLayout, groupLayout) ? null : draftLayout);
        }
        setDraftLayout(null);
    };
    // administrators: back to the automatic layout for the group; the others: back to the group's layout
    const restoreLayout = () => {
        if (canSaveLayout) checkModelRemoval(null, () => void restoreLayoutNow());
        else void restoreLayoutNow();
    };
    const restoreLayoutNow = async () => {
        // the lighting and the images of a configuration file not saved go back too
        dropPendingImages();
        if (configLighting) {
            const { before } = configLighting;
            setOpts((prev) => ({ ...prev, ...before }));
            setConfigLighting(null);
        }
        if (canSaveLayout && digitalTwinSelected) {
            setLayoutSaving(true);
            const deleted = await deleteViewerLayout(digitalTwinSelected.groupId, digitalTwinSelected.id, layoutAuth);
            setLayoutSaving(false);
            if (!deleted) return;
            setSavedLayout({ layout: null });
            if (deleted === "models removed") afterModelsRemoved(["removed"]);
        }
        setLocalLayout(null);
        setDraftLayout(null);
    };
    // New, Duplicate and Delete slide out of the layout editing take effect at once: saved for the group by its
    // administrators, kept while the viewer is open by the others (as their layout changes are)
    const changeSlides = (next: WorkspaceLayout, goTo: string) => {
        if (canSaveLayout) checkModelRemoval(next, () => void changeSlidesNow(next, goTo));
        else void changeSlidesNow(next, goTo);
    };
    const changeSlidesNow = async (next: WorkspaceLayout, goTo: string) => {
        if (canSaveLayout && digitalTwinSelected) {
            setLayoutSaving(true);
            const saved = await saveViewerLayout(digitalTwinSelected.groupId, digitalTwinSelected.id, { ...next, simulatorPlaced: true }, layoutAuth);
            setLayoutSaving(false);
            if (!saved) return;
            setSavedLayout(saved);
            setLocalLayout(null);
            afterModelsRemoved(saved.removedSlideModels);
        } else {
            setLocalLayout(next);
        }
        goToSlide(goTo);
    };
    // A slide with a 3D Model panel for the results of a FEM model, asked for in the tab FEM Models: saved for the group,
    // and not shown yet. Returns its id
    const addSlideForResults = async (title: string): Promise<string> => {
        // (over a layout that could not be read, it would replace that of the group)
        if (!digitalTwinSelected || !canSaveLayout || !savedLayout) throw new Error("The slides of the group could not be read: load the page again");
        if (draftLayout) throw new Error("The layout of the Viewer is being edited: save it or cancel it first");
        const added = addModelSlide(effectiveWorkspaceLayout(null, savedLayout.layout, workspaceContext).layout, title);
        if (!added) throw new Error("The Viewer has no room for more slides");
        const saved = await saveViewerLayout(digitalTwinSelected.groupId, digitalTwinSelected.id, { ...added.layout, simulatorPlaced: true }, layoutAuth);
        if (!saved) throw new Error("The new slide could not be saved");
        setSavedLayout(saved);
        return added.id;
    };
    // A duplicated slide has its own copy of its source's model and FEM results (the group's editors and
    // administrators: the others' slides are only theirs, and show no model of their own)
    const duplicateCurrentSlide = async () => {
        const copy = duplicateSlide(draftLayout ?? shownLayout, currentSlide.id);
        if (copy.id === currentSlide.id) return;
        // its canvas: a copy of the scene, saved with the layout
        if (currentSlide.canvas) slideCanvases.copy(currentSlide.id, copy.id);
        // (its model, or those of the frames of its canvas)
        const source = Object.keys(digitalTwinGltfData.slideModels ?? {}).some((scope) => slideOfScope(scope) === currentSlide.id);
        if (source && canSaveLayout && twinRef) {
            setViewerDataBusy("Copying the 3D model…");
            const copied = await copySlideModel(twinRef, currentSlide.id, copy.id, layoutAuth);
            setViewerDataBusy(null);
            if (!copied) return;
            onReloadDigitalTwin?.();
        }
        if (draftLayout) {
            setDraftLayout(copy.layout);
            goToSlide(copy.id);
        } else changeSlides(copy.layout, copy.id);
    };
    // the Add panel dialog, opened from the slide bar
    const [addingPanel, setAddingPanel] = useState(false);
    // Insert panel of a canvas: the frame it goes to (a 3D model and a simulator: one in each frame)
    const [insertFrame, setInsertFrame] = useState<string | null>(null);
    useEffect(() => {
        if (!addingPanel) setInsertFrame(null);
    }, [addingPanel]);
    // the simulator format, from the Upload icon of the Simulator panel's bar
    const simulatorFormatInput = useRef<HTMLInputElement>(null);
    const [logsWidth, setLogsWidth] = usePersistentState<number>("pipelineLogs.width", PIPELINE_LOGS_WIDTH);
    const pipelineLogsWidth = clampLogsWidth(logsWidth);
    // "Show in flow": Flow registers here the function that centres the canvas on a node
    const flowFocusRef = useRef<((uid: string, tone?: string) => boolean) | null>(null);
    const selectedNodesCount = useMemo(() => activeTab.nodes.filter((node: any) => node.selected).length, [activeTab.nodes]);
    const canShowInFlow = useCallback((uid: string) => allPipelineNodes.some((node: any) => node.id === uid), [allPipelineNodes]);
    // (the node may be in another tab: it is centred once the canvas of that tab is there)
    const pipelineRef = useRef(pipeline);
    pipelineRef.current = pipeline;
    const handleShowInFlow = useCallback(
        (uid: string, isError: boolean) => {
            const tone = isError ? "error" : "info";
            const tab = pipelineRef.current.tabs.find((t) => t.nodes.some((node: any) => node.id === uid));
            if (!tab) return;
            if (tab.tabUid === pipelineRef.current.active) {
                flowFocusRef.current?.(uid, tone);
                return;
            }
            showPipelineTab(tab.tabUid);
            let tries = 0;
            const focus = () => {
                if (!flowFocusRef.current?.(uid, tone) && ++tries < 20) setTimeout(focus, 50);
            };
            setTimeout(focus, 50);
        },
        [showPipelineTab],
    );
    // Errors that arrived while the logs were not on screen: badge on the logs button and dot on the
    // Pipeline tab of the viewer selector
    const [unseenPipelineErrors, setUnseenPipelineErrors] = useState(0);
    const lastSeenLogRef = useRef<PipelineLog | undefined>(logMessages[logMessages.length - 1]);
    useEffect(() => {
        const last = logMessages[logMessages.length - 1];
        if (last === lastSeenLogRef.current) return;
        let newErrors = 0;
        for (let i = logMessages.length - 1; i >= 0 && logMessages[i] !== lastSeenLogRef.current; i--) {
            if (levelOf(logMessages[i]) === "error") newErrors++;
        }
        lastSeenLogRef.current = last;
        if (!logsShown && newErrors > 0) setUnseenPipelineErrors((n) => n + newErrors);
    }, [logMessages, logsShown]);
    useEffect(() => {
        if (logsShown) setUnseenPipelineErrors(0);
    }, [logsShown]);
    const handlePipelineImported = useCallback((importedNodes: any[], importedEdges: any[]) => {
        pipelineImportRef.current?.(importedNodes, importedEdges);
    }, []);

    const {
        handleDeployPipeline,
        handleStopPipeline,
        handleFileUpload,
        handleDownloadYamlFile,
        handleReinitiatePipeline,
        handleTabAction,
    } = usePipelineActions(
        pipeline,
        setPipeline,
        pipelineTabs.toEditor,
        handlers.handleSetPipelineLogsOpen,
        refreshDigitalTwins,
        {
            digitalTwinSelected,
            accessToken,
            refreshToken,
            authDispatch,
        },
        handlePipelineImported,
    );

    const paletteWidth = useUiStore((ui) => (ui.values[PALETTE_WIDTH_KEY] as number | undefined) ?? PALETTE_WIDTH);
    // the tab that is being changed to View and has nodes that a View tab may not have
    const [tabToView, setTabToView] = useState<string | null>(null);
    // the tab whose changes are shown, and the FEM model that a proposal of the agent opened
    const [tabCompared, setTabCompared] = useState<string | null>(null);
    const [openedFemModel, setOpenedFemModel] = useState<{ id: string } | null>(null);
    proposedChangesRef.current = (proposal) => {
        const stored = seenTabs(digitalTwinSelected?.pipelineFileData);
        const tab = proposedTab(proposal, stored);
        return typeof tab === "string" ? tab : tabChanges(stored.find((t) => t.tabUid === tab.tabUid) ?? null, tab);
    };
    openDraftRef.current = async (card) => {
        if (!digitalTwinSelected) return;
        if (card.tab) {
            const next = openProposal(pipeline, card.tab, seenTabs(digitalTwinSelected.pipelineFileData), pipelineTabs.toEditor);
            if (typeof next === "string") throw new Error(next);
            setPipeline(() => next);
            handlers.handleSetActiveViewer("pipeline");
        } else if (card.fem) {
            const model = await openFemProposal(digitalTwinSelected.groupId, card.fem, layoutAuth);
            await queryClient.invalidateQueries({ queryKey: ["femModels", digitalTwinSelected.id] });
            setOpenedFemModel({ id: model.id });
            handlers.handleSetActiveViewer("fem");
        }
    };
    // what somebody with a role by folders deploys is limited to the asset: said before, for the tabs that were not
    const [limiting, setLimiting] = useState<{ tabs: string[]; only?: string } | null>(null);
    const deploy = (only?: string) => {
        const tabs = groupAccess?.reach && !groupAccess.reach.all ? tabsToLimit(pipeline, only).map((tab) => tab.name) : [];
        if (tabs.length > 0) setLimiting({ tabs, only });
        else handleDeployPipeline(only);
    };
    const handlePipelineTab = (action: Exclude<TabAction, "rename">, tabUid: string) => {
        const tab = pipeline.tabs.find((t) => t.tabUid === tabUid);
        if (!tab) return;
        switch (action) {
            case "duplicate":
                return setPipeline((p) => duplicateTab(p, tabUid));
            case "left":
            case "right":
                return setPipeline((p) => moveTab(p, tabUid, action === "left" ? -1 : 1));
            case "class":
                if (tab.class === "View") return setPipeline((p) => editTab(p, tabUid, { class: "Operate" }));
                if (viewProblems(pipeline, tabUid).length > 0) return setTabToView(tabUid);
                return setPipeline((p) => editTab(p, tabUid, { class: "View" }));
            case "enabled":
                return setPipeline((p) => editTab(p, tabUid, { enabled: !tab.enabled }));
            case "start":
            case "stop":
                return handleTabAction(action, tabUid);
            case "deploy":
                return deploy(tabUid);
            case "download":
                return handleDownloadYamlFile(tabUid);
            case "changes":
                return setTabCompared(tabUid);
            case "discard":
                return setPipeline((p) =>
                    discardChanges(p, tabUid, seenTabs(digitalTwinSelected?.pipelineFileData), pipelineTabs.toEditor),
                );
            case "delete":
                return setPipeline((p) => removeTab(p, tabUid));
        }
    };
    const comparedTab = useMemo(() => {
        const tab = tabCompared ? pipeline.tabs.find((t) => t.tabUid === tabCompared) : undefined;
        if (!tab) return null;
        const before = seenTabs(digitalTwinSelected?.pipelineFileData).find((t) => t.tabUid === tab.tabUid) ?? null;
        return { name: tab.name, before, after: { ...tab, nodes: toStored(tab) } };
    }, [tabCompared, pipeline, digitalTwinSelected?.pipelineFileData]);
    const handleRenamePipelineTab = (tabUid: string, name: string): string | null => {
        const problem = tabNameProblem(pipeline.tabs, tabUid, name);
        if (problem) toast.warning(problem);
        else if (pipeline.tabs.some((tab) => tab.tabUid === tabUid && tab.name !== name.trim())) {
            setPipeline((p) => editTab(p, tabUid, { name: name.trim() }));
        }
        return problem;
    };

    // The 3D model, rendered once and moved into the model panel of the slide shown (ModelSlot): changing the
    // slide does not reload the scene, and several slides can show the model.
    const newModelVersion = modelScopeInUse ? newModels[modelScopeInUse] : undefined;
    const newModelOf = modelScopeInUse ? digitalTwinGltfData.slideModels?.[modelScopeInUse] : undefined;
    const newModelState = { editing: editingLayout, loading: newModelLoading, failed: modelScopeInUse ? failedModels[modelScopeInUse] : undefined };
    const loadNewModel = loadsByItself(newModelVersion, newModelOf, newModelState);
    useEffect(() => {
        if (loadNewModel && modelScopeInUse) void showNewModel(modelScopeInUse);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loadNewModel, modelScopeInUse, newModelVersion]);
    const newModelNotice =
        modelScopeInUse && hasNewModel(newModels[modelScopeInUse], digitalTwinGltfData.slideModels?.[modelScopeInUse]) ? (
            <NewModelNotice loading={newModelLoading} onShow={() => void showNewModel(modelScopeInUse)} />
        ) : null;
    // a study still being calculated, or that ended before all its points
    const femStatusNotice = <FemStatusNotice status={state.femResultData?.set?.manifest?.status} below={newModelNotice !== null} />;
    // The FEM results drawn: those of the model whose objects are drawn, never those of another (other meshes). A new
    // model and its results come together (modelSwap.ts), and its objects one drawing later: until then the last
    // objects keep their own results. Results that failed, or that came for another model, leave them without colours.
    const [femObjectsModel, setFemObjectsModel] = useState<string | undefined>(undefined);
    const femResultsOfObjects = useRef<{ model?: string; data: any }>({ data: null });
    if (state.femResultModel === femObjectsModel) {
        femResultsOfObjects.current = { model: femObjectsModel, data: state.femResultData };
    }
    const femResultDrawn = femResultsOfObjects.current.model === femObjectsModel ? femResultsOfObjects.current.data : null;
    femModelShownRef.current = shownFemModel(femResultDrawn);
    // the axes drawn: those of the FEM model, turned as it is in the scene
    const mainFemPlacement = femPlacementOfModel(mainFemSource(slideModelInfo));
    const axesDirections = turnedAxes(modelAxesOf(femResultDrawn), mainFemPlacement);
    // the main FEM model of the slide shown, and the legends of the others
    const mainFemShown = mainFemSource(slideModelInfo);
    const allOtherFemLegends: FemModelLegend[] = Object.keys(otherFemObjects).flatMap((name) => {
        const results = otherFemResults[name];
        const view = femModelViewOf(opts, name);
        if (!results?.info || results.model !== femObjectsModel || view.hide || view.hideFemSimulationLegend || opts.hideAllFemSimulationObjects) {
            return [];
        }
        const result = availableResult(results.data, view.femSimulationResult);
        const info = results.info[result];
        if (result === "None result" || !info) return [];
        const units = (results.data?.metadata?.resultFields ?? []).find((f: { resultName: string }) => f.resultName === result)?.units ?? "";
        return [{ name, info, units, ...rangeOfMeshes(otherFemRanges[name]?.min, otherFemRanges[name]?.max) }];
    });
    // those drawn in 3D next to their model (a cross section: femInlineLegendOf), and those at the right
    const inlineFemLegends = allOtherFemLegends.flatMap((l) => {
        const place = femInlineLegendOf(otherFemResults[l.name]?.data);
        return place ? [{ ...l, place }] : [];
    });
    const otherFemLegends = allOtherFemLegends.filter((l) => !inlineFemLegends.some((i) => i.name === l.name));
    // a new scene for each model (the model of another slide, or a new upload): its objects are read again. The
    // canvas stays: a new one would be a new WebGL context, and the Viewer would blink
    const modelKey = `${digitalTwinGltfData.slideId ?? ""}|${digitalTwinGltfData.digitalTwinGltfUrl ?? ""}`;
    const modelView = viewerHasModel ? (
                    <>
                    <div
                        style={{ position: "absolute", inset: 0 }}
                        data-testid="viewer-model-canvas"
                        // presenter mode: a double click goes back to the model's first view
                        onDoubleClick={presenting ? () => sendCameraCommand({ view: "reset" }) : undefined}
                    >
                    <Canvas
                        ref={canvasRef}
                        dpr={window.devicePixelRatio}
                        orthographic
                        shadows="percentage"
                        legacy={LEGACY_COLOR_MANAGEMENT}
                        gl={{
                            toneMapping: toneMappingOf(opts.toneMapping).three,
                            toneMappingExposure: opts.exposure,
                            outputColorSpace: THREE.SRGBColorSpace,
                        }}
                        camera={{ position: [4, 4, 0], zoom: 300 }}
                        // the size of its panel without CSS transforms: in a canvas the panel is scaled with the zoom
                        // of the drawing, and the measured (scaled) size would leave part of the panel empty
                        resize={{ offsetSize: true }}
                    >
                        {/* Opaque background, the colour of CanvasContainer. With the transparent canvas of R3F
                            (clear alpha 0), three.js fills what glass and liquids (KHR_materials_transmission)
                            see behind them with white at 50%, and they look milky. */}
                        {!environmentShowsAsBackground(opts) && (
                            <color
                                attach="background"
                                args={[
                                    // with post-processing the background is tone mapped too: the colour that
                                    // ends up as the container's
                                    opts.ambientOcclusion || opts.bloom
                                        ? backgroundUnderToneMapping(VIEWER_BACKGROUND_COLOR, opts.toneMapping, opts.exposure)
                                        : VIEWER_BACKGROUND_COLOR,
                                ]}
                            />
                        )}
                        <RendererLighting
                            toneMapping={opts.toneMapping}
                            exposure={opts.exposure}
                            effectsActive={!!(opts.ambientOcclusion || opts.bloom)}
                        />
                        <GlassTweaks thinGlass={!!opts.thinGlass} />
                        <ShaderPrewarm gltfData={digitalTwinGltfData} />
                        <Stage
                            key={modelKey}
                            controls={controlsRef}
                            environment={opts.environment}
                            environmentIntensity={opts.environmentIntensity}
                            environmentRotation={opts.environmentRotation}
                            environmentBackground={opts.environmentBackground}
                            backgroundBlur={opts.backgroundBlur}
                            keyLight={opts.keyLight}
                            keyLightIntensity={opts.keyLightIntensity}
                            keyLightFollowsCamera={opts.keyLightFollowsCamera}
                            contactShadows={opts.contactShadows}
                            ambientOcclusion={opts.ambientOcclusion}
                            bloom={opts.bloom}
                            bloomIntensity={opts.bloomIntensity}
                            toneMapping={opts.toneMapping}
                            ambientLight={opts.ambientLight}
                            ambientLightIntensity={opts.ambientLightIntensity}
                            spotLight={opts.spotLight}
                            spotLightPower={opts.spotLightPower}
                            showSpotLightHelper={opts.showSpotLightHelper}
                            pointLight={opts.pointLight}
                            pointLightPower={opts.pointLightPower}
                            showPointLightHelper={opts.showPointLightHelper}
                            shadows={opts.showShadows}
                            showAxes={opts.showAxes}
                            axesScale={opts.axesScale}
                            axesDirections={axesDirections}
                            femResultLoaded={state.femResultLoaded}
                            initialView={
                                digitalTwinGltfData.slideId
                                    ? cameraOfModel(
                                          getViewerMemory(dtUid).cameras?.[digitalTwinGltfData.slideId],
                                          digitalTwinGltfData.modelKey,
                                      )
                                    : memory.camera
                            }
                            onBounds={handleSceneBounds}
                        >
                            <Model
                                digitalTwinGltfData={digitalTwinGltfData}
                                sensorsInfo={sensorsInfo}
                                femResultData={femResultDrawn}
                                sensorObjects={state.sensorObjects}
                                initialSensorsState={state.initialSensorsState ?? {}}
                                sensorsVisibilityState={opts.sensorsVisibilityState}
                                assetObjects={state.assetObjects}
                                initialAssetsState={state.initialAssetsState ?? {}}
                                assetsVisibilityState={opts.assetsVisibilityState}
                                animatedObjectsVisibilityState={opts.animatedObjectsVisibilityState}
                                femSimulationObjects={state.femSimulationObjects}
                                femSimulationGeneralInfo={state.femSimulationGeneralInfo ?? NO_FEM_INFO}
                                initialFemSimObjectsState={state.initialFemSimObjectsState}
                                femSimulationObjectsVisibilityState={femOptionsShown}
                                femElemLabels={opts.femElemLabels}
                                femNodeLabels={opts.femNodeLabels}
                                genericObjects={state.genericObjects}
                                initialGenericObjectsState={state.initialGenericObjectsState ?? {}}
                                genericObjectsVisibilityState={opts.genericObjectsVisibilityState}
                                natsSubjectsData={digitalTwinGltfData.natsSubjectsData}
                                topicIdBySensorRef={digitalTwinGltfData.topicIdBySensorRef}
                                sensorsOpacity={opts.sensorsOpacity}
                                highlightAllSensors={opts.highlightAllSensors}
                                showAllSensorsMarker={opts.showAllSensorsMarker}
                                showOccludedSensorMarkers={opts.showOccludedSensorMarkers !== false}
                                hideAllSensors={opts.hideAllSensors}
                                showAllSensorsMesh={opts.showAllSensorsMesh}
                                assetsOpacity={opts.assetsOpacity}
                                highlightAllAssets={opts.highlightAllAssets}
                                hideAllAssets={opts.hideAllAssets}
                                showAllAssetsMesh={opts.showAllAssetsMesh}
                                animatedObjectsOpacity={opts.animatedObjectsOpacity}
                                highlightAllAnimatedObjects={opts.highlightAllAnimatedObjects}
                                hideAllAnimatedObjects={opts.hideAllAnimatedObjects}
                                femSimulationObjectsOpacity={opts.femSimulationObjectsOpacity}
                                hideAllFemSimulationObjects={opts.hideAllFemSimulationObjects}
                                showFemLoads={opts.showFemLoads}
                                showFemSupports={opts.showFemSupports}
                                showFemForceReactions={opts.showFemForceReactions}
                                showFemMomentReactions={opts.showFemMomentReactions}
                                showFemRotation={opts.showFemRotation}
                                showFemSimulationDeformation={opts.showFemSimulationDeformation}
                                highlightAllFemSimulationObjects={opts.highlightAllFemSimulationObjects}
                                showAllFemSimulationMeshes={opts.showAllFemSimulationMeshes}
                                genericObjectsOpacity={opts.genericObjectsOpacity}
                                genericObjectsShowDeepObjects={opts.genericObjectsShowDeepObjects}
                                highlightAllGenericObjects={opts.highlightAllGenericObjects}
                                hideAllGenericObjects={opts.hideAllGenericObjects}
                                showAllGenericObjectsMesh={opts.showAllGenericObjectsMesh}
                                canvasRef={canvasRef}
                                selectedObjTypeRef={selectedObjTypeRef}
                                selectedObjNameRef={selectedObjNameRef}
                                selectedObjCollectionNameRef={selectedObjCollectionNameRef}
                                femSimulationResult={femResultShown}
                                femSimulationDefScale={opts.femSimulationDefScale}
                                femBarSize={barSizeOf(opts.femBarSizes, femScope, femPanel?.panel)}
                                femDiagramScale={diagramScaleOf(opts.femDiagramScales, femScope, femPanel?.panel)}
                                digitalTwinSimulatorState={opts.digitalTwinSimulatorState}
                                digitalTwinSimulatorSendData={state.digitalTwinSimulatorSendData}
                                setFemMinValues={(values) =>
                                    setState((prev) => withField(prev, "femMinValues", values))
                                }
                                setFemMaxValues={(values) =>
                                    setState((prev) => withField(prev, "femMaxValues", values))
                                }
                                setFemResFilesLastUpdate={(date) =>
                                    setState((prev) => ({ ...prev, femResFilesLastUpdate: date }))
                                }
                                initialDigitalTwinSimulatorState={state.initialDigitalTwinSimulatorState}
                                onFemRange={onFemRange}
                                setFemResultLoaded={(loaded) => setState((prev) => withField(prev, "femResultLoaded", loaded))}
                                femResultNames={state.femResultNames}
                                enableWebWorkes={opts.enableWebWorkes}
                                numWebWorkers={opts.numWebWorkers}
                                logElapsedTime={opts.logElapsedTime}
                                setDigitalTwinState={(state) =>
                                    setState((prev) => ({
                                        ...prev,
                                        digitalTwinState: resolveSetStateAction(state, prev.digitalTwinState),
                                    }))
                                }
                                chatMessages={chatMessages}
                                handleUpdateChatAssistantMessages={handleUpdateChatAssistantMessages}
                                isChatAssistantOpen={state.isChatAssistantOpen}
                                handleUpdateLogMessages={handleUpdateLogMessages}
                                showDtSimulatorModal={state.showDtSimulatorModal}
                                currentSensorsState={currentSensorsState}
                                currentAssetsState={currentAssetsState}
                                currentGenericObjectsState={currentGenericObjectsState}
                                currentFemSimulationObjectsState={currentFemSimulationObjectsState}
                                setCurrentSensorsState={setCurrentSensorsState}
                                setCurrentAssetsState={setCurrentAssetsState}
                                setCurrentGenericObjectsState={setCurrentGenericObjectsState}
                                setCurrentFemSimulationObjectsState={setCurrentFemSimulationObjectsState}
                            />
                            {Object.entries(otherFemObjects).map(([name, objects]) => {
                                const results = otherFemResults[name];
                                const data = results && results.model === femObjectsModel ? results.data : null;
                                const ranges = otherFemRangeSettersOf(name);
                                return (
                                    <FemModelObjects
                                        key={name}
                                        objects={objects}
                                        data={data}
                                        info={data ? results.info : null}
                                        view={femModelViewOf(opts, name)}
                                        digitalTwinGltfData={digitalTwinGltfData}
                                        opacity={opts.femSimulationObjectsOpacity}
                                        highlightAll={opts.highlightAllFemSimulationObjects}
                                        hideAll={opts.hideAllFemSimulationObjects}
                                        femBarSize={barSizeOf(opts.femBarSizes, femScope, femPanel?.panel)}
                                        femDiagramScale={diagramScaleOf(opts.femDiagramScales, femScope, femPanel?.panel)}
                                        enableWebWorkes={opts.enableWebWorkes}
                                        numWebWorkers={opts.numWebWorkers}
                                        logElapsedTime={opts.logElapsedTime}
                                        setFemMinValues={ranges.min}
                                        setFemMaxValues={ranges.max}
                                    />
                                );
                            })}
                            {inlineFemLegends.map((l) => (
                                <FemInlineLegend key={l.name} info={l.info} place={l.place} placement={femPlacementOfModel(l.name)} />
                            ))}
                        </Stage>
                        {femPlacementProps?.gizmo && (
                            <FemPlacementGizmo
                                placement={femPlacementShown}
                                mode={femPlacementProps.gizmo}
                                onChange={femPlacementProps.onChange}
                                controlsRef={controlsRef}
                            />
                        )}
                        <CameraController
                            projection={opts.cameraProjection ?? "orthographic"}
                            fov={opts.cameraFov ?? 45}
                            controlsRef={controlsRef}
                            boundsRef={sceneBoundsRef}
                            followReleased={followReleased}
                            onFollowStatus={setFollowStatus}
                            onProjectionRequest={(projection) =>
                                setOpts((prev) => ({ ...prev, cameraProjection: projection }))
                            }
                            onFovRequest={(fov) => setOpts((prev) => ({ ...prev, cameraFov: fov }))}
                        />
                        <OrbitControls ref={controlsRef} mouseButtons={orbitMouseButtons(presenting, presenterPan)} />
                        <CameraMemory
                            dtUid={dtUid}
                            slideId={digitalTwinGltfData.slideId}
                            model={digitalTwinGltfData.modelKey}
                            controlsRef={controlsRef}
                        />
                    </Canvas>
                    </div>
                    {followStatus.active && (
                        <FollowCameraBar role="status" aria-live="polite">
                            <Video aria-hidden="true" />
                            <span>{followReleased ? "External camera (not followed)" : "Following the external camera"}</span>
                            <button type="button" onClick={() => setFollowReleased((r) => !r)}>
                                {followReleased ? "Follow" : "Release"}
                            </button>
                        </FollowCameraBar>
                    )}
                    {state.activeViewer === "3D" && femAnimation && femAnimationShown && state.femSimulationObjects.length !== 0 && (
                        <FemAnimationBar animation={femAnimation} notice={femAnimation.kind === "parameter" ? femParameters.notice : undefined} onFrame={playFemFrame} onVariable={setFemVariable} />
                    )}
                    {/* the object under the mouse */}
                    <SelectedObjectInfoContainer $right={12} $bottom={12}>
                        <ObjectInfoContainer>
                            <ObjectInfo ref={selectedObjNameRef}>Name: -</ObjectInfo>
                            <ObjectInfo ref={selectedObjTypeRef}>Type: -</ObjectInfo>
                            <ObjectInfo ref={selectedObjCollectionNameRef}>Collection: -</ObjectInfo>
                        </ObjectInfoContainer>
                    </SelectedObjectInfoContainer>
                    {/* those of the other FEM models of the slide, at its right */}
                    {state.activeViewer === "3D" && <FemModelLegends legends={otherFemLegends} />}
                    {/* FEM results legend and min / max: over the 3D model, inside its panel (a maximized panel
                        covered them when they were outside) */}
                    {state.activeViewer === "3D" &&
                        state.femSimulationObjects.length !== 0 &&
                        state.femSimulationGeneralInfo &&
                        femResultShown !== "None result" &&
                        !opts.hideFemSimulationLegend && (
                            <>
                                <SimulationLegend
                                    resultRenderInfo={
                                        state.femSimulationGeneralInfo[femResultShown]
                                    }
                                    canvasContainerRef={canvasContainerRef}
                                    title={otherFemLegends.length || Object.keys(otherFemObjects).length ? femSourceLabel(mainFemShown) : undefined}
                                />
                                <MaxMinValuesContainer>
                                    <MaxMinFlexContainer>
                                        <FemMinValue ref={femMinValueRef}>Min value: 0</FemMinValue>
                                        <FemMaxValue ref={femMaxValueRef}>Max value: 0</FemMaxValue>
                                    </MaxMinFlexContainer>
                                </MaxMinValuesContainer>
                            </>
                        )}
                    </>
    ) : null;

    return (
        <>
            {modelView && layoutHasModel && createPortal(modelView, modelHost)}
            {otherFemSources.map((name) => (
                <FemModelResultsLoader
                    key={`${incomingGltfData.slideId ?? ""}|${name}`}
                    name={name}
                    digitalTwinSelected={digitalTwinSelected}
                    legendRenderer={legendRenderer}
                    fetchFemResFileWorker={fetchFemResFileWorker}
                    slideId={incomingGltfData.slideId}
                    modelKey={incomingGltfData.modelKey}
                    femResultDate={femModelViewOf(opts, name).femResultDate}
                    onResults={onOtherFemResults}
                />
            ))}
            {digitalTwinSelected && digitalTwinGltfData && digitalTwinGltfData.digitalTwinGltfUrl && (
                <SetGltfObjects
                    key={modelKey}
                    digitalTwinGltfData={digitalTwinGltfData}
                    setSensorObjects={(objects) => setState((prev) => ({ ...prev, sensorObjects: objects }))}
                    setSensorCollectionNames={(names) =>
                        setState((prev) => ({ ...prev, sensorCollectionNames: names }))
                    }
                    setAssetObjects={(objects) => setState((prev) => ({ ...prev, assetObjects: objects }))}
                    setAssetCollectionNames={(names) => setState((prev) => ({ ...prev, assetCollectionNames: names }))}
                    setGenericObjects={(objects) => setState((prev) => ({ ...prev, genericObjects: objects }))}
                    setGenericObjectCollectionNames={(names) =>
                        setState((prev) => ({ ...prev, genericObjectCollectionNames: names }))
                    }
                    setFemSimulationObjects={(objects) => {
                        // those of the main FEM model of the slide, and apart those of each other one
                        const main = mainFemSource(slideModelInfo);
                        const mainObjects: IFemSimulationObject[] = [];
                        const others: Record<string, IFemSimulationObject[]> = {};
                        for (const obj of objects) {
                            const source = femSourceOfObject(obj.node);
                            if (source === main) mainObjects.push(obj);
                            else (others[source] ??= []).push(obj);
                        }
                        mainFemCollections.current = new Set(mainObjects.map((obj) => obj.collectionName));
                        setState((prev) => ({ ...prev, femSimulationObjects: mainObjects }));
                        setOtherFemObjects(others);
                        setOtherFemRanges({});
                        setFemObjectsModel(digitalTwinGltfData.modelKey);
                    }}
                    setFemSimObjectCollectionNames={(names) =>
                        setState((prev) => ({
                            ...prev,
                            femSimObjectCollectionNames: names.filter((name) => mainFemCollections.current?.has(name) ?? true),
                        }))
                    }
                    setInitialSensorsState={(state) => setState((prev) => ({ ...prev, initialSensorsState: state }))}
                    setInitialAssetsState={(state) => setState((prev) => ({ ...prev, initialAssetsState: state }))}
                    setInitialGenericObjectsState={(state) =>
                        setState((prev) => ({ ...prev, initialGenericObjectsState: state }))
                    }
                    setInitialGenericObjectsVisibilityState={(state) =>
                        setState((prev) => ({ ...prev, initialGenericObjectsVisibilityState: state }))
                    }
                    setInitialSensorsVisibilityState={(state) =>
                        setState((prev) => ({ ...prev, initialSensorsVisibilityState: state }))
                    }
                    setInitialAssetsVisibilityState={(state) =>
                        setState((prev) => ({ ...prev, initialAssetsVisibilityState: state }))
                    }
                    setInitialFemSimObjectsVisibilityState={(state) =>
                        setState((prev) => ({ ...prev, initialFemSimObjectsVisibilityState: state }))
                    }
                    setInitialDigitalTwinSimulatorState={(state) => {
                        initialSimulatorFormatKey.current = formatKey(digitalTwinGltfData.digitalTwinSimulationFormat);
                        setState((prev) => ({
                            ...prev,
                            initialDigitalTwinSimulatorState: resolveSetStateAction(
                                state,
                                prev.initialDigitalTwinSimulatorState,
                            ),
                        }));
                    }}
                />
            )}

            {/* "asistente, ayuda" in background mode: the voice shortcuts */}
            <VoiceShortcutsWindow />

            <CanvasContainer ref={canvasContainerRef} style={scrollMinHeight ? { minHeight: scrollMinHeight } : undefined}>
                {noSlidesForRole && state.activeViewer === "3D" ? (
                    <NoSlidesNotice role={viewerRole.name} />
                ) : (
                <ViewerWorkspace
                    onLoadViewerData={canSaveLayout && !twinHasModels ? openViewerDataPicker : undefined}
                    layout={currentSlide}
                    origin={layoutOrigin}
                    editing={editingLayout}
                    canSave={canSaveLayout}
                    saving={layoutSaving}
                    // a 3D Model panel per slide: each slide has its own model (loaded in its panel)
                    hasModel={!!workspaceContext.modelPanels}
                    controlRoom={dtScope === "group"}
                    organization={dtScope === "organization"}
                    systemMonitoring={systemMonitoring}
                    imageSources={imageSources}
                    chartOptions={chartSeriesChoices}
                    maximizedId={maximizedPanel}
                    hidden={!inViewer}
                    style={{ left: VIEWER_GAP, top: panelsTop, right: viewerRightInset, bottom: VIEWER_GAP }}
                    onLayoutChange={(slide) => setDraftLayout(replaceSlide(draftLayout ?? shownLayout, slide))}
                    canvasLayer={canvasLayer}
                    canvasEditing={canvasEditing}
                    fullscreenRequest={fullscreenRequest}
                    onFullscreenChange={setFullscreenShown}
                    onFullscreenRefused={(retry) =>
                        toast.info(
                            <span>
                                The browser lets a page fill the screen only after a click: it covers the page (Esc to leave).{" "}
                                <button type="button" onClick={retry}>
                                    Full screen
                                </button>
                            </span>,
                            { autoClose: 8000 },
                        )
                    }
                    onAddCanvas={
                        dtScope === "group" || dtScope === "organization"
                            ? undefined
                            : () => {
                                  changeCurrentSlide(setSlideCanvas(currentSlide, { style: "clean" }));
                                  setCanvasEditing(true);
                              }
                    }
                    slideBar={
                        // always: with one slide too, it is where the layout is edited
                        (
                            <SlideBar
                                slides={visibleSlides(workspaceLayout, hiddenSlides)}
                                allSlides={workspaceLayout.slides}
                                current={currentSlide}
                                tags={slideTags(workspaceLayout)}
                                editing={editingLayout}
                                phone={workspacePhone}
                                onGo={goToSlide}
                                onStep={stepSlideBy}
                                // out of the editing they take effect at once (changeSlides); while editing, in the draft
                                onAdd={() => {
                                    const added = addSlide(draftLayout ?? shownLayout, currentSlide.id);
                                    if (draftLayout) {
                                        setDraftLayout(added.layout);
                                        goToSlide(added.id);
                                    } else void changeSlides(added.layout, added.id);
                                }}
                                onDuplicate={() => void duplicateCurrentSlide()}
                                onRemove={() => {
                                    const rest = removeSlide(draftLayout ?? shownLayout, currentSlide.id);
                                    if (draftLayout) {
                                        setDraftLayout(rest.layout);
                                        goToSlide(rest.id);
                                    } else void changeSlides(rest.layout, rest.id);
                                }}
                                onMove={(delta) => setDraftLayout(moveSlide(draftLayout ?? shownLayout, currentSlide.id, delta))}
                                onUpdate={(patch) => setDraftLayout(updateSlide(draftLayout ?? shownLayout, currentSlide.id, patch))}
                                onOverview={() => setSlidesOverview(true)}
                                canEdit={inViewer && !workspacePhone}
                                canSave={canSaveLayout}
                                saving={layoutSaving}
                                restoreLabel={
                                    canSaveLayout
                                        ? editingLayout && layoutOrigin !== "automatic"
                                            ? "Automatic layout"
                                            : null
                                        : layoutOrigin === "local"
                                        ? "Group layout"
                                        : null
                                }
                                onEdit={startLayoutEdit}
                                onAddPanel={() => setAddingPanel(true)}
                                onCancel={cancelLayoutEdit}
                                onSave={() => void saveLayoutForGroup()}
                                onDone={finishLayoutEdit}
                                onRestore={() => void restoreLayout()}
                            />
                        )
                    }
                    overlay={
                        slidesOverview && (
                            <AllSlides
                                slides={workspaceLayout.slides}
                                currentId={currentSlide.id}
                                hiddenIds={hiddenSlides}
                                onOpen={(id) => {
                                    // a hidden slide opened is shown again in the slide bar
                                    setHiddenSlides((ids) => ids.filter((i) => i !== id));
                                    goToSlide(id);
                                    setSlidesOverview(false);
                                }}
                                // changing the order starts editing the layout, as adding a panel does
                                onReorder={(id, to) => setDraftLayout(reorderSlide(draftLayout ?? shownLayout, id, to))}
                                onSetHidden={(ids, hide) => setHiddenSlides((hidden) => setSlidesHidden(workspaceLayout, hidden, ids, hide))}
                                onClose={() => setSlidesOverview(false)}
                            />
                        )
                    }
                    onMaximize={setMaximizedPanel}
                    onStartEdit={startLayoutEdit}
                    onCancelEdit={cancelLayoutEdit}
                    onSave={saveLayoutForGroup}
                    onDone={finishLayoutEdit}
                    onRestore={restoreLayout}
                    onPhoneChange={setWorkspacePhone}
                    onEditPanel={editPanel}
                    panelActions={panelActions}
                    addingPanel={addingPanel}
                    insertFrame={insertFrame}
                    onAddingPanelChange={setAddingPanel}
                    renderPanel={(panel: WorkspacePanel) =>
                        panel.type === "simulator" && simulatorPanelInUse?.id !== panel.id ? (
                            // the simulator of another frame of the canvas
                            <OtherFrameNotice kind="simulator" />
                        ) : panel.type === "simulator" ? (
                            simulatorEditing && canSaveLayout ? (
                                <SimulatorFormatEditor
                                    format={digitalTwinGltfData.digitalTwinSimulationFormat ?? {}}
                                    onSave={saveEditedSimulatorFormat}
                                    onCancel={() => setSimulatorEditing(false)}
                                    actions={twinActions.map((a) => a.name)}
                                />
                            ) : (
                            <ActionContext.Provider value={actionContextOf(panel)}>
                            <SimulatorPanel
                                format={digitalTwinGltfData.digitalTwinSimulationFormat ?? {}}
                                values={opts.digitalTwinSimulatorState}
                                simulating={state.lockReadingButtomLabel === BUTTON_LABELS.UNLOCK_READ_MEASUREMENTS}
                                onChange={handlers.updateDigitalTwinSimulatorState}
                                onPress={pressSimulatorButton}
                                onToggleSimulation={handlers.handleLockReadMeasurementsButtonClick}
                                onGetLastMeasurements={handlers.handleGetLastMeasurementsButton}
                                shared={isShared}
                                onSharedChange={canSaveLayout ? changeSimulationShared : undefined}
                                blocked={
                                    canSimulate
                                        ? undefined
                                        : viewerRole.simulators
                                        ? "Only the editors of the group can move this simulator: no View tab of the pipeline listens to it."
                                        : `The role ${viewerRole.name} does not have the simulators.`
                                }
                                canEdit={canSaveLayout}
                            />
                            </ActionContext.Provider>
                            )
                        ) : panel.type === "systemMetrics" ? (
                            systemMonitoring && digitalTwinSelected ? (
                                <SystemMetricsPanel
                                    view={panel.view ?? "overview"}
                                    groupId={digitalTwinSelected.groupId}
                                    digitalTwinId={digitalTwinSelected.id}
                                    load={loadSystemMetrics}
                                    paused={!inViewer}
                                />
                            ) : (
                                <OrganizationScopeNotice systemMetricsPanel />
                            )
                        ) : panel.type === "orgOverview" ? (
                            dtScope === "organization" && digitalTwinSelected ? (
                                <OrgOverviewPanel
                                    panel={panel}
                                    groupId={digitalTwinSelected.groupId}
                                    digitalTwinId={digitalTwinSelected.id}
                                    load={loadOrgOverview}
                                    paused={!inViewer || editingPanelId !== null}
                                    live={controlRoomLive}
                                />
                            ) : (
                                <OrganizationScopeNotice organizationPanel />
                            )
                        ) : dtScope === "organization" &&
                        (panel.type === "alarms" || panel.type === "approvals" || panel.type === "assetState" || panel.type === "health" || panel.type === "pipelineLogs" || panel.type === "femRunnerLogs") ? (
                            <OrganizationScopeNotice />
                        ) : panel.type === "alarms" || panel.type === "approvals" ? (
                            digitalTwinSelected ? (
                                <HistoryPanel
                                    kind={panel.type}
                                    groupId={digitalTwinSelected.groupId}
                                    // a control room: those of the whole group (shown only: acting on them goes through the
                                    // Alarms and Approvals pages, which know each digital twin)
                                    digitalTwinId={dtScope === "group" ? "" : digitalTwinSelected.id}
                                    api={historyApi}
                                    paused={!inViewer}
                                    actions={dtScope === "group" ? undefined : historyActions}
                                />
                            ) : null
                        ) : panel.type === "femRunnerLogs" ? (
                            digitalTwinSelected ? (
                                <FemRunnerPanel
                                    key={digitalTwinSelected.id}
                                    groupId={digitalTwinSelected.groupId}
                                    digitalTwinId={digitalTwinSelected.id}
                                    auth={layoutAuth}
                                    canCancel={canSaveLayout && viewerRole.femModelsEdit}
                                    paused={!inViewer}
                                />
                            ) : null
                        ) : (panel.type === "health" || panel.type === "pipelineLogs") && digitalTwinSelected ? (
                            dtScope !== "group" ? (
                                <OrganizationScopeNotice />
                            ) : panel.type === "health" ? (
                                <HealthPanel
                                    groupId={digitalTwinSelected.groupId}
                                    digitalTwinId={digitalTwinSelected.id}
                                    load={loadControlRoom}
                                    paused={!inViewer}
                                    live={controlRoomLive}
                                />
                            ) : (
                                <PipelineLogsPanel
                                    groupId={digitalTwinSelected.groupId}
                                    digitalTwinId={digitalTwinSelected.id}
                                    load={loadControlRoom}
                                    loadLogs={loadControlRoomLogs}
                                    paused={!inViewer}
                                    live={controlRoomLive}
                                />
                            )
                        ) : panel.type === "assetState" && dtScope === "group" && digitalTwinSelected ? (
                            <GroupAssetStatePanel
                                groupId={digitalTwinSelected.groupId}
                                digitalTwinId={digitalTwinSelected.id}
                                load={loadControlRoom}
                                paused={!inViewer || editingPanelId !== null}
                                live={controlRoomLive}
                                settings={settingsOfPanel(panel)}
                            />
                        ) : panel.type === "assetState" ? (
                            digitalTwinSelected ? (
                                <AssetStatePanel
                                    panel={panel}
                                    groupId={digitalTwinSelected.groupId}
                                    digitalTwinId={digitalTwinSelected.id}
                                    load={loadAssetState}
                                    paused={!inViewer || editingPanelId !== null}
                                    live={assetStateLive}
                                />
                            ) : null
                        ) : panel.type === "chart" ? (
                            digitalTwinSelected ? (
                                <PageClock clock={refreshClock} time={pageTime}>
                                    {(pageRange, refreshTick) => (
                                        <ChartPanel
                                            panel={panel}
                                            groupId={digitalTwinSelected.groupId}
                                            options={chartSeriesChoices}
                                            fetchSeries={chartFetch}
                                            pageRange={pageRange}
                                            refreshTick={refreshTick}
                                            paused={!inViewer || editingPanelId !== null}
                                        />
                                    )}
                                </PageClock>
                            ) : null
                        ) : panel.type === "picture" ? (
                            <PictureView
                                file={panel.file}
                                fit={panel.fit}
                                bindings={panel.bindings}
                                store={storesOfPanel(panel).live}
                                load={pictureFiles?.load}
                                subscribe={pictureFiles?.subscribe}
                                clockKey={panelScope(currentSlide.id, panel)}
                                speed={panel.playbackSpeed}
                            />
                        ) : panel.type === "markdown" ? (
                            <ActionContext.Provider value={actionContextOf(panel)}>
                                <MarkdownView text={panel.text ?? ""} store={storesOfPanel(panel).live} name={currentSlide.title} actions={panel.actions} />
                            </ActionContext.Provider>
                        ) : panel.type === "map" ? (
                            <MapView
                                options={panel.map ?? defaultMap()}
                                baseMaps={baseMaps.maps}
                                baseMapsLoaded={baseMaps.loaded}
                                store={storesOfPanel(panel).live}
                                assets={mapAssets}
                                fleet={fleet}
                                fleetNow={fleetNow}
                                label={panel.title ?? "Map"}
                                geoSets={geoSets.sets}
                                paused={!inViewer || editingPanelId !== null}
                            />
                        ) : panel.type === "dataChart" ? (
                            <DataChartView
                                data={panel.data}
                                store={storesOfPanel(panel).data}
                                label={panel.title ?? "Data chart"}
                                clockKey={panelScope(currentSlide.id, panel)}
                            />
                        ) : panel.type === "image" ? (
                            <ImageFrame frameStore={frameStore} source={panel.source ?? ANY_IMAGE_SOURCE} mode={panel.display === "photo" ? "photo" : "video"} />
                        ) : viewerHasModel && digitalTwinGltfData.slideId === panelScope(currentSlide.id, panel) && modelScopeInUse === digitalTwinGltfData.slideId ? (
                            <>
                                <ModelSlot host={modelHost} right={modelSettingsView && !workspacePhone ? MODEL_SETTINGS_INSET : undefined} />
                                {modelSettingsView}
                                {newModelNotice}
                                {femStatusNotice}
                            </>
                        ) : modelPanelInUse?.id !== panel.id ? (
                            // the model of another frame of the canvas
                            <OtherFrameNotice kind="model" />
                        ) : (
                            <>
                            <EmptyModelPanel
                                loading={slideModelLoading}
                                error={slideModelError}
                                busy={viewerDataBusy}
                                onLoad={canSaveLayout && !editingLayout ? () => slideModelInput.current?.click() : undefined}
                                onLoadFem={canSaveLayout && !editingLayout ? () => slideFemInput.current?.click() : undefined}
                                onDropFiles={(files, kind) => void onViewerDataFiles(files, kind)}
                                editing={editingLayout}
                                pipelineModel={pipelineModel(null)}
                                serverJob={serverJobOf(panelScope(currentSlide.id, panel))}
                            />
                            {slideModelLoading === null && newModelNotice}
                            </>
                        )
                    }
                />
                )}
                {state.activeViewer === "pipeline" && (
                    <PipelineErrorBoundary resetKey={dtUid}>
                    <PipelineTabBar
                        pipeline={seenPipeline}
                        levels={viewerRole.tabs}
                        status={pipelineTabStatus}
                        top={panelsTop}
                        left={paletteWidth}
                        right={logsShown ? pipelineLogsWidth + VIEWER_GAP : viewerRightInset}
                        onShow={showPipelineTab}
                        onAdd={(tabClass) => setPipeline((p) => addTab(p, newTab(freeTabName(p.tabs, tabClass), tabClass)))}
                        onRename={handleRenamePipelineTab}
                        onAction={handlePipelineTab}
                        onActionRuns={() => setShowActionRuns(true)}
                    />
                    {showActionRuns && digitalTwinSelected && (
                        <ActionRunsDialog
                            load={() => loadActionRuns(digitalTwinSelected.groupId, digitalTwinSelected.id, layoutAuth)}
                            onClose={() => setShowActionRuns(false)}
                        />
                    )}
                    {comparedTab && (
                        <TabChangesDialog
                            name={comparedTab.name}
                            isNew={!comparedTab.before}
                            changes={tabChanges(comparedTab.before, comparedTab.after)}
                            onClose={() => setTabCompared(null)}
                        />
                    )}
                    {limiting && (
                        <LimitTabsDialog
                            tabs={limiting.tabs}
                            onClose={() => setLimiting(null)}
                            onDeploy={() => {
                                setLimiting(null);
                                handleDeployPipeline(limiting.only);
                            }}
                        />
                    )}
                    {tabToView && (
                        <ViewTabDialog
                            pipeline={pipeline}
                            tabUid={tabToView}
                            onClose={() => setTabToView(null)}
                            onMove={(toUid) => {
                                setPipeline((p) => changeToView(p, tabToView, toUid || undefined));
                                setTabToView(null);
                            }}
                        />
                    )}
                    {noTabShown ? (
                        <NoTabsNotice role={viewerRole.name} />
                    ) : (
                    <ReactFlowProvider key={`${activeTab.tabUid} ${viewerRole.tabs[activeTab.class]}`}>
                        <Flow
                            natsClient={natsClient}
                            natsConnectionStatus={connectionStatus}
                            natsSubjectsData={digitalTwinGltfData.natsSubjectsData}
                            assetS3Folders={assetS3Folders}
                            digitalTwinSelected={digitalTwinSelected}
                            orgSelected={dtOrg}
                            groupSelected={dtGroup}
                            nodes={activeTab.nodes}
                            edges={activeTab.edges}
                            setNodes={pipelineTabs.setNodes}
                            setEdges={pipelineTabs.setEdges}
                            handlePipelineUiChanged={pipelineTabs.markChanged}
                            allNodes={allPipelineNodes}
                            history={pipelineTabs.history}
                            memoryKey={pipelineTabKey(dtUid, activeTab.tabUid)}
                            topInset={TAB_BAR_HEIGHT}
                            isViewTab={activeTab.class === "View"}
                            importPipelineRef={pipelineImportRef}
                            focusNodeRef={flowFocusRef}
                            readOnly={!reaches(viewerRole, activeTab.class, "edit")}
                            mayInject={reaches(viewerRole, activeTab.class, "run") && reaches(viewerRole, "Operate", "run")}
                        />
                    </ReactFlowProvider>
                    )}
                    </PipelineErrorBoundary>
                )}


                {state.activeViewer === "fem" && viewerRole.femModels && digitalTwinSelected && (
                    <Suspense fallback={null}>
                        <FemModelsView
                            key={digitalTwinSelected.id}
                            groupId={digitalTwinSelected.groupId}
                            digitalTwinId={digitalTwinSelected.id}
                            canEdit={canSaveLayout && viewerRole.femModelsEdit}
                            auth={layoutAuth}
                            top={panelsTop}
                            slides={modelSlides}
                            opened={openedFemModel}
                            onNewSlide={addSlideForResults}
                            onOpenSlide={(scope) => {
                                goToSlide(slideOfScope(scope));
                                handlers.handleSetActiveViewer("3D");
                            }}
                        />
                    </Suspense>
                )}
                {state.activeViewer === "3D" && viewerRole.femModels && digitalTwinSelected && (slideModelInfo?.femModels ?? []).length > 0 && (
                    <Suspense fallback={null}>
                        <StaleResultsNotice
                            key={digitalTwinSelected.id}
                            groupId={digitalTwinSelected.groupId}
                            digitalTwinId={digitalTwinSelected.id}
                            scope={modelScopeInUse}
                            files={(slideModelInfo?.femModels ?? []).map((m) => `${m.name} ${m.gltfFileName} ${JSON.stringify(m.femResults)}`).join("|")}
                            auth={layoutAuth}
                        />
                    </Suspense>
                )}

                {/* the subjects of the twin the NATS server refuses to the user */}
                <NatsPermissionNotice top={panelsTop} />
                {/* Header */}
                <Header
                    isAssistantPanelOpen={state.isAssistantPanelOpen}
                    isNatsConnected={connectionStatus === "Connected"}
                    digitalTwinState={state.digitalTwinState}
                    activeViewer={state.activeViewer}
                    showOnlyPipelineViewer={showOnlyPipelineViewer}
                    handleAssistantPanelOpenAndClose={handlers.handleAssistantPanelOpenAndClose}
                    handleToggleActiveViewer={handlers.handleToggleActiveViewer}
                    handleSetActiveViewer={handlers.handleSetActiveViewer}
                    handlePipelineLogsOpen={handlers.handlePipelineLogsOpen}
                    handleDigitalTwinStateShield={handlers.handleDigitalTwinStateShield}
                    handleDeployPipeline={() => deploy()}
                    handleStopPipeline={handleStopPipeline}
                    handleFileUpload={handleFileUpload}
                    handleDownloadYamlFile={handleDownloadYamlFile}
                    selectedNodesCount={selectedNodesCount}
                    handleReinitiatePipeline={handleReinitiatePipeline}
                    isPipelineUiChanged={state.isPipelineUiChanged}
                    close3DViewer={handleClose3DViewer}
                    assetWithCameraSelected={assetWithCameraSelected}
                    pipelineStatus={pipelineStatus}
                    pipelineLeaderReplicaIndex={pipelineLeaderReplicaIndex}
                    digitalTwinName={digitalTwinSelected?.description || digitalTwinSelected?.digitalTwinUid}
                    digitalTwinType={digitalTwinSelected?.type}
                    assetName={assetName}
                    onOpenAssetSwitcher={onOpenAssetSwitcher}
                    workspaceControls={
                        <>
                        {state.activeViewer === "3D" && hasCharts && (
                            <TimePicker time={pageTime} onChange={changePageTime} onRefresh={refreshNow} compact={workspacePhone} />
                        )}
                        <SoundToggle visible={state.activeViewer === "3D" && twinLiveTopics.includes(SOUND_TOPIC)} enabled={viewerSound.enabled} onToggle={viewerSound.toggle} />
                        {digitalTwinSelected && (viewAs || (groupAccess?.role === "Admin" && state.activeViewer === "3D" && !editingLayout && !workspacePhone)) && (
                            <ViewAsMenu groupId={digitalTwinSelected.groupId} auth={layoutAuth} viewAs={viewAs} onChange={changeViewAs} />
                        )}
                        <WorkspaceControls
                            visible={state.activeViewer === "3D" && !editingLayout && !workspacePhone}
                            canSave={canSaveLayout}
                            origin={layoutOrigin}
                            onEdit={startLayoutEdit}
                            onRestore={restoreLayout}
                            onDownloadConfig={() => void downloadConfig()}
                            downloadImages={configImageNames.length}
                            onLoadConfig={(file) => void openConfigFile(file)}
                            dataMenu={
                                <ViewerDataMenu
                                    canEdit={canSaveLayout}
                                    busy={viewerDataBusy}
                                    status={{ configImages: configImageNames.length }}
                                    onLoadFiles={openViewerDataPicker}
                                    onDownloadAll={() => void downloadAllViewerData()}
                                    onDownloadPart={(part) => void downloadViewerDataPart(part)}
                                    onOpenConfigFile={(file) => void openConfigFile(file)}
                                />
                            }
                        />
                        </>
                    }
                    chatEnabled={chatEnabled}
                    chatUnread={chatUnread}
                    backgroundListening={backgroundOn && chatEnabled ? backgroundStatus : null}
                    onStopBackgroundListening={() => setBackgroundOn(false)}
                    backgroundWakePhrase={wakePhraseOf(digitalTwinSelected?.chatAssistantLanguage)}
                    assistantPanelWidth={assistantPanelShown ? assistantPanelWidth : 0}
                    logsWidth={logsShown ? pipelineLogsWidth : 0}
                    pipelineErrors={unseenPipelineErrors}
                    isPipelineLogsOpen={logsShown}
                    canSeePipelineLogs={canSeePipelineLogs}
                    viewerAvailable={viewerAvailable}
                    viewerHasModel={viewerHasModel}
                    onHeightChange={setTopBarHeight}
                    canEditPipeline={seesPipeline || !viewerAvailable}
                    canRunPipeline={runsPipeline}
                    canUsePipelineFile={reachesAll(viewerRole, "edit")}
                    canSeeFemModels={viewerRole.femModels}
                />

                {modelRemoval && (
                    <ModelRemovalDialog
                        lost={modelRemoval.lost}
                        onCancel={() => setModelRemoval(null)}
                        onConfirm={() => {
                            const { proceed } = modelRemoval;
                            setModelRemoval(null);
                            proceed();
                        }}
                    />
                )}
                {configLoad && (
                    <ViewerConfigDialog
                        fileName={configLoad.fileName}
                        result={configLoad.result}
                        refWarnings={
                            "error" in configLoad.result || !configLoad.result.layout
                                ? []
                                : [
                                      ...checkViewerConfigRefs(configLoad.result.layout, {
                                          series: chartOptions,
                                          imageSources: (digitalTwinGltfData?.natsSubjectsData ?? [])
                                              .map((data) => data.topicRef)
                                              .filter((ref) => DEVICE_IMAGE_SOURCE.test(ref)),
                                      }),
                                      ...(configLoad.images
                                          ? packageImageWarnings(configLoad.result.layout, configLoad.images, configLoad.twinImages ?? null).missing.map(
                                                (name) => `A Picture panel shows ${name}, which is neither in the zip nor in the twin.`,
                                            )
                                          : []),
                                  ]
                        }
                        images={
                            configLoad.images && !("error" in configLoad.result)
                                ? {
                                      summary: describePackageImages(configLoad.images),
                                      count: configLoad.images.length,
                                      replaces: packageImageWarnings(configLoad.result.layout, configLoad.images, configLoad.twinImages ?? null).replaces,
                                      ignored: configLoad.ignored ?? [],
                                  }
                                : undefined
                        }
                        onLoad={loadConfig}
                        onClose={() => setConfigLoad(null)}
                    />
                )}

                {/* The chat with the assistant, docked on the right of the Viewer */}
                {assistantPanelShown && digitalTwinSelected && (
                    <AssistantPanel
                        placement="side"
                        opts={opts}
                        setOpts={setOpts}
                        sensorObjects={state.sensorObjects}
                        sensorCollectionNames={state.sensorCollectionNames}
                        assetObjects={state.assetObjects}
                        assetCollectionNames={state.assetCollectionNames}
                        genericObjects={state.genericObjects}
                        genericObjectCollectionNames={state.genericObjectCollectionNames}
                        femSimulationObjects={femObjectsListed.objects}
                        femSimObjectCollectionNames={femObjectsListed.names}
                        femResultDates={state.femResultDates}
                        femResultNames={state.femResultNames}
                        {...femSizeProps}
                        digitalTwinSimulationFormat={digitalTwinGltfData.digitalTwinSimulationFormat}
                        getLastMeasurementsButtomLabel={state.getLastMeasurementsButtomLabel}
                        lockReadingButtomLabel={state.lockReadingButtomLabel}
                        handleGetLastMeasurementsButton={handlers.handleGetLastMeasurementsButton}
                        handleLockReadMeasurementsButtonClick={handlers.handleLockReadMeasurementsButtonClick}
                        chatContent={
                            <ChatAssistant
                                embedded
                                visible={chatVisible}
                                chatMessages={chatMessages}
                                setChatMessages={setChatMessages}
                                chatAssistantLanguage={digitalTwinSelected.chatAssistantLanguage}
                                chatAssistantSecondLanguage={digitalTwinSelected.chatAssistantSecondLanguage}
                                chatAssistantVoiceLanguage={digitalTwinSelected.chatAssistantVoiceLanguage}
                                handleRemoveChatAssistantHistory={handleRemoveChatAssistantHistory}
                                onStop={handleStopChat}
                                voiceService={chatVoiceService}
                                attachmentService={chatAttachmentService}
                                confirmationService={chatConfirmationService}
                            />
                        }
                        chatActive
                        chatOnly
                        width={assistantPanelWidth}
                        onResizeWidth={setChatWidth}
                        onClose={narrowScreen ? undefined : () => setState((prev) => ({ ...prev, isAssistantPanelOpen: false }))}
                        onBackToViewer={
                            narrowScreen
                                ? () => setState((prev) => ({ ...prev, isAssistantPanelOpen: false }))
                                : undefined
                        }
                    />
                )}

                {/* Pipeline logs (pipeline view only) */}
                {logsShown && (
                    <PipelineLogs
                        logMessages={logMessages}
                        setLogMessages={setLogMessages}
                        width={pipelineLogsWidth}
                        onResizeWidth={setLogsWidth}
                        onClose={() => setState((prev) => ({ ...prev, isPipelineLogsOpen: false }))}
                        canShowInFlow={canShowInFlow}
                        onShowInFlow={handleShowInFlow}
                    />
                )}

                {editingPanel?.type === "picture" && pictureFiles && (
                    <PictureEditor
                        panel={editingPanel}
                        store={slideLiveStore}
                        topics={liveTopics}
                        files={pictureFiles}
                        onApply={applyPanel}
                        onDiscard={() => setEditingPanelId(null)}
                    />
                )}
                {editingPanel?.type === "map" && (
                    <MapEditor
                        panel={editingPanel}
                        store={slideLiveStore}
                        topics={liveTopics}
                        baseMaps={baseMaps.maps}
                        baseMapsLoaded={baseMaps.loaded}
                        baseMapsError={baseMaps.error}
                        assets={mapAssets}
                        fleet={fleet}
                        fleetNow={fleetNow}
                        geoSets={geoSets.sets}
                        onApply={applyPanel}
                        onDiscard={() => setEditingPanelId(null)}
                    />
                )}
                {editingPanel?.type === "dataChart" && (
                    <DataChartEditor
                        panel={editingPanel}
                        store={dataChartStore}
                        topics={liveTopics}
                        assetState={!!digitalTwinSelected && dtScope !== "group"}
                        onApply={applyPanel}
                        onDiscard={() => setEditingPanelId(null)}
                    />
                )}
                <input
                    ref={viewerDataInputRef}
                    type="file"
                    multiple
                    hidden
                    accept=".zip,.glb,.gltf,.json"
                    data-testid="viewer-data-files"
                    onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = "";
                        void onViewerDataFiles(files);
                    }}
                />
                <input
                    ref={slideModelInput}
                    type="file"
                    hidden
                    accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
                    data-testid="slide-model-file"
                    onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = "";
                        if (files.length > 0) void onViewerDataFiles(files, "model");
                    }}
                />
                <input
                    ref={slideFemInput}
                    type="file"
                    hidden
                    multiple
                    accept={FEM_FILES}
                    data-testid="slide-fem-file"
                    onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = "";
                        if (files.length > 0) void onViewerDataFiles(files, "fem");
                    }}
                />
                <input
                    ref={simulatorFormatInput}
                    type="file"
                    hidden
                    accept=".json,.yml,.yaml,application/json"
                    data-testid="simulator-format-file"
                    onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = "";
                        if (files.length > 0) void uploadSlideSimulatorFormat(files[0]);
                    }}
                />
                {viewerDataLoad && (
                    <ViewerDataLoadDialog
                        set={viewerDataLoad.set}
                        source={viewerDataLoad.source}
                        states={viewerDataStates}
                        onLoad={(items) => void loadViewerData(items)}
                        onClose={() => {
                            setViewerDataLoad(null);
                            setViewerDataStates(null);
                        }}
                    />
                )}
                {editingPanel?.type === "orgOverview" && (
                    <OrgOverviewEditor panel={editingPanel} onApply={applyPanel} onDiscard={() => setEditingPanelId(null)} />
                )}
                {editingPanel?.type === "assetState" && digitalTwinSelected && dtScope === "group" && (
                    // a control room: the paths and the preview of the group's assets (its own asset is virtual)
                    <GroupAssetStateEditor
                        panel={editingPanel}
                        groupId={digitalTwinSelected.groupId}
                        digitalTwinId={digitalTwinSelected.id}
                        load={loadControlRoom}
                        live={controlRoomLive}
                        onApply={applyPanel}
                        onDiscard={() => setEditingPanelId(null)}
                    />
                )}
                {editingPanel?.type === "assetState" && digitalTwinSelected && dtScope !== "group" && (
                    <AssetStateEditor
                        panel={editingPanel}
                        groupId={digitalTwinSelected.groupId}
                        digitalTwinId={digitalTwinSelected.id}
                        load={loadAssetState}
                        onApply={applyPanel}
                        onDiscard={() => setEditingPanelId(null)}
                    />
                )}
                {editingPanel?.type === "markdown" && (
                    <MarkdownEditor
                        panel={editingPanel}
                        store={slideLiveStore}
                        topics={liveTopics}
                        pipelineActions={twinActions}
                        onApply={applyPanel}
                        onDiscard={() => setEditingPanelId(null)}
                    />
                )}
                {editingPanel && editingPanel.type === "chart" && digitalTwinSelected && (
                    <PageClock clock={refreshClock} time={pageTime}>
                        {(pageRange, refreshTick) => (
                            <PanelEditor
                                panel={editingPanel}
                                groupId={digitalTwinSelected.groupId}
                                chartOptions={chartSeriesChoices}
                                fetchSeries={chartFetch}
                                pageRange={pageRange}
                                refreshTick={refreshTick}
                                timeControls={<TimePicker time={pageTime} onChange={changePageTime} onRefresh={refreshNow} compact />}
                                onApply={applyPanel}
                                onDiscard={() => setEditingPanelId(null)}
                            />
                        )}
                    </PageClock>
                )}
            </CanvasContainer>
        </>
    );
};

// the state of a 3D model, kept for its scope while another one is shown
interface ModelSnapshot {
    sensors?: Record<string, SensorState>;
    assets?: Record<string, AssetState>;
    generic?: Record<string, GenericObjectState>;
    fem?: FemSimulationObjectState[];
}

// The Viewer with the 3D model of the slide it shows: each slide of the twin has its own (slideModel.ts). The scene
// says which slide it shows; the model is read (browser storage, else admin_api) and given to it with the twin's data.
const DigitalTwin3DViewer: FC<Viewer3DProps> = (props) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const twin = props.digitalTwinSelected;
    // the slide remembered for this twin: its model starts loading at once
    const [slide, setSlide] = useState<string | null>(() => getViewerMemory(twin?.digitalTwinUid ?? "").workspaceSlide ?? null);
    const source = useMemo(
        () =>
            twin
                ? {
                      digitalTwinUid: twin.digitalTwinUid,
                      groupId: twin.groupId,
                      digitalTwinId: twin.id,
                      auth: { accessToken, refreshToken, authDispatch },
                  }
                : null,
        [twin, accessToken, refreshToken, authDispatch],
    );
    // the models the pipeline saved since the twin was opened, once they are shown (they go when it is read again)
    const [fresh, setFresh] = useState<{ of: unknown; models: Record<string, SlideModelInfo> } | null>(null);
    const opened = props.digitalTwinGltfData;
    const base = useMemo(
        () => (fresh && fresh.of === opened ? { ...opened, slideModels: { ...opened.slideModels, ...fresh.models } } : opened),
        [opened, fresh],
    );
    const onShowNewModel = async (scope: string, emptied = false): Promise<boolean> => {
        if (!source) return false;
        try {
            const info = (await fetchSlideModels(source, source.auth))[scope];
            if (!hasSlideModel(info) && emptied) {
                const none: SlideModelInfo = { gltfFileName: "", gltfFileDate: "", gltfFileSize: 0, femResults: 0 };
                setFresh((prev) => ({ of: opened, models: { ...(prev?.of === opened ? prev.models : {}), [scope]: none } }));
                return true;
            }
            if (!hasSlideModel(info)) throw new Error("the slide has no model");
            // read before it is shown: the one shown stays meanwhile
            await loadSlideModel(source, scope, info);
            setFresh((prev) => ({ of: opened, models: { ...(prev?.of === opened ? prev.models : {}), [scope]: info } }));
            return true;
        } catch (e) {
            toast.error(`The new 3D model could not be shown: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    };
    const { data: withModel, loading, error } = useSlideModel(base, slide, source);
    // the simulator of the slide shown: its own format, or the twin's
    const [slideFormat, setSlideFormat] = useState<Record<string, SimulatorParameter> | null>(null);
    const data = useMemo(
        () =>
            slideFormat
                ? { ...withModel, digitalTwinSimulationFormat: slideFormat as any, twinSimulationFormat: withModel.digitalTwinSimulationFormat }
                : withModel,
        [withModel, slideFormat],
    );
    return (
        <DigitalTwin3DViewerScene
            {...props}
            digitalTwinGltfData={data}
            onShownSlide={setSlide}
            onShowNewModel={onShowNewModel}
            onSlideSimulatorFormat={setSlideFormat}
            slideModelLoading={loading}
            slideModelError={error}
        />
    );
};

export default DigitalTwin3DViewer;
import * as THREE from "three";
import {
    IDigitalTwinGltfData,
    SensorState,
    AssetState,
    GenericObjectState,
    FemSimulationObjectState,
    ObjectVisibilityState,
    FemSimObjectVisibilityState,
} from "../ViewerTools/ViewerUtils";
import { IAssetObject, IFemSimulationObject, IGenericObject, ISensorObject } from "../Main/Model";
import { IDigitalTwin } from "../../TableColumns/digitalTwinsColumns";
import { IResultRenderInfo } from "../Main/Model";
import { McpToolCall } from "../ChatAssitant/ChatAssistant";
import { IOrgOfGroupsManaged } from "../../TableColumns/orgsOfGroupsManagedColumns";
import { IGroupManaged } from "../../TableColumns/groupsManagedColumns";
import IAssetS3Folder from "../../TableColumns/assetS3FolderColumns";

// The tabs of a digital twin. "3D": the Viewer page; "fem": its FEM models (FemModels/)
export type ActiveViewer = "3D" | "pipeline" | "fem";

export interface SelectedObjectInfo {
    type: string;
    name: string;
    topicId: string;
}

export interface Viewer3DProps {
    digitalTwinSelected: IDigitalTwin | null;
    digitalTwinGltfData: IDigitalTwinGltfData;
    assetS3Folders: IAssetS3Folder[];
    orgSelected: IOrgOfGroupsManaged | null;
    groupSelected: IGroupManaged | null;
    close3DViewer: () => void;
    fetchFemResFileWorker: Worker;
    refreshDigitalTwins: () => void;
    assetWithCameraSelected: boolean;
    // asset of the twin (its name is shown on the asset switcher button)
    assetName?: string;
    // opens the asset switcher (Ctrl K)
    onOpenAssetSwitcher?: () => void;
    // opens the twin again (its 3D model, its data and its layout), after its Viewer data changed
    onReloadDigitalTwin?: () => void;
}

export interface ViewerState {
    // UI state
    isAssistantPanelOpen: boolean;
    isChatAssistantOpen: boolean;
    isPipelineLogsOpen: boolean;
    showDtSimulatorModal: boolean;
    activeViewer: ActiveViewer;

    // Digital Twin state
    digitalTwinState: string;
    digitalTwinSimulatorSendData: boolean;
    generalTransparencyIndex: number;

    // Objects state
    sensorObjects: ISensorObject[];
    sensorCollectionNames: string[];
    assetObjects: IAssetObject[];
    assetCollectionNames: string[];
    genericObjects: IGenericObject[];
    genericObjectCollectionNames: string[];
    femSimulationObjects: IFemSimulationObject[];
    femSimObjectCollectionNames: string[];

    // Initial states
    initialSensorsState: Record<string, SensorState> | null;
    initialAssetsState: Record<string, AssetState> | null;
    initialGenericObjectsState: Record<string, GenericObjectState> | null;
    initialFemSimObjectsState: FemSimulationObjectState[];
    initialDigitalTwinSimulatorState: Record<string, number | string>;

    // Visibility states
    initialGenericObjectsVisibilityState: Record<string, ObjectVisibilityState> | null;
    initialSensorsVisibilityState: Record<string, ObjectVisibilityState> | null;
    initialAssetsVisibilityState: Record<string, ObjectVisibilityState> | null;
    initialFemSimObjectsVisibilityState: Record<string, FemSimObjectVisibilityState> | null;

    // FEM simulation state
    femSimulationGeneralInfo: Record<string, IResultRenderInfo> | null;
    femMinValues: number[];
    femMaxValues: number[];
    femResultDates: string[];
    femResultFileNames: string[];
    femResultNames: string[];
    femResultData: any;
    // the model (modelKey) that femResultData is of
    femResultModel?: string;
    femResultLoaded: boolean;
    femResFilesLastUpdate: Date;

    // Button labels
    lockReadingButtomLabel: string;
    getLastMeasurementsButtomLabel: string;

    // Renderer
    legendRenderer: THREE.WebGLRenderer | null;

    // Pipeline state
    isPipelineUiChanged: boolean;
}

export interface ViewerOptions {
    // one-click lighting (Utils/lighting.ts LIGHTING_PRESETS) or "custom" once a lighting option is changed
    lightingPreset: string;
    environment: string;
    environmentIntensity: number;
    // degrees around the vertical axis
    environmentRotation: number;
    // the environment as the background, blurred by backgroundBlur (0-1)
    environmentBackground: boolean;
    backgroundBlur: number;
    // neutral, agx, aces or linear
    toneMapping: string;
    exposure: number;
    // directional light; it can follow the camera (lit from the viewer's side)
    keyLight: boolean;
    keyLightIntensity: number;
    keyLightFollowsCamera: boolean;
    // soft shadow under the model
    contactShadows: boolean;
    // screen-space ambient occlusion (N8AO)
    ambientOcclusion: boolean;
    // glow of emissive and very bright surfaces
    bloom: boolean;
    bloomIntensity: number;
    // glass and liquids (KHR_materials_transmission) as thin sheets: their model thickness is ignored
    thinGlass: boolean;
    // the camera: "orthographic" (no perspective: sizes do not change with the distance) or "perspective"
    cameraProjection: string;
    // vertical field of view of the perspective camera, degrees
    cameraFov: number;
    ambientLight: boolean;
    ambientLightIntensity: number;
    spotLight: boolean;
    spotLightPower: number;
    showSpotLightHelper: boolean;
    pointLight: boolean;
    pointLightPower: number;
    showPointLightHelper: boolean;
    showAxes: boolean;
    axesScale: number;
    showShadows: boolean;
    sensorsOpacity: number;
    highlightAllSensors: boolean;
    showAllSensorsMarker: boolean;
    // markers of the sensors that other objects hide from the camera: shown (true) or hidden
    showOccludedSensorMarkers?: boolean;
    hideAllSensors: boolean;
    // the triangles of their models drawn over them (Objects/meshLines.ts)
    showAllSensorsMesh?: boolean;
    sensorsVisibilityState: Record<string, ObjectVisibilityState>;
    assetsOpacity: number;
    highlightAllAssets: boolean;
    hideAllAssets: boolean;
    showAllAssetsMesh?: boolean;
    assetsVisibilityState: Record<string, ObjectVisibilityState>;
    animatedObjectsOpacity: number;
    highlightAllAnimatedObjects: boolean;
    hideAllAnimatedObjects: boolean;
    animatedObjectsVisibilityState: Record<string, ObjectVisibilityState>;
    genericObjectsOpacity: number;
    genericObjectsShowDeepObjects: boolean;
    highlightAllGenericObjects: boolean;
    hideAllGenericObjects: boolean;
    showAllGenericObjectsMesh?: boolean;
    genericObjectsVisibilityState: Record<string, ObjectVisibilityState>;
    femSimulationObjectsOpacity: number;
    highlightAllFemSimulationObjects: boolean;
    hideAllFemSimulationObjects: boolean;
    femSimulationObjectsVisibilityState: Record<string, FemSimObjectVisibilityState>;
    hideFemSimulationLegend: boolean;
    femSimulationResult: string;
    femResultDate: string;
    showFemSimulationDeformation: boolean;
    // the bar that plays the results: undefined, shown when they have steps (instants, the steps of a path, a mode that
    // vibrates); true, also those of a single state, scaled from 0 to 1 (Objects/femAnimation.ts)
    showFemAnimation?: boolean;
    // the loads and the supports of a FEM model (pipelines fem): undefined, shown (on the surface of the solids of the
    // bars, or on their axis when they are lines); true or false, as the user chose
    showFemLoads?: boolean;
    showFemSupports?: boolean;
    // the reactions of a static result, their forces (green arrows) and their moments (purple arcs): shown only when true
    showFemForceReactions?: boolean;
    showFemMomentReactions?: boolean;
    // a body that turns (the load spin of go.fem) is drawn turning: undefined, it is; false, as the user chose
    showFemRotation?: boolean;
    femSimulationDefScale: number;
    // the size of the bars next to a diagram, of the model of each scope (a slide, a frame): % of the size of the mesh
    femBarSizes: Record<string, number>;
    // and that of its diagrams: a power of ten
    femDiagramScales: Record<string, number>;
    showAllFemSimulationMeshes: boolean;
    // how each FEM model of the slide besides the main one is shown, by name (Main/femModels.ts, FemModelsExtra.tsx)
    femModelOptions?: Record<string, Partial<FemModelView>>;
    femElemLabels: number[];
    femNodeLabels: number[];
    digitalTwinSimulatorState: Record<string, number | string>;
    numWebWorkers: number;
    enableWebWorkes: boolean;
    logElapsedTime: boolean;
}

// How a FEM model of a slide besides its main one is shown: its own result, results file, deformation and legend
export interface FemModelView {
    femSimulationResult: string;
    // "-": the newest
    femResultDate: string;
    showFemSimulationDeformation: boolean;
    femSimulationDefScale: number;
    hideFemSimulationLegend: boolean;
    hide: boolean;
    showMesh: boolean;
}

export interface INatsClientOptions {
  clientId: string;
  port: number;
  username: string;
  accessToken: string;
}

export interface ChatMessage {
    userName: string;
    message: string;
    sender: "user" | "assistant" | "system";
    mcpToolCalls: McpToolCall[];
    time: string;
    // gráficas dibujadas por pipelines para la respuesta (sensor-chart)
    charts?: { id?: string; title: string; mimeType: string; data: string }[];
    // "pipeline": pregunta de voz (sensor "Mobile audio", nota de voz de Telegram) transcrita en el pipeline, que
    // ya la ha enviado al AI Agent: el visor solo la muestra
    source?: "pipeline";
    // chat bilingüe: el mensaje en el otro idioma (ChatAssitant/chatLanguages.ts)
    translation?: { language: string; translatedLanguage: string; message: string };
    // pregunta llegada por un canal del chat: "mobile", "telegram"
    via?: string;
    // imágenes adjuntas a la pregunta (en el bucket; ChatAssitant/chatAttachments.ts)
    attachments?: { file: string; name: string; mimeType: string; size: number }[];
    // un atajo del chat (ChatAssitant/chatShortcuts.ts) y lo que ha hecho el visor: no van al AI Agent
    shortcut?: boolean;
}

export interface IPipelineNode {
    id: string;
    type: string;
    position: {
        x: number;
        y: number;
    };
    data: {
        label: string;
        nodeUid: string;
        numOutputs: number;
        debug: string;
        settings: Record<string, any>;
    };
}

export interface IPipelineEdge {
    id: string;
    source: any;
    target: any;
    sourceHandle: string;
}

export interface NodeWireData {
    nodeEndUid: string;
    outputIndex: number;
}
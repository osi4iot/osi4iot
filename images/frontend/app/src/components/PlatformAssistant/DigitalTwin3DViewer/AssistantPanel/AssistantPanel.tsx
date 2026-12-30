// The assistant panel, in two places:
// - placement "panel": the settings of the 3D model, over the model in its own panel (the gear of the 3D model
//   panel): scene, collections, FEM objects, system and, for the group's editors and administrators,
//   the model's files (filesContent). Everybody can change the view; what is saved for the twin (the lighting) is
//   for the editors and administrators.
// - placement "side" (chatOnly): the chat with the assistant, docked on the right of the Viewer.
// (It replaced the react-dat-gui panel.)
import { barSizeOf, diagramScaleOf, type FemSizes, listedResults, MAX_BAR_SIZE, MAX_DIAGRAM_SCALE, MIN_BAR_SIZE, resultIn } from "../Objects/femDisplay";
import { FEM_MATERIAL_LABELS, FEM_MATERIALS, type FemLook, femLookOf, type FemMaterialName, MAX_TEXTURE_SCALE, sameFemLook } from "../Objects/femLook";
import { femMaterialColor } from "../Objects/femMaterials";
import { FC, ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import FemPlacementFields, { type FemPlacementProps } from "./FemPlacementFields";
import styled from "styled-components";
import {
    ArrowLeft,
    Cpu,
    Eye,
    EyeOff,
    Grid2x2,
    Grid3x3,
    Axis3d,
    Cuboid,
    Layers,
    Lightbulb,
    MapPin,
    MessageSquare,
    Radio,
    RotateCcw,
    Save,
    Search,
    SlidersHorizontal,
    Sun,
    Wrench,
    X,
    FolderCog,
} from "lucide-react";
import { scrollbarStyle } from "../../../Tools/FormTools";

import type { FemModelView, ViewerOptions } from "../Types/types";
import { femModelViewOf, femSourceLabel } from "../Main/femModels";
import { DEFAULT_VIEWER_OPTIONS, ENVIRONMENT_OPTIONS } from "../Utils/constants";
import {
    ENVIRONMENTS,
    LIGHTING_KEYS,
    LIGHTING_PRESET_OPTIONS,
    LightingOptions,
    TONE_MAPPINGS,
    environmentCanBeBackground,
    lightingPresetLabel,
    presetOptions,
    withLightingChange,
} from "../Utils/lighting";
import { sendCameraCommand } from "../Utils/cameraControl";
import { clonePlain, withOptionAt } from "./optionsUpdate";
import {
    CollectionRow,
    ColorField,
    GroupLabel,
    IconToggle,
    PrimaryButton,
    SecondaryButton,
    Section,
    SelectField,
    SliderField,
    SwitchRow,
    focusRing,
    panelColors as c,
} from "./controls";

export const ASSISTANT_PANEL_WIDTH = 360;
export const VIEWER_GAP = 12;
// Con el chat el panel lateral es más ancho, para que quepan las fórmulas y tablas del asistente; el ancho no
// cambia al pasar de una pestaña a otra
export const ASSISTANT_PANEL_CHAT_WIDTH = 600;
export const ASSISTANT_PANEL_MIN_WIDTH = 440;

// Ancho del panel con el chat que deja el usuario, acotado a la ventana
export const clampChatWidth = (width: number) =>
    Math.round(Math.max(ASSISTANT_PANEL_MIN_WIDTH, Math.min(width, Math.max(ASSISTANT_PANEL_MIN_WIDTH, window.innerWidth - 80))));

type TabId = "chat" | "scene" | "sensors" | "assets" | "objects" | "fem" | "simulator" | "system" | "files";
type SettingsTabId = Exclude<TabId, "chat">;

// Estado de la interfaz (última pestaña de ajustes, secciones y colecciones abiertas): se conserva al cerrar y
// volver a abrir. Si la pestaña activa es la del chat lo decide el visor (isChatAssistantOpen).
const uiMemory: { tab: SettingsTabId; open: Record<string, boolean> } = {
    tab: "scene",
    open: {
        lighting: true,
        keyLight: false,
        ambient: false,
        spot: false,
        point: false,
        effects: true,
        view: false,
        femResults: true,
        workers: true,
        simulator: true,
    },
};

// beside the 3D model, inside its panel, from top to bottom: the model narrows to its left (MODEL_SETTINGS_INSET),
// and with it the object information of its lower right corner. Never wider than 45 % of the panel.
const IN_PANEL_GAP = 8;
export const MODEL_SETTINGS_WIDTH = `min(${ASSISTANT_PANEL_WIDTH}px, 45%)`;
// what the model leaves on its right while its settings are open
export const MODEL_SETTINGS_INSET = `calc(${MODEL_SETTINGS_WIDTH} + ${2 * IN_PANEL_GAP}px)`;

const Panel = styled.aside<{ $inPanel?: boolean }>`
    position: absolute;
    top: ${({ $inPanel }) => ($inPanel ? IN_PANEL_GAP : VIEWER_GAP)}px;
    right: ${({ $inPanel }) => ($inPanel ? IN_PANEL_GAP : VIEWER_GAP)}px;
    bottom: ${({ $inPanel }) => ($inPanel ? IN_PANEL_GAP : VIEWER_GAP)}px;
    width: ${ASSISTANT_PANEL_WIDTH}px;
    transition: width 160ms ease;
    max-width: calc(100% - ${({ $inPanel }) => 2 * ($inPanel ? IN_PANEL_GAP : VIEWER_GAP)}px);
    display: flex;
    flex-direction: column;
    background-color: ${c.surface};
    backdrop-filter: blur(8px);
    border: 1px solid ${c.border};
    border-radius: 14px;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
    color: ${c.text};
    font-family: Roboto, "Helvetica Neue", Arial, sans-serif;
    overflow: hidden;
    z-index: ${({ $inPanel }) => ($inPanel ? 5 : 1000)};
    user-select: none;

    input,
    select {
        user-select: text;
    }
`;

const TabList = styled.div<{ $count: number }>`
    display: grid;
    grid-template-columns: repeat(${({ $count }) => $count}, minmax(0, 1fr));
    gap: ${({ $count }) => ($count >= 8 ? 0 : 2)}px;
    padding: ${({ $count }) => ($count >= 8 ? "6px 4px" : "6px")};

    /* con la pestaña del chat caben ocho pestañas en 360 px: letra algo menor para que no se corten */
    ${({ $count }) => ($count >= 8 ? "button { font-size: 10px; letter-spacing: -0.1px; }" : "")}
    border-bottom: 1px solid ${c.divider};
`;

// en el móvil: cierra el panel y deja el visor a la vista
const BackToViewerButton = styled.button`
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 40px;
    padding: 0 14px;
    border: none;
    border-bottom: 1px solid ${c.divider};
    background: transparent;
    color: ${c.text};
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    text-align: left;

    &:hover,
    &:focus-visible {
        background: rgba(255, 255, 255, 0.06);
    }

    svg {
        width: 18px;
        height: 18px;
        color: ${c.accent};
    }
`;

const Tab = styled.button<{ $selected: boolean }>`
    height: 52px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 0 2px;
    border: 0;
    border-radius: 8px;
    background-color: ${({ $selected }) => ($selected ? c.selected : "transparent")};
    box-shadow: ${({ $selected }) => ($selected ? `inset 0 -2px 0 ${c.accent}` : "none")};
    color: ${({ $selected }) => ($selected ? "#ffffff" : c.textMuted)};
    font: 500 11px Roboto, "Helvetica Neue", Arial, sans-serif;
    cursor: pointer;
    ${focusRing}

    &:hover {
        color: ${c.text};
        background-color: ${({ $selected }) => ($selected ? c.selected : c.hover)};
    }

    svg {
        width: 18px;
        height: 18px;
        flex: none;
    }

    span {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
`;

const ResizeEdge = styled.div<{ $active: boolean }>`
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 6px;
    cursor: ew-resize;
    z-index: 2;
    background: ${({ $active }) => ($active ? "rgba(61, 130, 240, 0.55)" : "transparent")};

    &:hover {
        background: rgba(61, 130, 240, 0.35);
    }
`;

const UnreadDot = styled.i`
    position: absolute;
    top: 8px;
    right: calc(50% - 16px);
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: ${c.accent};
    box-shadow: 0 0 0 2px ${c.surface};
`;

// El chat queda montado mientras el panel del asistente está abierto (se conservan el texto a medio escribir y el modo
// voz) y solo se oculta al cambiar a otra pestaña
const ChatPane = styled.div`
    flex: 1;
    min-height: 0;
    flex-direction: column;
    user-select: text;

    textarea {
        user-select: text;
    }
`;

const Body = styled.div`
    flex: 1;
    overflow-y: auto;
    padding: 8px 0 16px;
    ${scrollbarStyle}
`;

// the title of the panel and the button that closes it (the settings over the model; the chat alone)
const TitleBar = styled.div`
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 42px;
    padding: 0 6px 0 14px;
    border-bottom: 1px solid ${c.divider};
    font-size: 14px;
    font-weight: 500;

    svg {
        width: 16px;
        height: 16px;
        color: ${c.textMuted};
    }
    span {
        flex: 1;
    }
    button {
        width: 30px;
        height: 30px;
        display: flex;
        align-items: center;
        justify-content: center;
        border: none;
        border-radius: 7px;
        background: transparent;
        color: ${c.textMuted};
        cursor: pointer;
    }
    button:hover,
    button:focus-visible {
        background: ${c.hover};
        color: ${c.text};
    }
    button:disabled {
        opacity: 0.45;
        cursor: default;
    }
`;

// the camera views of the View section (Utils/cameraControl.ts)
const CAMERA_VIEW_BUTTONS: [string, string][] = [
    ["front", "Front"],
    ["right", "Right"],
    ["top", "Top"],
    ["iso", "Iso"],
    ["fit", "Fit"],
    ["reset", "Home"],
];

const ViewButtons = styled.div`
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    padding: 4px 6px 8px 28px;

    button {
        height: 30px;
        font-size: 12px;
    }
`;

const FilterBox = styled.label`
    display: flex;
    align-items: center;
    gap: 8px;
    height: 36px;
    margin: 4px 12px 0;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid ${c.border};
    background-color: ${c.field};

    &:focus-within {
        border-color: ${c.accent};
    }

    svg {
        width: 14px;
        height: 14px;
        color: ${c.textMuted};
        flex: none;
    }

    input {
        flex: 1;
        min-width: 0;
        border: 0;
        outline: none;
        background: transparent;
        color: ${c.text};
        font: 13px Roboto, "Helvetica Neue", Arial, sans-serif;
    }
`;

const CollectionList = styled.div`
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0 12px;
`;

const FemHint = styled.p`
    margin: 0;
    padding: 0 6px 8px 28px;
    font-size: 12px;
    line-height: 1.4;
    color: #9aa1aa;
`;

const EmptyText = styled.p`
    margin: 8px 18px;
    font-size: 12px;
    color: ${c.textMuted};
`;

// the displacements are multiplied, but not the gap they close: bodies that only touch are drawn one inside the other
const scalesContact = (resultNames: string[], logScale: number) => logScale > 0 && resultNames.includes("Contact_Pressure");
const CONTACT_SCALE_HINT =
    "With contact, a scale above 0 (×1) draws the bodies one inside the other, though they only touch: set it to 0 to see the contact.";

interface AssistantPanelProps {
    opts: ViewerOptions;
    setOpts: (updater: (prevOpts: ViewerOptions) => ViewerOptions) => void;
    sensorObjects: any[];
    sensorCollectionNames: string[];
    assetObjects: any[];
    assetCollectionNames: string[];
    genericObjects: any[];
    genericObjectCollectionNames: string[];
    femSimulationObjects: any[];
    femSimObjectCollectionNames: string[];
    femResultDates: string[];
    femResultNames: string[];
    // the scope of the model, if it has bars (lines unless a result of their own is shown): their size, and that of
    // the diagrams, is of each model
    femBarScope?: string;
    // the model has internal force diagrams: their scale
    femHasDiagrams?: boolean;
    // whether a diagram is drawn now (an internal force is the result chosen)
    femDiagramShown?: boolean;
    // the results can be animated: whether they have steps (then their bar is shown unless it is switched off), or are
    // of a single state (scaled from 0 to 1 when it is switched on)
    femAnimation?: "steps" | "scale";
    // the FEM model has its loads and supports drawn (pipelines fem): they can be shown or hidden
    femHasSymbols?: boolean;
    // the FEM model has the arrows of the forces of its reactions, and the arcs of their moments (a static result of pipelines fem)
    femHasForceReactions?: boolean;
    femHasMomentReactions?: boolean;
    // the body turns (the load spin)
    femTurns?: boolean;
    // the FEM collections with shells: their local axes can be shown
    femAxesCollections?: string[];
    // the FEM collections with bars: without a result, they can be drawn as the solids of their sections
    femBarCollections?: string[];
    // the sizes saved in its slide, and to save them for everyone (the group's editors and administrators)
    femSavedSizes?: FemSizes;
    // where the FEM models go in the scene (only with FEM models over a scene: Main/femScene.ts)
    femPlacement?: FemPlacementProps;
    // the main FEM model of the slide (Main/femModels.ts), named when there are others
    femMainModel?: string;
    // the other FEM models of the slide, each shown with its own options (opts.femModelOptions: Main/FemModelsExtra.tsx)
    femOtherModels?: { name: string; dates: string[]; resultNames: string[] }[];
    onSaveFemSizes?: (sizes: Required<FemSizes>) => void;
    savingFemSizes?: boolean;
    // how the meshes look without a result: what is saved in the slide, and to save it for everyone
    femSavedLooks?: Record<string, FemLook>;
    onSaveFemLooks?: (looks: Record<string, FemLook>) => void;
    digitalTwinSimulationFormat: Record<string, any>;
    getLastMeasurementsButtomLabel: string;
    lockReadingButtomLabel: string;
    handleGetLastMeasurementsButton: () => void;
    handleLockReadMeasurementsButtonClick: () => void;
    // Chat del asistente como una pestaña más (si el gemelo digital lo tiene habilitado)
    chatContent?: ReactNode;
    chatActive?: boolean;
    onChatActiveChange?: (active: boolean) => void;
    chatUnread?: boolean;
    // solo la pestaña del chat (vistas Pipeline e Imagen, sin ajustes del modelo 3D)
    chatOnly?: boolean;
    // ancho del panel (el mismo en todas las pestañas) y cambio de ancho arrastrando el borde izquierdo
    width?: number;
    onResizeWidth?: (width: number) => void;
    // en el móvil el panel tapa el visor: botón para cerrarlo y volver al visor (sin él, no se muestra)
    onBackToViewer?: () => void;
    // The twin's own lighting (Reset goes back to it) and saving the current lighting as the twin's own
    // (group administrators; without onSaveLighting the button is not shown)
    twinLighting?: LightingOptions;
    onSaveLighting?: () => void;
    savingLighting?: boolean;
    // over the 3D model in its panel, or docked on the right of the Viewer (the chat)
    placement?: "side" | "panel";
    // the button that closes it (the settings over the model)
    onClose?: () => void;
    // the model's files (3D model, FEM results): a tab for the group's editors and administrators
    filesContent?: ReactNode;
    // over the whole panel (a phone: beside the model it would be too narrow)
    fullWidth?: boolean;
}

type CollectionKind = "sensors" | "assets" | "objects" | "fem";

// Claves de ViewerOptions para "todas las colecciones" y para cada colección
const COLLECTION_KEYS: Record<
    CollectionKind,
    { opacity: string; highlight: string; hide: string; mesh: string; marker?: string; deep?: string; perCollection: string }
> = {
    sensors: {
        opacity: "sensorsOpacity",
        highlight: "highlightAllSensors",
        hide: "hideAllSensors",
        mesh: "showAllSensorsMesh",
        marker: "showAllSensorsMarker",
        perCollection: "sensorsVisibilityState",
    },
    assets: {
        opacity: "assetsOpacity",
        highlight: "highlightAllAssets",
        hide: "hideAllAssets",
        mesh: "showAllAssetsMesh",
        perCollection: "assetsVisibilityState",
    },
    objects: {
        opacity: "genericObjectsOpacity",
        highlight: "highlightAllGenericObjects",
        hide: "hideAllGenericObjects",
        mesh: "showAllGenericObjectsMesh",
        deep: "genericObjectsShowDeepObjects",
        perCollection: "genericObjectsVisibilityState",
    },
    fem: {
        opacity: "femSimulationObjectsOpacity",
        highlight: "highlightAllFemSimulationObjects",
        hide: "hideAllFemSimulationObjects",
        mesh: "showAllFemSimulationMeshes",
        perCollection: "femSimulationObjectsVisibilityState",
    },
};


const countByCollection = (objects: any[]) => {
    const counts: Record<string, number> = {};
    for (const obj of objects) {
        const name = obj?.collectionName ?? "General";
        counts[name] = (counts[name] ?? 0) + 1;
    }
    return counts;
};

export const AssistantPanel: FC<AssistantPanelProps> = ({
    opts,
    setOpts,
    sensorObjects,
    sensorCollectionNames,
    assetObjects,
    assetCollectionNames,
    genericObjects,
    genericObjectCollectionNames,
    femSimulationObjects,
    femSimObjectCollectionNames,
    femResultDates,
    femResultNames,
    femBarScope,
    femHasDiagrams,
    femDiagramShown,
    femAnimation,
    femHasSymbols = false,
    femHasForceReactions = false,
    femHasMomentReactions = false,
    femTurns = false,
    femAxesCollections = [],
    femBarCollections = [],
    femSavedSizes,
    femPlacement,
    femMainModel,
    femOtherModels = [],
    onSaveFemSizes,
    savingFemSizes = false,
    femSavedLooks,
    onSaveFemLooks,
    digitalTwinSimulationFormat,
    getLastMeasurementsButtomLabel,
    lockReadingButtomLabel,
    handleGetLastMeasurementsButton,
    handleLockReadMeasurementsButtonClick,
    chatContent,
    chatActive = false,
    onChatActiveChange,
    chatUnread = false,
    chatOnly = false,
    width = ASSISTANT_PANEL_WIDTH,
    onResizeWidth,
    onBackToViewer,
    twinLighting,
    onSaveLighting,
    savingLighting = false,
    placement = "side",
    onClose,
    filesContent,
    fullWidth = false,
}) => {
    const inPanel = placement === "panel";
    const [tab, setTab] = useState<SettingsTabId>(uiMemory.tab);
    const [resizing, setResizing] = useState(false);
    const [open, setOpen] = useState<Record<string, boolean>>(uiMemory.open);
    const [filter, setFilter] = useState("");

    useEffect(() => {
        uiMemory.tab = tab;
        uiMemory.open = open;
    }, [tab, open]);

    const tabs = useMemo(() => {
        const list: { id: TabId; label: string; title?: string; icon: ReactNode }[] = [];
        const hasChat = chatContent !== undefined && chatContent !== null;
        if (hasChat) list.push({ id: "chat", label: "Chat", title: "Chat with assistant", icon: <MessageSquare /> });
        if (chatOnly) return list;
        list.push({ id: "scene", label: "Scene", icon: <Sun /> });
        if (sensorObjects.length) list.push({ id: "sensors", label: "Sensors", icon: <Radio /> });
        if (assetObjects.length) list.push({ id: "assets", label: "Assets", icon: <Wrench /> });
        if (genericObjects.length) list.push({ id: "objects", label: "Generic", title: "Generic objects", icon: <Layers /> });
        if (femSimulationObjects.length) list.push({ id: "fem", label: "FEM", icon: <Grid3x3 /> });
        list.push({ id: "system", label: "System", icon: <Cpu /> });
        if (filesContent) list.push({ id: "files", label: "Files", title: "3D model and FEM results files", icon: <FolderCog /> });
        return list;
    }, [
        filesContent,
        chatContent,
        chatOnly,
        sensorObjects.length,
        assetObjects.length,
        genericObjects.length,
        femSimulationObjects.length,
    ]);

    const hasChatTab = tabs.some((t) => t.id === "chat");
    const activeTab: TabId =
        hasChatTab && (chatActive || chatOnly) ? "chat" : tabs.some((t) => t.id === tab) ? tab : "scene";

    const selectTab = (id: TabId) => {
        if (id === "chat") {
            onChatActiveChange?.(true);
            return;
        }
        setTab(id);
        setFilter("");
        if (chatActive) onChatActiveChange?.(false);
    };

    // Ancho del panel arrastrando su borde izquierdo
    const startResize = useCallback(
        (event: React.PointerEvent) => {
            if (!onResizeWidth) return;
            event.preventDefault();
            const startX = event.clientX;
            const startWidth = width;
            setResizing(true);
            const onMove = (e: PointerEvent) => onResizeWidth(clampChatWidth(startWidth + (startX - e.clientX)));
            const onUp = () => {
                setResizing(false);
                document.removeEventListener("pointermove", onMove);
                document.removeEventListener("pointerup", onUp);
                document.body.style.cursor = "";
                document.body.style.userSelect = "";
            };
            document.body.style.cursor = "ew-resize";
            document.body.style.userSelect = "none";
            document.addEventListener("pointermove", onMove);
            document.addEventListener("pointerup", onUp);
        },
        [onResizeWidth, width],
    );

    // a lighting option changed by hand makes the lighting preset "custom"
    const set = (path: string[], value: unknown) =>
        setOpts((prev) => withLightingChange(withOptionAt(prev, path, value), path[0]));
    const choosePreset = (preset: string) =>
        setOpts((prev) => ({ ...clonePlain(prev), ...presetOptions(preset) }) as ViewerOptions);
    const o = opts as unknown as Record<string, any>;
    const isOpen = (key: string, fallback = false) => open[key] ?? fallback;
    const toggle = (key: string, fallback = false) => setOpen((prev) => ({ ...prev, [key]: !(prev[key] ?? fallback) }));

    // Back to the twin's own lighting (or the default one), with the axes and helpers as they come by default
    const resetScene = () =>
        setOpts((prev) => {
            const lighting = (twinLighting ?? DEFAULT_VIEWER_OPTIONS) as unknown as Record<string, unknown>;
            const next = { ...clonePlain(prev) } as unknown as Record<string, unknown>;
            for (const key of LIGHTING_KEYS) next[key] = lighting[key];
            next.showSpotLightHelper = DEFAULT_VIEWER_OPTIONS.showSpotLightHelper;
            next.showPointLightHelper = DEFAULT_VIEWER_OPTIONS.showPointLightHelper;
            next.showAxes = DEFAULT_VIEWER_OPTIONS.showAxes;
            next.axesScale = DEFAULT_VIEWER_OPTIONS.axesScale;
            return next as unknown as ViewerOptions;
        });

    // ---------------------------------------------------------------- pestañas

    const envLabel = (value: string) => ENVIRONMENTS.find((e) => e.value === value)?.label ?? value;
    const toneLabel = (value: string) => TONE_MAPPINGS.find((t) => t.value === value)?.label ?? value;
    const hasEnvironment = opts.environment !== "none";
    const backgroundAvailable = environmentCanBeBackground(opts.environment);

    const sceneTab = () => (
        <>
            <Section title="Lighting" open={isOpen("lighting")} onToggle={() => toggle("lighting")}>
                <SelectField
                    id="assistant-panel-lighting-preset"
                    label="Preset"
                    value={opts.lightingPreset ?? "custom"}
                    options={LIGHTING_PRESET_OPTIONS}
                    optionLabel={lightingPresetLabel}
                    onChange={choosePreset}
                />
                <SelectField
                    id="assistant-panel-environment"
                    label="Environment"
                    value={opts.environment}
                    options={ENVIRONMENT_OPTIONS}
                    optionLabel={envLabel}
                    onChange={(value) => set(["environment"], value)}
                />
                <SliderField
                    id="assistant-panel-environment-intensity"
                    label="Environment intensity"
                    value={opts.environmentIntensity ?? 1}
                    min={0}
                    max={3}
                    step={0.05}
                    disabled={!hasEnvironment}
                    onChange={(v) => set(["environmentIntensity"], v)}
                />
                <SliderField
                    id="assistant-panel-environment-rotation"
                    label="Environment rotation"
                    unit="°"
                    value={opts.environmentRotation ?? 0}
                    min={0}
                    max={360}
                    step={5}
                    disabled={!hasEnvironment}
                    onChange={(v) => set(["environmentRotation"], v)}
                />
                <SwitchRow
                    label="Environment as background"
                    checked={!!opts.environmentBackground}
                    disabled={!backgroundAvailable}
                    onChange={(v) => set(["environmentBackground"], v)}
                />
                <SliderField
                    id="assistant-panel-background-blur"
                    label="Background blur"
                    value={opts.backgroundBlur ?? 0.5}
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={!backgroundAvailable || !opts.environmentBackground}
                    onChange={(v) => set(["backgroundBlur"], v)}
                />
                <SelectField
                    id="assistant-panel-tone-mapping"
                    label="Tone mapping"
                    value={opts.toneMapping ?? "neutral"}
                    options={TONE_MAPPINGS.map((t) => t.value)}
                    optionLabel={toneLabel}
                    onChange={(value) => set(["toneMapping"], value)}
                />
                <SliderField
                    id="assistant-panel-exposure"
                    label="Exposure"
                    unit="×"
                    value={opts.exposure ?? 1}
                    min={0.1}
                    max={3}
                    step={0.05}
                    onChange={(v) => set(["exposure"], v)}
                />
            </Section>
            <Section
                title="Key light"
                open={isOpen("keyLight")}
                onToggle={() => toggle("keyLight")}
                switchChecked={!!opts.keyLight}
                onSwitchChange={(v) => set(["keyLight"], v)}
            >
                <SliderField
                    id="assistant-panel-key-intensity"
                    label="Intensity"
                    value={opts.keyLightIntensity ?? 2}
                    min={0}
                    max={10}
                    step={0.1}
                    disabled={!opts.keyLight}
                    onChange={(v) => set(["keyLightIntensity"], v)}
                />
                <SwitchRow
                    label="Follow the camera"
                    checked={!!opts.keyLightFollowsCamera}
                    disabled={!opts.keyLight}
                    onChange={(v) => set(["keyLightFollowsCamera"], v)}
                />
            </Section>
            <Section
                title="Ambient light"
                open={isOpen("ambient")}
                onToggle={() => toggle("ambient")}
                switchChecked={!!opts.ambientLight}
                onSwitchChange={(v) => set(["ambientLight"], v)}
            >
                <SliderField
                    id="assistant-panel-ambient-intensity"
                    label="Intensity"
                    value={opts.ambientLightIntensity}
                    min={0}
                    max={10}
                    step={0.05}
                    disabled={!opts.ambientLight}
                    onChange={(v) => set(["ambientLightIntensity"], v)}
                />
            </Section>
            <Section
                title="Spot light"
                open={isOpen("spot")}
                onToggle={() => toggle("spot")}
                switchChecked={!!opts.spotLight}
                onSwitchChange={(v) => set(["spotLight"], v)}
            >
                <SliderField
                    id="assistant-panel-spot-power"
                    label="Power"
                    unit="lm"
                    value={opts.spotLightPower}
                    min={0}
                    max={5000}
                    step={5}
                    disabled={!opts.spotLight}
                    onChange={(v) => set(["spotLightPower"], v)}
                />
                <SwitchRow
                    label="Show helper"
                    checked={!!opts.showSpotLightHelper}
                    disabled={!opts.spotLight}
                    onChange={(v) => set(["showSpotLightHelper"], v)}
                />
            </Section>
            <Section
                title="Point light"
                open={isOpen("point")}
                onToggle={() => toggle("point")}
                switchChecked={!!opts.pointLight}
                onSwitchChange={(v) => set(["pointLight"], v)}
            >
                <SliderField
                    id="assistant-panel-point-power"
                    label="Power"
                    unit="lm"
                    value={opts.pointLightPower}
                    min={0}
                    max={5000}
                    step={10}
                    disabled={!opts.pointLight}
                    onChange={(v) => set(["pointLightPower"], v)}
                />
                <SwitchRow
                    label="Show helper"
                    checked={!!opts.showPointLightHelper}
                    disabled={!opts.pointLight}
                    onChange={(v) => set(["showPointLightHelper"], v)}
                />
            </Section>
            <Section title="Shadows and effects" open={isOpen("effects")} onToggle={() => toggle("effects")}>
                <SwitchRow
                    label="Light shadows"
                    checked={!!opts.showShadows}
                    disabled={!opts.keyLight && !opts.spotLight}
                    onChange={(v) => set(["showShadows"], v)}
                />
                <SwitchRow label="Contact shadow" checked={!!opts.contactShadows} onChange={(v) => set(["contactShadows"], v)} />
                <SwitchRow
                    label="Ambient occlusion"
                    checked={!!opts.ambientOcclusion}
                    onChange={(v) => set(["ambientOcclusion"], v)}
                />
                <SwitchRow label="Glow (bloom)" checked={!!opts.bloom} onChange={(v) => set(["bloom"], v)} />
                <SliderField
                    id="assistant-panel-bloom-intensity"
                    label="Glow intensity"
                    value={opts.bloomIntensity ?? 0.6}
                    min={0}
                    max={3}
                    step={0.05}
                    disabled={!opts.bloom}
                    onChange={(v) => set(["bloomIntensity"], v)}
                />
                <SwitchRow label="Thin glass" checked={!!opts.thinGlass} onChange={(v) => set(["thinGlass"], v)} />
            </Section>
            <Section title="View" open={isOpen("view")} onToggle={() => toggle("view")}>
                <SelectField
                    id="assistant-panel-camera-projection"
                    label="Camera"
                    value={opts.cameraProjection ?? "orthographic"}
                    options={["orthographic", "perspective"]}
                    optionLabel={(v) => (v === "perspective" ? "Perspective" : "Orthographic")}
                    onChange={(value) => set(["cameraProjection"], value)}
                />
                <SliderField
                    id="assistant-panel-camera-fov"
                    label="Field of view"
                    unit="°"
                    value={opts.cameraFov ?? 45}
                    min={10}
                    max={100}
                    step={1}
                    disabled={opts.cameraProjection !== "perspective"}
                    onChange={(v) => set(["cameraFov"], v)}
                />
                <ViewButtons role="group" aria-label="Camera views">
                    {CAMERA_VIEW_BUTTONS.map(([view, label]) => (
                        <SecondaryButton
                            key={view}
                            type="button"
                            title={`View: ${label.toLowerCase()}`}
                            onClick={() => sendCameraCommand({ view })}
                        >
                            {label}
                        </SecondaryButton>
                    ))}
                </ViewButtons>
                <SwitchRow label="Axes" checked={!!opts.showAxes} onChange={(v) => set(["showAxes"], v)} />
                <SliderField
                    id="assistant-panel-axes-scale"
                    label="Axes length"
                    unit="×"
                    value={opts.axesScale ?? 1}
                    min={0.1}
                    max={10}
                    step={0.1}
                    disabled={!opts.showAxes}
                    onChange={(v) => set(["axesScale"], v)}
                />
            </Section>
        </>
    );

    const collectionActions = (
        kind: CollectionKind,
        state: { highlight: boolean; hide: boolean; marker?: boolean; mesh?: boolean; axes?: boolean; sections?: boolean },
        paths: { highlight: string[]; hide: string[]; marker?: string[]; mesh?: string[]; axes?: string[]; sections?: string[] },
        name: string,
    ) => (
        <>
            {kind === "fem" && paths.sections && (
                <IconToggle
                    type="button"
                    $active={!!state.sections}
                    aria-pressed={!!state.sections}
                    aria-label={`Bar sections of ${name}`}
                    title={state.sections ? "Draw the bars as lines" : "Draw the bars in 3D, with their sections"}
                    onClick={() => set(paths.sections!, !state.sections)}
                >
                    <Cuboid aria-hidden="true" />
                </IconToggle>
            )}
            {paths.mesh && (
                <IconToggle
                    type="button"
                    $active={!!state.mesh}
                    aria-pressed={!!state.mesh}
                    aria-label={`Mesh of ${name}`}
                    title={state.mesh ? "Hide the mesh" : "Show the mesh"}
                    onClick={() => set(paths.mesh!, !state.mesh)}
                >
                    <Grid2x2 aria-hidden="true" />
                </IconToggle>
            )}
            {kind === "fem" && paths.axes && (
                <IconToggle
                    type="button"
                    $active={!!state.axes}
                    aria-pressed={!!state.axes}
                    aria-label={`Local axes of ${name}`}
                    title={state.axes ? "Hide the local axes" : "Show the local axes (x red, y green, z blue)"}
                    onClick={() => set(paths.axes!, !state.axes)}
                >
                    <Axis3d aria-hidden="true" />
                </IconToggle>
            )}
            <IconToggle
                type="button"
                $active={state.highlight}
                aria-pressed={state.highlight}
                aria-label={`Highlight ${name}`}
                title="Highlight"
                onClick={() => set(paths.highlight, !state.highlight)}
            >
                <Lightbulb aria-hidden="true" />
            </IconToggle>
            {kind === "sensors" && paths.marker && (
                <IconToggle
                    type="button"
                    $active={!!state.marker}
                    aria-pressed={!!state.marker}
                    aria-label={`Sensor marker ${name}`}
                    title="Sensor marker"
                    onClick={() => set(paths.marker!, !state.marker)}
                >
                    <MapPin aria-hidden="true" />
                </IconToggle>
            )}
            <IconToggle
                type="button"
                $active={state.hide}
                aria-pressed={state.hide}
                aria-label={`Hide ${name}`}
                title={state.hide ? "Hidden" : "Hide"}
                onClick={() => set(paths.hide, !state.hide)}
            >
                {state.hide ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
            </IconToggle>
        </>
    );

    // (a result that another model has: kept for when it comes back)
    const listed = listedResults(femResultNames);
    const offered = (result: string | undefined) => resultIn(listed, result) ?? "None result";
    const femAnimated = opts.showFemAnimation ?? femAnimation === "steps";
    // whether a frame of the animation changes something: a result or the deformation, of the model or of a collection
    const femSeen =
        offered(opts.femSimulationResult) !== "None result" ||
        !!opts.showFemSimulationDeformation ||
        Object.values(opts.femSimulationObjectsVisibilityState ?? {}).some(
            (c) => c?.showDeformation || offered(c?.femSimulationResult) !== "None result",
        );

    // the bars of a collection are lines or solids as its button says only when it shows no result
    const sectionsPath = (name: string, state: Record<string, any>) =>
        femBarCollections.includes(name) && offered(opts.femSimulationResult) === "None result" && offered(state.femSimulationResult) === "None result"
            ? ["femSimulationObjectsVisibilityState", name, "showBarSections"]
            : undefined;

    const femBarSize = barSizeOf(opts.femBarSizes, femBarScope, femSavedSizes);
    const femDiagramScale = diagramScaleOf(opts.femDiagramScales, femBarScope, femSavedSizes);

    const femCollectionExtras = (prefix: string[], idBase: string, state: Record<string, any>) => (
        <>
            <SelectField
                id={`${idBase}-result`}
                label="Result"
                value={offered(state.femSimulationResult)}
                options={["None result", ...listed]}
                onChange={(v) => set([...prefix, "femSimulationResult"], v)}
            />
            <SwitchRow
                label="Deformation"
                checked={!!state.showDeformation}
                onChange={(v) => set([...prefix, "showDeformation"], v)}
            />
        </>
    );

    const lookOf = (name: string, state: Record<string, any> | undefined) => femLookOf(state, femSavedLooks?.[name]);
    // (a default chosen over what is saved is "", not nothing)
    const femLookFields = (name: string, prefix: string[], idBase: string, state: Record<string, any>) => {
        const look = lookOf(name, state);
        return (
            <>
                <SelectField
                    id={`${idBase}-material`}
                    label="Material"
                    value={look.material ?? ""}
                    options={["", ...FEM_MATERIALS]}
                    optionLabel={(m) => (m ? FEM_MATERIAL_LABELS[m as FemMaterialName] : "Default")}
                    onChange={(v) => set([...prefix, "material"], v)}
                />
                {look.material && (
                    <SliderField
                        id={`${idBase}-texture-scale`}
                        label="Log texture scale"
                        value={look.textureScale ?? 0}
                        min={-MAX_TEXTURE_SCALE}
                        max={MAX_TEXTURE_SCALE}
                        step={0.05}
                        onChange={(v) => set([...prefix, "textureScale"], v)}
                    />
                )}
                <ColorField
                    id={`${idBase}-color`}
                    label="Color"
                    value={look.color}
                    fallback={femMaterialColor(look.material)}
                    onChange={(v) => set([...prefix, "color"], v ?? "")}
                />
            </>
        );
    };
    const saveFemLooks = (names: string[]) => {
        if (!onSaveFemLooks) return null;
        const looks = Object.fromEntries(names.map((name) => [name, lookOf(name, opts.femSimulationObjectsVisibilityState?.[name])]));
        const same = names.every((name) => sameFemLook(looks[name], femSavedLooks?.[name] ?? {}));
        return (
            <SecondaryButton
                type="button"
                title="Everyone opening this slide sees the FEM objects with these materials and colours, and their bars in 3D or as lines"
                disabled={savingFemSizes || same}
                onClick={() => onSaveFemLooks(looks)}
            >
                {savingFemSizes ? "Saving…" : "Save materials in the slide"}
            </SecondaryButton>
        );
    };

    const collectionsTab = (kind: CollectionKind, objects: any[], names: string[], title: string) => {
        const keys = COLLECTION_KEYS[kind];
        const counts = countByCollection(objects);
        const several = names.length > 1;
        const allName = several ? "All collections" : names[0] ?? "All";
        const allOpenKey = `${kind}:__all__`;
        // a FEM model of one collection: its row is that of the collection (its local axes and its colour)
        const single =
            kind === "fem" && !several && names[0]
                ? {
                      name: names[0],
                      prefix: [keys.perCollection, names[0]],
                      state: (o[keys.perCollection]?.[names[0]] ?? {}) as Record<string, any>,
                  }
                : undefined;
        const query = filter.trim().toLowerCase();
        const visibleNames = several ? names.filter((name) => name.toLowerCase().includes(query)) : [];

        const allRow = (
            <CollectionRow
                key="__all__"
                name={allName}
                count={objects.length}
                emphasized
                open={isOpen(allOpenKey, true)}
                onToggleOpen={() => toggle(allOpenKey, true)}
                hidden={!!o[keys.hide]}
                actions={collectionActions(
                    kind,
                    {
                        highlight: !!o[keys.highlight],
                        hide: !!o[keys.hide],
                        marker: keys.marker ? !!o[keys.marker] : undefined,
                        mesh: !!o[keys.mesh],
                        axes: single ? !!single.state.showLocalAxes : undefined,
                        sections: !!single && !!lookOf(single.name, single.state).showBarSections,
                    },
                    {
                        highlight: [keys.highlight],
                        hide: [keys.hide],
                        marker: keys.marker ? [keys.marker] : undefined,
                        mesh: [keys.mesh],
                        axes: single && femAxesCollections.includes(single.name) ? [...single.prefix, "showLocalAxes"] : undefined,
                        sections: single && sectionsPath(single.name, single.state),
                    },
                    allName,
                )}
            >
                <SliderField
                    id={`assistant-panel-${kind}-opacity`}
                    label="Opacity"
                    value={o[keys.opacity]}
                    min={0}
                    max={1}
                    step={0.05}
                    onChange={(v) => set([keys.opacity], v)}
                />
                {single && femLookFields(single.name, single.prefix, `assistant-panel-${kind}`, single.state)}
                {keys.deep && (
                    <SwitchRow label="Show deep objects" checked={!!o[keys.deep]} onChange={(v) => set([keys.deep!], v)} />
                )}
                {kind === "sensors" && (
                    <SwitchRow
                        label="Markers behind objects"
                        checked={opts.showOccludedSensorMarkers !== false}
                        onChange={(v) => set(["showOccludedSensorMarkers"], v)}
                    />
                )}
            </CollectionRow>
        );

        return (
            <>
                {kind === "fem" && femPlacement && (
                    <Section title="Placement in the scene" open={isOpen("femPlacement")} onToggle={() => toggle("femPlacement")}>
                        <FemPlacementFields {...femPlacement} />
                    </Section>
                )}
                {kind === "fem" && (
                    <Section
                        title={femOtherModels.length && femMainModel !== undefined ? `Results of ${femSourceLabel(femMainModel)}` : "Results"}
                        open={isOpen("femResults")}
                        onToggle={() => toggle("femResults")}
                    >
                        <SelectField
                            id="assistant-panel-fem-date"
                            label="Date"
                            value={opts.femResultDate}
                            options={femResultDates}
                            onChange={(v) => set(["femResultDate"], v)}
                        />
                        <SelectField
                            id="assistant-panel-fem-result"
                            label="Result"
                            value={offered(opts.femSimulationResult)}
                            options={["None result", ...listed]}
                            onChange={(v) => set(["femSimulationResult"], v)}
                        />
                        {offered(opts.femSimulationResult) !== "None result" && (
                            <SwitchRow
                                label="Hide legend"
                                checked={!!opts.hideFemSimulationLegend}
                                onChange={(v) => set(["hideFemSimulationLegend"], v)}
                            />
                        )}
                        <SwitchRow
                            label="Deformation"
                            checked={!!opts.showFemSimulationDeformation}
                            onChange={(v) => set(["showFemSimulationDeformation"], v)}
                        />
                        {!!opts.showFemSimulationDeformation && (
                            <SliderField
                                id="assistant-panel-fem-scale"
                                label="Log deformation scale"
                                value={opts.femSimulationDefScale}
                                min={-2}
                                max={10}
                                step={0.01}
                                onChange={(v) => set(["femSimulationDefScale"], v)}
                            />
                        )}
                        {!!opts.showFemSimulationDeformation && scalesContact(femResultNames, opts.femSimulationDefScale) && (
                            <FemHint>{CONTACT_SCALE_HINT}</FemHint>
                        )}
                        {femAnimation && (
                            <SwitchRow label="Animation" checked={femAnimated} onChange={(v) => set(["showFemAnimation"], v)} />
                        )}
                        {femAnimation && femAnimated && !femSeen && (
                            <FemHint>Choose a result or turn on Deformation to see the animation.</FemHint>
                        )}
                        {femTurns && (
                            <SwitchRow label="Rotation" checked={opts.showFemRotation ?? true} onChange={(v) => set(["showFemRotation"], v)} />
                        )}
                        {femHasSymbols && (
                            <>
                                <SwitchRow
                                    label="Show loads"
                                    checked={opts.showFemLoads ?? true}
                                    onChange={(v) => set(["showFemLoads"], v)}
                                />
                                <SwitchRow
                                    label="Show supports"
                                    checked={opts.showFemSupports ?? true}
                                    onChange={(v) => set(["showFemSupports"], v)}
                                />
                            </>
                        )}
                        {femHasForceReactions && (
                            <SwitchRow
                                label="Show force reactions"
                                checked={!!opts.showFemForceReactions}
                                onChange={(v) => set(["showFemForceReactions"], v)}
                            />
                        )}
                        {femHasMomentReactions && (
                            <SwitchRow
                                label="Show moment reactions"
                                checked={!!opts.showFemMomentReactions}
                                onChange={(v) => set(["showFemMomentReactions"], v)}
                            />
                        )}

                        {femBarScope && (
                            <SliderField
                                id="assistant-panel-fem-bar-size"
                                label="Bar size as lines"
                                unit="%"
                                value={femBarSize}
                                min={MIN_BAR_SIZE}
                                max={MAX_BAR_SIZE}
                                step={0.01}
                                onChange={(v) => set(["femBarSizes", femBarScope], v)}
                            />
                        )}
                        {femBarScope && femHasDiagrams && (
                            <SliderField
                                id="assistant-panel-fem-diagram-scale"
                                label="Log diagram scale"
                                value={femDiagramScale}
                                min={-MAX_DIAGRAM_SCALE}
                                max={MAX_DIAGRAM_SCALE}
                                step={0.01}
                                onChange={(v) => set(["femDiagramScales", femBarScope], v)}
                            />
                        )}
                        {femBarScope && femHasDiagrams && !femDiagramShown && (
                            <EmptyText>The diagrams are drawn when an internal force (N, V, M…) is the result chosen.</EmptyText>
                        )}
                        {femBarScope && onSaveFemSizes && (
                            <SecondaryButton
                                type="button"
                                title="Everyone opening this slide sees these sizes of the bars and the diagrams"
                                disabled={
                                    savingFemSizes ||
                                    (femBarSize === barSizeOf(undefined, undefined, femSavedSizes) &&
                                        femDiagramScale === diagramScaleOf(undefined, undefined, femSavedSizes))
                                }
                                onClick={() => onSaveFemSizes({ femBarSize, femDiagramScale })}
                            >
                                {savingFemSizes ? "Saving…" : "Save sizes in the slide"}
                            </SecondaryButton>
                        )}
                    </Section>
                )}
                {kind === "fem" && femOtherModels.length > 0 && (
                    <Section title="Other FEM models" open={isOpen("femOtherModels", true)} onToggle={() => toggle("femOtherModels")}>
                        {femOtherModels.map(({ name, dates, resultNames }) => {
                            const view = femModelViewOf(opts, name);
                            const path = (key: keyof FemModelView) => ["femModelOptions", name, key];
                            const result = resultNames.includes(view.femSimulationResult) ? view.femSimulationResult : "None result";
                            return (
                                <div key={name} role="group" aria-label={`FEM model ${name}`}>
                                    <GroupLabel>{femSourceLabel(name)}</GroupLabel>
                                    <SelectField
                                        id={`assistant-panel-fem-${name}-date`}
                                        label="Date"
                                        value={dates.includes(view.femResultDate) ? view.femResultDate : dates[0] ?? "-"}
                                        options={dates.length ? dates : ["-"]}
                                        onChange={(v) => set(path("femResultDate"), v)}
                                    />
                                    <SelectField
                                        id={`assistant-panel-fem-${name}-result`}
                                        label="Result"
                                        value={result}
                                        options={["None result", ...resultNames]}
                                        onChange={(v) => set(path("femSimulationResult"), v)}
                                    />
                                    {result !== "None result" && (
                                        <SwitchRow label="Hide legend" checked={view.hideFemSimulationLegend} onChange={(v) => set(path("hideFemSimulationLegend"), v)} />
                                    )}
                                    <SwitchRow
                                        label="Deformation"
                                        checked={view.showFemSimulationDeformation}
                                        onChange={(v) => set(path("showFemSimulationDeformation"), v)}
                                    />
                                    {view.showFemSimulationDeformation && (
                                        <SliderField
                                            id={`assistant-panel-fem-${name}-scale`}
                                            label="Log deformation scale"
                                            value={view.femSimulationDefScale}
                                            min={-2}
                                            max={10}
                                            step={0.01}
                                            onChange={(v) => set(path("femSimulationDefScale"), v)}
                                        />
                                    )}
                                    {view.showFemSimulationDeformation && scalesContact(resultNames, view.femSimulationDefScale) && (
                                        <FemHint>{CONTACT_SCALE_HINT}</FemHint>
                                    )}
                                    <SwitchRow label="Show mesh" checked={view.showMesh} onChange={(v) => set(path("showMesh"), v)} />
                                    <SwitchRow label="Hide" checked={view.hide} onChange={(v) => set(path("hide"), v)} />
                                </div>
                            );
                        })}
                    </Section>
                )}
                {names.length > 6 && (
                    <FilterBox>
                        <Search aria-hidden="true" />
                        <input
                            type="text"
                            aria-label="Filter collections"
                            placeholder="Filter collections"
                            value={filter}
                            onChange={(event) => setFilter(event.target.value)}
                        />
                    </FilterBox>
                )}
                <GroupLabel>{title}</GroupLabel>
                <CollectionList>
                    {allRow}
                    {visibleNames.map((name) => {
                        const prefix = [keys.perCollection, name];
                        const state = (o[keys.perCollection]?.[name] ?? {}) as Record<string, any>;
                        const openKey = `${kind}:${name}`;
                        const idBase = `assistant-panel-${kind}-${name.replace(/[^A-Za-z0-9_-]/g, "_")}`;
                        return (
                            <CollectionRow
                                key={name}
                                name={name}
                                count={counts[name]}
                                open={isOpen(openKey)}
                                onToggleOpen={() => toggle(openKey)}
                                hidden={!!state.hide}
                                actions={collectionActions(
                                    kind,
                                    {
                                        highlight: !!state.highlight,
                                        hide: !!state.hide,
                                        marker: !!state.showSensorMarker,
                                        mesh: !!state.showMesh,
                                        axes: !!state.showLocalAxes,
                                        sections: kind === "fem" && !!lookOf(name, state).showBarSections,
                                    },
                                    {
                                        highlight: [...prefix, "highlight"],
                                        hide: [...prefix, "hide"],
                                        marker: [...prefix, "showSensorMarker"],
                                        mesh: [...prefix, "showMesh"],
                                        axes: kind === "fem" && femAxesCollections.includes(name) ? [...prefix, "showLocalAxes"] : undefined,
                                        sections: kind === "fem" ? sectionsPath(name, state) : undefined,
                                    },
                                    name,
                                )}
                            >
                                {kind === "fem" && femCollectionExtras(prefix, idBase, state)}
                                <SliderField
                                    id={`${idBase}-opacity`}
                                    label="Opacity"
                                    value={typeof state.opacity === "number" ? state.opacity : 1}
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    onChange={(v) => set([...prefix, "opacity"], v)}
                                />
                                {kind === "fem" && femLookFields(name, prefix, idBase, state)}
                                {kind === "objects" && (
                                    <SwitchRow
                                        label="Show deep objects"
                                        checked={!!state.showDeepObjects}
                                        onChange={(v) => set([...prefix, "showDeepObjects"], v)}
                                    />
                                )}
                            </CollectionRow>
                        );
                    })}
                    {several && visibleNames.length === 0 && <EmptyText>No collection matches “{filter}”.</EmptyText>}
                </CollectionList>
                {kind === "fem" && names.length > 0 && saveFemLooks(names)}
            </>
        );
    };

    const systemTab = () => (
        <Section
            title="Web workers"
            open={isOpen("workers", true)}
            onToggle={() => toggle("workers", true)}
            switchChecked={!!opts.enableWebWorkes}
            onSwitchChange={(v) => set(["enableWebWorkes"], v)}
        >
            <SliderField
                id="assistant-panel-workers"
                label="Workers"
                value={opts.numWebWorkers}
                min={1}
                max={Math.max(1, window.navigator.hardwareConcurrency || 1)}
                step={1}
                disabled={!opts.enableWebWorkes}
                onChange={(v) => set(["numWebWorkers"], v)}
            />
            <SwitchRow label="Log elapsed time" checked={!!opts.logElapsedTime} onChange={(v) => set(["logElapsedTime"], v)} />
        </Section>
    );

    const content = () => {
        switch (activeTab) {
            case "sensors":
                return collectionsTab("sensors", sensorObjects, sensorCollectionNames, "Sensor collections");
            case "assets":
                return collectionsTab("assets", assetObjects, assetCollectionNames, "Asset collections");
            case "objects":
                return collectionsTab("objects", genericObjects, genericObjectCollectionNames, "Generic object collections");
            case "fem":
                return collectionsTab("fem", femSimulationObjects, femSimObjectCollectionNames, "FEM objects");
            case "system":
                return systemTab();
            case "files":
                return filesContent;
            case "chat":
                return null;
            default:
                return sceneTab();
        }
    };

    return (
        <Panel
            $inPanel={inPanel}
            aria-label={inPanel ? "3D model settings" : "Chat with assistant"}
            data-testid={inPanel ? "model-settings" : "assistant-panel"}
            style={{ width: inPanel ? (fullWidth ? `calc(100% - ${2 * IN_PANEL_GAP}px)` : MODEL_SETTINGS_WIDTH) : width, transition: resizing ? "none" : undefined }}
        >
            {onResizeWidth && (
                <ResizeEdge
                    $active={resizing}
                    onPointerDown={startResize}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize the assistant panel"
                    title="Drag to resize"
                />
            )}
            {onBackToViewer && (
                <BackToViewerButton type="button" onClick={onBackToViewer} data-testid="assistant-back-to-viewer">
                    <ArrowLeft aria-hidden="true" />
                    Back to viewer
                </BackToViewerButton>
            )}
            {(inPanel || (onClose && tabs.length === 1)) && (
                <TitleBar>
                    {inPanel ? <SlidersHorizontal aria-hidden="true" /> : <MessageSquare aria-hidden="true" />}
                    <span>{inPanel ? "3D model settings" : "Chat with assistant"}</span>
                    {inPanel && onSaveLighting && (
                        <button
                            type="button"
                            aria-label={savingLighting ? "Saving the lighting for the twin" : "Save the lighting for the twin"}
                            title="Save for twin: this lighting becomes the digital twin's own, everyone opening it sees it"
                            disabled={savingLighting}
                            onClick={onSaveLighting}
                        >
                            <Save aria-hidden="true" />
                        </button>
                    )}
                    {inPanel && (
                        <button
                            type="button"
                            aria-label="Reset the lighting"
                            title="Reset: back to the digital twin's own lighting"
                            onClick={resetScene}
                        >
                            <RotateCcw aria-hidden="true" />
                        </button>
                    )}
                    {onClose && (
                        <button type="button" aria-label={inPanel ? "Close the 3D model settings" : "Close the chat"} title="Close" onClick={onClose}>
                            <X aria-hidden="true" />
                        </button>
                    )}
                </TitleBar>
            )}
            {/* the chat alone needs no tabs */}
            {tabs.length > 1 && (
            <TabList role="tablist" aria-label="Settings" $count={tabs.length}>
                {tabs.map((t) => (
                    <Tab
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={t.id === activeTab}
                        $selected={t.id === activeTab}
                        title={t.title ?? t.label}
                        aria-label={t.title ?? t.label}
                        style={{ position: "relative" }}
                        onClick={() => selectTab(t.id)}
                    >
                        {t.icon}
                        <span>{t.label}</span>
                        {t.id === "chat" && chatUnread && activeTab !== "chat" && (
                            <UnreadDot aria-label="New answer from the assistant" />
                        )}
                    </Tab>
                ))}
            </TabList>
            )}
            {hasChatTab && (
                <ChatPane role="tabpanel" aria-label="Chat with assistant" style={{ display: activeTab === "chat" ? "flex" : "none" }}>
                    {chatContent}
                </ChatPane>
            )}
            {activeTab !== "chat" && <Body role="tabpanel">{content()}</Body>}
        </Panel>
    );
};

export default AssistantPanel;

// Memoria del visor de cada gemelo digital mientras sigue abierto (Zustand, solo en memoria): vista activa,
// opciones del panel, cambios del pipeline sin desplegar, logs, cámara 3D, paneles abiertos y, en el editor
// de pipelines, el desplazamiento del lienzo y el nodo abierto. Si el visor se desmonta (cambio de capa,
// recarga de datos) y se vuelve a montar, recupera todo esto. Se borra al cerrar el visor.
import { create } from "zustand";
import type { EditorPipeline } from "../components/PlatformAssistant/DigitalTwin3DViewer/Pipeline/editorTabs";
import type { ActiveViewer } from "../components/PlatformAssistant/DigitalTwin3DViewer/Types/types";

// Cámara del visor 3D: posición, punto al que mira (el de los controles de órbita) y zoom (ortográfica)
export interface CameraView {
    position: [number, number, number];
    target: [number, number, number];
    zoom: number;
    // lado menor del lienzo cuando se guardó: con otro tamaño el zoom se escala para ver lo mismo
    viewSize: number;
    // the model of the slide it was left on (modelKey): another model of the slide is framed again
    model?: string;
}

// Nodo del pipeline con el panel de propiedades abierto, con lo que el usuario llevaba escrito sin aplicar
export interface OpenNodePanel {
    nodeId: string;
    activeTab?: string;
    width?: number;
    formData?: Record<string, unknown>;
}

export interface ViewerMemory {
    activeViewer?: ActiveViewer;
    // the Viewer page: the user's own changes to the layout (not saved), and the panel shown full page
    workspaceLayout?: unknown;
    workspaceMaximized?: string | null;
    // the slide shown and the tags of the slides the filters hide
    workspaceSlide?: string | null;
    // the slides hidden from the slide bar
    workspaceHiddenSlides?: string[];
    // the range of time and refresh chosen on the page (not saved)
    workspaceTime?: unknown;
    opts?: unknown;
    // the FEM settings of each 3D model (Utils/femScopeOptions.ts), and the scope the options are of
    femOptions?: { kept: Record<string, unknown>; scope?: string };
    // the tabs of the pipeline when there are changes not deployed, and the tab shown
    pipeline?: EditorPipeline;
    pipelineTab?: string;
    logMessages?: unknown[];
    camera?: CameraView;
    // the camera of the 3D model of each slide (each slide has its own model)
    cameras?: Record<string, CameraView>;
    // paneles abiertos del visor: panel del asistente, chat, logs del pipeline
    panels?: { assistantPanel: boolean; chatAssistant: boolean; pipelineLogs: boolean };
    // editor de pipelines: desplazamiento y zoom del lienzo, y el nodo abierto. Son de cada pestaña del pipeline: se
    // guardan con la clave pipelineTabKey
    flowViewport?: { x: number; y: number; zoom: number };
    openNode?: OpenNodePanel | null;
}

interface ViewerMemoryState {
    byDigitalTwin: Record<string, ViewerMemory>;
    remember: (dtUid: string, patch: Partial<ViewerMemory>) => void;
    forget: (dtUid: string) => void;
    reset: () => void;
}

// the memory of a tab of the pipeline of a twin
export const pipelineTabKey = (dtUid: string, tabUid: string) => `${dtUid}/tab/${tabUid}`;

export const useViewerMemoryStore = create<ViewerMemoryState>()((set) => ({
    byDigitalTwin: {},
    remember: (dtUid, patch) =>
        set((state) => ({
            byDigitalTwin: { ...state.byDigitalTwin, [dtUid]: { ...state.byDigitalTwin[dtUid], ...patch } },
        })),
    forget: (dtUid) =>
        set((state) => {
            const isOfTwin = (key: string) => key === dtUid || key.startsWith(pipelineTabKey(dtUid, ""));
            return { byDigitalTwin: Object.fromEntries(Object.entries(state.byDigitalTwin).filter(([key]) => !isOfTwin(key))) };
        }),
    reset: () => set({ byDigitalTwin: {} }),
}));

// Lectura sin suscripción (solo al montar el visor)
export const getViewerMemory = (dtUid: string): ViewerMemory => useViewerMemoryStore.getState().byDigitalTwin[dtUid] ?? {};
export const rememberViewer = (dtUid: string, patch: Partial<ViewerMemory>) => {
    if (dtUid) useViewerMemoryStore.getState().remember(dtUid, patch);
};
export const forgetViewer = (dtUid: string) => useViewerMemoryStore.getState().forget(dtUid);


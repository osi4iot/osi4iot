import { FEM_SET_FORMAT, openFemSet, SetAccess } from "../Objects/femSetReader";
import type { FemResultsAccess } from "../Workspace/viewerDataApi";
import {
    clearPermissionViolations,
    isPermissionViolation,
    reportPermissionViolation,
} from "../../../../tools/natsPermissions";
import { createFrameStore } from "../Workspace/frameStore";
// hooks.ts
import { sanitizeTranslation } from "../ChatAssitant/chatLanguages";
import { sanitizeAttachments } from "../ChatAssitant/chatAttachments";
import { useState, useEffect, useCallback, useRef } from "react";
import { reloadTable } from "../../../../state";
import YAML from "yaml";
import * as THREE from "three";
import { nanoid } from "nanoid";

import {
    ViewerState,
    ViewerOptions,
    ChatMessage,
    Viewer3DProps,
    IPipelineNode,
    IPipelineEdge,
    NodeWireData,
    INatsClientOptions,
} from "../Types/types";
import {
    DEFAULT_VIEWER_OPTIONS,
    BUTTON_LABELS,
    PROTOCOL,
    DOMAIN_NAME,
    NATS_SEED_SERVERS,
    LEGACY_COLOR_MANAGEMENT,
} from "../Utils/constants";
import { expandLightingUpdate } from "./lighting";
import { sendCameraCommand } from "./cameraControl";
import { sanitizeAnimationCommand, sanitizeViewerCommand, sendAnimationCommand, sendViewerCommand } from "./viewerCommands";
import { useAuthDispatch, useAuthState, useLoggedUserLogin } from "../../../../contexts/authContext/authContext";
import { PipelineLog } from "../Pipeline/PipelineLogs";
import { appendCapped, capLogs } from "../Pipeline/pipelineLogsModel";
import { axiosAuth, openWindowTab } from "../../../../tools/tools";
import { existFemResFileLocallyStored, readFemResFile, slideModelCacheKey, writeFemResFile } from "../../../../tools/fileSystem";
import { isFemResultData, withoutDerived } from "../Objects/femDisplay";
import { readFemSimulationInfo } from "../ViewerTools/ViewerUtils";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { AxiosError, AxiosResponse } from "axios";
import { toast } from "react-toastify";
import formatDateString from "../../../../tools/formatDate";
import { IDigitalTwin } from "../../TableColumns/digitalTwinsColumns";
import axiosErrorHandler from "../../../../tools/axiosErrorHandler";
import { IMqttTopicData, INatsSubjectData } from "../Main/Model";
import { base64ToJpg } from "../../../../tools/base64ToJpg";
import { wsconnect, type NatsConnection } from "@nats-io/nats-core";
import { natsInboxPrefix, natsUserChatSubject } from "../../../../tools/natsInbox";
import { ChatChart, sanitizeCharts } from "../ChatAssitant/chatCharts";
import { isCollectionMapKey, resolveCollectionKeys, resolveSimulatorValues } from "./viewerContents";

export const useViewerState = (
    initialActiveViewer?: "3D" | "pipeline",
    initialPipelineUiChanged = false,
    // paneles que el usuario tenía abiertos (memoria del visor)
    initialPanels?: { assistantPanel: boolean; chatAssistant: boolean; pipelineLogs: boolean },
) => {
    const [state, setState] = useState<ViewerState>({
        isAssistantPanelOpen: initialPanels?.assistantPanel ?? false,
        // the chat is the first tab of the assistant panel: it is the one that opens unless the user chose
        // another (only shown when the digital twin has the chat enabled; else the panel opens on Scene)
        isChatAssistantOpen: initialPanels?.chatAssistant ?? true,
        isPipelineLogsOpen: initialPanels?.pipelineLogs ?? false,
        activeViewer: initialActiveViewer ?? "3D", // Default to 3D viewer
        showDtSimulatorModal: false,
        digitalTwinState: "OK",
        digitalTwinSimulatorSendData: false,
        generalTransparencyIndex: 0,
        sensorObjects: [],
        sensorCollectionNames: [],
        assetObjects: [],
        assetCollectionNames: [],
        genericObjects: [],
        genericObjectCollectionNames: [],
        femSimulationObjects: [],
        femSimObjectCollectionNames: [],
        initialSensorsState: null,
        initialAssetsState: null,
        initialGenericObjectsState: null,
        initialFemSimObjectsState: [],
        initialDigitalTwinSimulatorState: {},
        initialGenericObjectsVisibilityState: null,
        initialSensorsVisibilityState: null,
        initialAssetsVisibilityState: null,
        initialFemSimObjectsVisibilityState: null,
        femSimulationGeneralInfo: null,
        femMinValues: [],
        femMaxValues: [],
        femResultDates: [],
        femResultFileNames: [],
        femResultNames: [],
        femResultData: null,
        femResultLoaded: false,
        femResFilesLastUpdate: new Date(),
        lockReadingButtomLabel: BUTTON_LABELS.LOCK_READ_MEASUREMENTS,
        getLastMeasurementsButtomLabel: BUTTON_LABELS.GET_LAST_MEASUREMENTS,
        legendRenderer: null,
        isPipelineUiChanged: initialPipelineUiChanged,
    });

    return [state, setState] as const;
};

export const useViewerOptions = (
    femResultDates: string[],
    initialOptions?: ViewerOptions,
    // options over the defaults when there are no initial options (the digital twin's own lighting)
    defaultsOverride?: Partial<ViewerOptions>,
) => {
    const [opts, setOptsState] = useState<ViewerOptions>(
        () =>
            initialOptions ?? {
                ...DEFAULT_VIEWER_OPTIONS,
                ...defaultsOverride,
                femResultDate: femResultDates[0] || "-",
                sensorsVisibilityState: {} as any,
                assetsVisibilityState: {} as any,
                animatedObjectsVisibilityState: {} as any,
                genericObjectsVisibilityState: {} as any,
                femSimulationObjectsVisibilityState: {} as any,
                digitalTwinSimulatorState: {} as any,
            },
    );

    const setOpts = useCallback((updater: ((prevOpts: ViewerOptions) => ViewerOptions) | ViewerOptions) => {
        if (typeof updater === "function") {
            setOptsState(updater);
        } else {
            setOptsState(updater);
        }
    }, []);

    return [opts, setOpts] as const;
};

export const useRefs = () => {
    const canvasContainerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef(null);
    const controlsRef = useRef(null) as any;
    const selectedObjTypeRef = useRef(null);
    const selectedObjNameRef = useRef(null);
    const femMaxValueRef = useRef(null);
    const femMinValueRef = useRef(null);
    const selectedObjCollectionNameRef = useRef(null);

    return {
        canvasContainerRef,
        canvasRef,
        controlsRef,
        selectedObjTypeRef,
        selectedObjNameRef,
        femMaxValueRef,
        femMinValueRef,
        selectedObjCollectionNameRef,
    };
};

export const useNatsOptions = () => {
    const userName = useLoggedUserLogin();
    const { accessToken } = useAuthState();

    const natsOptions: INatsClientOptions = {
        clientId: `Client_${nanoid(16).replace(/-/g, "x").replace(/_/g, "X")}`,
        port: 9001,
        username: `jwt_${userName}`,
        accessToken,
    };

    return natsOptions;
};

// a status "error" that is a permission violation: noted; true when it was one
const reportPermissionViolationStatus = (s: unknown): boolean => {
    const error = (s as { error?: unknown }).error;
    if (!isPermissionViolation(error)) return false;
    reportPermissionViolation(error);
    return true;
};

const MAX_RECONNECT_ATTEMPTS = 10;
const INITIAL_RECONNECT_DELAY = 1000; // 1 second
const MAX_RECONNECT_DELAY = 30000; // 30 seconds

const calculateReconnectDelay = (attempt: number): number => {
    return Math.min(INITIAL_RECONNECT_DELAY * Math.pow(2, attempt), MAX_RECONNECT_DELAY);
};

export const useNatsConnection = () => {
    const [connectionStatus, setStatus] = useState("Offline");
    const [natsClient, setNatsClient] = useState<NatsConnection | null>(null);
    const options = useNatsOptions();

    const isConnectingRef = useRef(false);
    const reconnectAttemptsRef = useRef(0);
    const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // Keep a ref to the active connection so the cleanup effect can close it
    const natsClientRef = useRef<NatsConnection | null>(null);

    const connectNats = useCallback(async () => {
        if (isConnectingRef.current) return;

        isConnectingRef.current = true;
        setStatus("Connecting");

        try {
            const nc = await wsconnect({
                servers: NATS_SEED_SERVERS.split(",").map((s: string) => s.trim()),
                user: options.username,
                pass: options.accessToken,
                // buzón propio para request/reply (auth_callout solo le permite este)
                inboxPrefix: natsInboxPrefix(options.username.replace(/^jwt_/, "")),
            });

            isConnectingRef.current = false;
            reconnectAttemptsRef.current = 0;
            natsClientRef.current = nc;
            setNatsClient(nc);
            setStatus("Connected");

            // Monitor connection status in background
            clearPermissionViolations();
            (async () => {
                for await (const s of nc.status()) {
                    // a subject the user may not use is not a lost connection: note it (the viewer shows a notice)
                    // and keep the connection, or every refusal would tear it down and reconnect
                    if (s.type === "error" && reportPermissionViolationStatus(s)) continue;
                    if (s.type === "disconnect" || s.type === "error") {
                        setStatus("Offline");
                        setNatsClient(null);
                        natsClientRef.current = null;
                        scheduleReconnect();
                    } else if (s.type === "reconnect") {
                        reconnectAttemptsRef.current = 0;
                        setStatus("Connected");
                        setNatsClient(nc);
                        natsClientRef.current = nc;
                    }
                }
            })().catch(() => undefined);

            // Handle clean close
            nc.closed().then(() => {
                setStatus("Offline");
                setNatsClient(null);
                natsClientRef.current = null;
            });
        } catch (err: any) {
            isConnectingRef.current = false;
            console.log(`NATS connection error: ${err?.message ?? err}`);
            setStatus("Connection failed");
            scheduleReconnect();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.username, options.accessToken]);

    const scheduleReconnect = useCallback(() => {
        if (reconnectAttemptsRef.current >= MAX_RECONNECT_ATTEMPTS) {
            setStatus("Connection failed - Max attempts reached");
            return;
        }

        const delay = calculateReconnectDelay(reconnectAttemptsRef.current);
        setStatus(`Reconnecting in ${Math.round(delay / 1000)}s...`);

        reconnectTimeoutRef.current = setTimeout(() => {
            reconnectAttemptsRef.current++;
            connectNats();
        }, delay);
    }, [connectNats]);

    useEffect(() => {
        connectNats();

        return () => {
            if (reconnectTimeoutRef.current) {
                clearTimeout(reconnectTimeoutRef.current);
            }
            if (natsClientRef.current) {
                natsClientRef.current.close();
                natsClientRef.current = null;
            }
            setNatsClient(null);
            isConnectingRef.current = false;
            reconnectAttemptsRef.current = 0;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [connectNats]);

    return { connectionStatus, natsClient };
};

export const useChatMessages = (
    setOpts: (updater: ViewerOptions | ((prevOpts: ViewerOptions) => ViewerOptions)) => void,
    // the inputs of the simulator (their names and ranges) and what to do when the agent changes them
    simulatorRef?: React.MutableRefObject<{
        format?: Record<string, { label?: string; units?: string; minValue?: number; maxValue?: number; type?: string; options?: string[] }>;
        onChange?: () => void;
    }>,
) => {
    const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

    const handleUpdateChatAssistantMessages = useCallback((newLlmMessage: any) => {
        setChatMessages((prevMessages: any) => {
            const newMessages = [...prevMessages];
            const newMessage = {
                userName: "Assistant",
                message: newLlmMessage.message,
                sender: newLlmMessage.sender,
                time: new Date().toLocaleTimeString(),
                mcpToolCalls: newLlmMessage.mcpToolCalls,
                charts: newLlmMessage.charts,
                ...(newLlmMessage.stopped ? { stopped: true } : {}),
                ...(newLlmMessage.translation ? { translation: newLlmMessage.translation } : {}),
            };
            // chat bilingüe: la pregunta en el otro idioma llega con la respuesta, y va a la última pregunta
            if (newLlmMessage.questionTranslation) {
                for (let i = newMessages.length - 1; i >= 0; i--) {
                    if (newMessages[i]?.sender === "user") {
                        newMessages[i] = { ...newMessages[i], translation: newLlmMessage.questionTranslation };
                        break;
                    }
                }
            }
            newMessages.push(newMessage);
            return newMessages;
        });

        if (newLlmMessage.sender === "assistant" && newLlmMessage.uiOpts != null) {
            // merged key by key into copies (the previous options are not changed); the collections of the
            // per-collection maps (sensorsVisibilityState...) are taken by their name, whatever its capitals
            const updateOpts = (opts: any, updates: any) => {
                for (const [key, value] of Object.entries(updates)) {
                    if (typeof value === "object" && value !== null) {
                        if (Array.isArray(value)) {
                            opts[key] = [...value];
                        } else {
                            const current = opts[key] ?? {};
                            const changes = isCollectionMapKey(key)
                                ? resolveCollectionKeys(value as Record<string, unknown>, current)
                                : value;
                            opts[key] = updateOpts({ ...current }, changes);
                        }
                    } else {
                        opts[key] = value;
                    }
                }
                return opts;
            };

            const rawUiOpts = { ...(newLlmMessage.uiOpts as Record<string, unknown>) };
            // a camera move is an action, not an option: it goes to the camera controller (Utils/cameraControl.ts)
            if (rawUiOpts.camera !== undefined) {
                sendCameraCommand(rawUiOpts.camera);
                delete rawUiOpts.camera;
            }
            // so are going to a slide or a frame, starting or stopping the simulator, the view of a panel, the range of
            // time of the charts and playing the animation of the FEM results (Utils/viewerCommands.ts)
            const viewerCommand = sanitizeViewerCommand(rawUiOpts.goTo, rawUiOpts.simulator, rawUiOpts.panel, rawUiOpts.timeRange);
            if (viewerCommand) sendViewerCommand(viewerCommand);
            const animationCommand = sanitizeAnimationCommand(rawUiOpts.femAnimation);
            // (after going to a slide: its animation)
            if (animationCommand) sendAnimationCommand(animationCommand, viewerCommand?.goTo !== undefined);
            delete rawUiOpts.goTo;
            delete rawUiOpts.simulator;
            delete rawUiOpts.femAnimation;
            delete rawUiOpts.panel;
            delete rawUiOpts.timeRange;
            // a lighting preset brings all its options (Utils/lighting.ts)
            const uiOpts: Record<string, any> = expandLightingUpdate(rawUiOpts);
            const simulator = simulatorRef?.current;
            let simulatorChanged = false;
            if (uiOpts.digitalTwinSimulatorState && typeof uiOpts.digitalTwinSimulatorState === "object") {
                const values = resolveSimulatorValues(uiOpts.digitalTwinSimulatorState, simulator?.format);
                simulatorChanged = Object.keys(values).length !== 0;
                if (simulatorChanged) uiOpts.digitalTwinSimulatorState = values;
                else delete uiOpts.digitalTwinSimulatorState;
            }
            setOpts((prevOpts) => updateOpts({ ...prevOpts }, uiOpts));
            if (simulatorChanged) simulator?.onChange?.();
        }

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return {
        chatMessages,
        setChatMessages,
        handleUpdateChatAssistantMessages,
    };
};

const PIPELINE_KNOWN_STATUSES = ["running", "stopped", "error"];
const PIPELINE_STATUS_GRACE_MS = 5000;
const PIPELINE_UNKNOWN_DELAY_MS = 1500;

export const usePipelineState = (
    digitalTwinSelected: IDigitalTwin | null,
    natsClient: NatsConnection | null,
    sim2stateTopic: string,
    setChatMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>,
) => {
    const [pipelineStatus, setPipelineStatus] = useState("unknown");
    const [pipelineLeaderReplicaIndex, setPipelineLeaderReplicaIndex] = useState<number>(-1);
    const userName = useLoggedUserLogin();

    // Cada réplica del pipeline puede contestar a "queryPipelineStatus" y las que no son líderes pueden decir
    // "unknown" justo antes o después de que el líder diga "running". Para que el icono de estado no parpadee
    // ni alterne entre Unknown y Running, un "unknown" no sustituye a un estado conocido recibido hace poco y,
    // si llega antes, se aplica con un pequeño retraso que se cancela cuando llega el estado conocido.
    const lastKnownStatusAt = useRef(0);
    const pendingUnknownTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastLeaderIndexAt = useRef(0);

    useEffect(() => {
        setPipelineStatus("unknown");
        setPipelineLeaderReplicaIndex(-1);
        lastKnownStatusAt.current = 0;
        lastLeaderIndexAt.current = 0;
        return () => {
            if (pendingUnknownTimer.current) clearTimeout(pendingUnknownTimer.current);
            pendingUnknownTimer.current = null;
        };
    }, [digitalTwinSelected?.digitalTwinUid]);

    const handlePipelineStatusChange = useCallback(
        (status: string) => {
            if (!digitalTwinSelected) {
                setPipelineStatus("unknown");
                return;
            }
            const normalized = typeof status === "string" ? status.toLowerCase() : "unknown";
            const isKnown = PIPELINE_KNOWN_STATUSES.includes(normalized);
            if (isKnown) {
                if (pendingUnknownTimer.current) clearTimeout(pendingUnknownTimer.current);
                pendingUnknownTimer.current = null;
                lastKnownStatusAt.current = Date.now();
                setPipelineStatus(normalized);
                return;
            }
            if (Date.now() - lastKnownStatusAt.current < PIPELINE_STATUS_GRACE_MS) return;
            if (pendingUnknownTimer.current) clearTimeout(pendingUnknownTimer.current);
            pendingUnknownTimer.current = setTimeout(() => {
                pendingUnknownTimer.current = null;
                setPipelineStatus("unknown");
            }, PIPELINE_UNKNOWN_DELAY_MS);
        },
        [digitalTwinSelected],
    );

    const handlePipelineLeaderReplicaIndexChange = useCallback(
        (index: number) => {
            if (!digitalTwinSelected) {
                setPipelineLeaderReplicaIndex(-1);
                return;
            }
            const isValid = typeof index === "number" && index >= 0;
            if (isValid) {
                lastLeaderIndexAt.current = Date.now();
                setPipelineLeaderReplicaIndex(index);
            } else if (Date.now() - lastLeaderIndexAt.current >= PIPELINE_STATUS_GRACE_MS) {
                setPipelineLeaderReplicaIndex(-1);
            }
        },
        [digitalTwinSelected],
    );

    // on the user's copy of sim2state, where every member of the group may publish (a Viewer may not publish on
    // the group's topic itself: README, "Permissions"); the answer comes on dtm2sim, as before
    const queryPipelineStatus = useCallback(() => {
        if (digitalTwinSelected && digitalTwinSelected.pipelineFileData !== "" && natsClient && sim2stateTopic !== "") {
            const subject = userName ? natsUserChatSubject(userName, sim2stateTopic) : sim2stateTopic;
            natsClient.publish(subject, JSON.stringify({ action: "queryPipelineStatus" }));
        }
    }, [digitalTwinSelected, natsClient, sim2stateTopic, userName]);

    const queryChatMessages = useCallback(() => {
        if (
            digitalTwinSelected &&
            digitalTwinSelected.pipelineFileData !== "" &&
            natsClient &&
            sim2stateTopic !== "" &&
            digitalTwinSelected.chatAssistantEnabled &&
            userName
        ) {
            // en la copia del usuario de sim2state: pipelines toma de ella quién pregunta
            natsClient.publish(
                natsUserChatSubject(userName, sim2stateTopic),
                JSON.stringify({ action: "queryChatMessages" }),
            );
        }
    }, [digitalTwinSelected, natsClient, sim2stateTopic, userName]);

    // The stored conversation of the user, and the images of its charts: the
    // history brings only their references (one NATS message is 1 MB at
    // most), and each image is asked for (queryChatChart) and comes alone.
    // They come to the user's inbox, which only that user can read.
    const requestedChartsRef = useRef<Set<string>>(new Set());
    const handleSetChatMessages = useCallback(
        (storedMessages: ChatMessage[] | undefined, owner?: string, chart?: ChatChart) => {
            if (owner && userName && owner !== userName) return;
            if (chart) {
                const [image] = sanitizeCharts([chart]);
                if (!image || !image.id || image.data === "") return;
                setChatMessages((prev: ChatMessage[]) =>
                    prev.map((m) =>
                        m.charts?.some((c) => c.id === image.id)
                            ? { ...m, charts: m.charts.map((c) => (c.id === image.id ? image : c)) }
                            : m,
                    ),
                );
                return;
            }
            if (storedMessages === undefined) return;
            const messages: ChatMessage[] = [];
            if (storedMessages == null) {
                storedMessages = [];
            }
            const missing: string[] = [];
            for (let i = 0; i < storedMessages.length; i++) {
                const msg = storedMessages[i];
                try {
                    const msgObject = JSON.parse(msg.message);
                    if (msgObject && msgObject.message) {
                        msg.message = msgObject.message;
                    }
                } catch (e) {}
                msg.charts = sanitizeCharts(msg.charts);
                msg.translation = sanitizeTranslation(msg.translation);
                msg.attachments = sanitizeAttachments(msg.attachments);
                for (const c of msg.charts) {
                    if (c.data === "" && c.id) missing.push(c.id);
                }
                messages.push(msg);
            }
            setChatMessages(messages);
            if (natsClient && sim2stateTopic !== "" && userName) {
                requestedChartsRef.current = new Set();
                for (const id of missing) {
                    if (requestedChartsRef.current.has(id)) continue;
                    requestedChartsRef.current.add(id);
                    natsClient.publish(
                        natsUserChatSubject(userName, sim2stateTopic),
                        JSON.stringify({ action: "queryChatChart", chartId: id }),
                    );
                }
            }
        },
        [setChatMessages, natsClient, sim2stateTopic, userName],
    );

    const handleRemoveChatAssistantHistory = useCallback(() => {
        if (
            digitalTwinSelected &&
            digitalTwinSelected.pipelineFileData !== "" &&
            natsClient &&
            sim2stateTopic !== "" &&
            userName
        ) {
            natsClient.publish(
                natsUserChatSubject(userName, sim2stateTopic),
                JSON.stringify({ action: "queryRemoveChatMessages" }),
            );
        }
    }, [digitalTwinSelected, natsClient, sim2stateTopic, userName]);

    return {
        pipelineStatus,
        pipelineLeaderReplicaIndex,
        handlePipelineStatusChange,
        handlePipelineLeaderReplicaIndexChange,
        handleSetChatMessages,
        queryPipelineStatus,
        queryChatMessages,
        handleRemoveChatAssistantHistory,
    };
};

export const usePipelineLogs = (
    setChatMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>,
    initialLogMessages: PipelineLog[] = [],
) => {
    // Only the newest MAX_PIPELINE_LOGS logs are kept
    const [logMessages, setLogMessages] = useState<PipelineLog[]>(() => capLogs(initialLogMessages));

    const handleUpdateLogMessages = useCallback(
        (newLogMessage: PipelineLog) => {
            setLogMessages((prevMessages) => appendCapped(prevMessages, newLogMessage));

            // The AI agent stopped and its node is restarting, or the organization crossed its monthly
            // LLM token limit (or its warning percentage): say so in the chat. (A failed prompt is
            // answered with its error.)
            if (newLogMessage.description === "AI agent failure" || newLogMessage.description === "LLM token limit") {
                setChatMessages((prevMessages: any) => {
                    const newChatMessages = [...prevMessages];
                    const newMessage = {
                        userName: "Assistant",
                        message: newLogMessage.message,
                        sender: "system" as "system",
                        time: new Date().toLocaleTimeString(),
                        mcpToolCalls: [],
                    };
                    newChatMessages.push(newMessage);
                    return newChatMessages;
                });
            }
        },
        [setChatMessages],
    );

    return {
        logMessages,
        setLogMessages,
        handleUpdateLogMessages,
    };
};

export const useOpenWindowTab = () => useCallback((url: string) => openWindowTab(url), []);

export const useLegendRenderer = () => {
    const [legendRenderer, setLegendRenderer] = useState<THREE.WebGLRenderer | null>(null);

    useEffect(() => {
        let renderer: THREE.WebGLRenderer | null = null;
        let active = true;

        try {
            renderer = new THREE.WebGLRenderer({ antialias: true });
            // three >= r152 usa salida sRGB por defecto (antes era lineal). En modo "legacy" se mantiene
            // la salida lineal para que la leyenda se vea igual que con three r137.
            renderer.outputColorSpace = LEGACY_COLOR_MANAGEMENT ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
            if (active) setLegendRenderer(renderer);
        } catch (e) {
            console.warn("useLegendRenderer: It can't create WebGL context", e);
            return;
        }

        return () => {
            active = false;
            if (renderer) {
                renderer.forceContextLoss();
                renderer.dispose();
            }
            setLegendRenderer(null);
        };
    }, []);

    return legendRenderer;
};

// The FEM results of the 3D model shown: that of a slide (each slide has its own model and results; none: no results),
// those of one of its FEM models (fem: its name; "" those of the FEM objects of the scene: Main/femModels.ts).
// A new model of the same slide (modelKey) reads them again, and keeps the last ones until they come: `ready` is the
// model whose results are held, or that has none, so that the Viewer shows the model with them (useModelSwap).
export const useFemResults = (
    digitalTwinSelected: Viewer3DProps["digitalTwinSelected"],
    legendRenderer: THREE.WebGLRenderer | null,
    opts: Pick<ViewerOptions, "femResultDate">,
    fetchFemResFileWorker: Worker,
    slideId?: string,
    modelKey?: string,
    fem = "",
) => {
    // the FEM model of the slide (none: the scene)
    const femQuery = fem ? `&fem=${encodeURIComponent(fem)}` : "";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const [femResultDates, setFemResultDates] = useState<string[]>([]);
    const [femResultFileNames, setFemResultFileNames] = useState<string[]>([]);
    const [femResultData, setFemResultData] = useState<any>(null);
    // the model (modelKey) that femResultData is of: the viewer draws it only with that model's objects
    const [femResultModel, setFemResultModel] = useState<string | undefined>(undefined);
    const [femSimulationGeneralInfo, setFemSimulationGeneralInfo] = useState<any>(null);
    const [ready, setReady] = useState<string | undefined>(undefined);
    const modelKeyRef = useRef(modelKey);
    modelKeyRef.current = modelKey;
    const slideOfData = useRef<string | undefined>(undefined);

    // Effect to fetch FEM result files list (another slide: those of its model; another model: its own)
    useEffect(() => {
        const wanted = modelKey;
        if (slideOfData.current !== slideId) {
            slideOfData.current = slideId;
            setFemResultData(null);
            setFemSimulationGeneralInfo(null);
        }
        setFemResultDates([]);
        setFemResultFileNames([]);
        if (digitalTwinSelected && slideId) {
            const config = axiosAuth(accessToken);
            const groupId = digitalTwinSelected.groupId;
            const digitalTwinId = digitalTwinSelected.id;
            let urlBase = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_file_list`;
            const urlFemResFolderBase = `${urlBase}/${groupId}/${digitalTwinId}`;
            const urlFemResFolder = `${urlFemResFolderBase}/femResJson?slide=${encodeURIComponent(slideId)}${femQuery}`;

            getAxiosInstance(refreshToken, authDispatch)
                .get(urlFemResFolder, config)
                .then((response: AxiosResponse<any, any>) => {
                    const femResFilesInfo: {
                        fileName: string;
                        lastModified: string;
                    }[] = response.data;
                    const dates = femResFilesInfo.map((fileInfo) => formatDateString(fileInfo.lastModified));
                    const fileNames = femResFilesInfo.map((fileInfo) => fileInfo.fileName.split("/").pop() ?? fileInfo.fileName);

                    setFemResultDates(dates);
                    setFemResultFileNames(fileNames);
                    if (dates.length === 0) {
                        setFemResultData(null);
                        setFemSimulationGeneralInfo(null);
                        setFemResultModel(wanted);
                        setReady(wanted);
                    }
                })
                .catch((error: AxiosError) => {
                    const warningMessage = "This model not have FEM results file.";
                    toast.warning(warningMessage);
                    setFemResultData(null);
                    setFemSimulationGeneralInfo(null);
                    setFemResultModel(wanted);
                    setReady(wanted);
                });
        } else setReady(wanted);
    }, [digitalTwinSelected, slideId, modelKey, femQuery, accessToken, refreshToken, authDispatch]);

    // Effect to load FEM result data
    useEffect(() => {
        if (!legendRenderer || !digitalTwinSelected || !slideId || femResultDates.length === 0 || femResultFileNames.length === 0) {
            return;
        }

        const wanted = modelKeyRef.current;
        // what comes after another slide or file was asked for is not shown
        let live = true;
        let stopWorker = () => undefined as void;
        let femResultDate = opts.femResultDate;
        // none chosen, or one of the results of another slide's model: the newest
        if (femResultDate === undefined || femResultDate === "-" || !femResultDates.includes(femResultDate)) {
            femResultDate = femResultDates[0];
        }

        if (femResultDate !== undefined) {
            const fileDateIndex = femResultDates.indexOf(femResultDate);
            const femResultFileName = femResultFileNames[fileDateIndex];
            const groupId = digitalTwinSelected.groupId;
            const digitalTwinId = digitalTwinSelected.id;
            let urlBase = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_download_file`;
            const urlFemResFileBase = `${urlBase}/${groupId}/${digitalTwinId}`;
            const urlFemResFile = `${urlFemResFileBase}/femResJson/${encodeURIComponent(femResultFileName)}?slide=${encodeURIComponent(slideId)}${femQuery}`;
            const config = axiosAuth(accessToken);
            // kept in the browser with the slide's model (those of each FEM model apart)
            const digitalTwinUid = `${slideModelCacheKey(digitalTwinSelected.digitalTwinUid, slideId)}${fem ? `--femres-${fem}` : ""}`;

            // what comes is shown only if it is FEM results: an answer of error (a file removed meanwhile, a session
            // that expired) is not, and it is not kept in the browser either
            const show = (given: any): boolean => {
                if (!isFemResultData(given)) return false;
                const femResData = withoutDerived(given);
                if (!live) return true;
                setFemResultData(femResData);
                setFemResultModel(wanted);
                readFemSimulationInfo(legendRenderer as THREE.WebGLRenderer, femResData, setFemSimulationGeneralInfo);
                setReady(wanted);
                return true;
            };
            const failed = (message = "FEM results file can not be downloaded") => {
                if (!live) return;
                toast.warning(message);
                setFemResultData(null);
                setFemSimulationGeneralInfo(null);
                setFemResultModel(wanted);
                setReady(wanted);
            };
            const downloaded = (femResData: any) => {
                if (!show(femResData)) return failed();
                writeFemResFile(digitalTwinUid, femResultFileName, femResData, femResultDate as string);
            };
            const download = () => {
                if (window.Worker) {
                    // (the worker is shared by the results of every FEM model shown: each one takes its own answer)
                    const onMessage = (e: MessageEvent<any>) => {
                        // the answer to another request (another slide, another FEM model): not this file
                        if (e.data?.urlFemResFile !== urlFemResFile) return;
                        stopListening();
                        downloaded(e.data.femResData);
                        reloadTable("digitalTwins");
                    };
                    const onError = () => {
                        stopListening();
                        failed();
                    };
                    const stopListening = () => {
                        fetchFemResFileWorker.removeEventListener("message", onMessage);
                        fetchFemResFileWorker.removeEventListener("error", onError);
                    };
                    stopWorker = stopListening;
                    fetchFemResFileWorker.addEventListener("message", onMessage);
                    fetchFemResFileWorker.addEventListener("error", onError);
                    fetchFemResFileWorker.postMessage({ urlFemResFile, accessToken, digitalTwinUid });
                } else {
                    getAxiosInstance(refreshToken, authDispatch)
                        .get(urlFemResFile, config)
                        .then((response: AxiosResponse<any, any>) => downloaded(response.data))
                        .catch(() => failed());
                }
            };

            const readJson = async () => {
                const exists = await existFemResFileLocallyStored(digitalTwinUid, femResultFileName, femResultDates, femResultFileNames);
                // a copy that is not results (kept by an earlier version) is downloaded again
                if (exists && show(await readFemResFile(digitalTwinUid, femResultFileName))) return;
                if (live) download();
            };
            // The newest results are read from their Parquet files, as they are needed (femSetReader.ts). The JSON, when
            // there are none (not converted yet, or browsers do not reach the storage) or they cannot be read; the
            // results of a .zip (GiD, Parquet files) have no JSON: they are waited for
            const isZip = /\.zip$/i.test(femResultFileName);
            const askAccess = async (): Promise<FemResultsAccess> => {
                const urlAccess = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_fem_results_access/${groupId}/${digitalTwinId}?slide=${encodeURIComponent(slideId)}${femQuery}`;
                return (await getAxiosInstance(refreshToken, authDispatch).get(urlAccess, config)).data;
            };
            const readSet = async (): Promise<string | null> => {
                if (fileDateIndex !== 0) return "only the newest results loaded as a .zip can be shown";
                for (let tries = 0; live; tries++) {
                    const access = await askAccess();
                    if (access?.manifest?.format === FEM_SET_FORMAT) {
                        // (a newer file came meanwhile: the list is read again with its model)
                        if (access.manifest.fileName !== femResultFileName) return "there are newer results: open the slide again";
                        const data = await openFemSet(access as SetAccess, askAccess, (error) =>
                            toast.error(`FEM results not read: ${error instanceof Error ? error.message : error}`, { toastId: "fem-set" }),
                        );
                        show(data);
                        return null;
                    }
                    if (access?.status === "failed") return `they could not be converted: ${access.problem}`;
                    if (access?.status === "unreachable") return "browsers do not reach the storage of the platform";
                    if (!isZip || access?.status !== "converting") return "they are not converted";
                    if (tries === 0) {
                        // (the 3D model does not wait for them)
                        toast.info("The FEM results are being converted: they will be shown in a moment", { toastId: "fem-converting" });
                        setFemResultData(null);
                        setFemSimulationGeneralInfo(null);
                        setFemResultModel(wanted);
                        setReady(wanted);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 3000));
                }
                return null;
            };
            readSet()
                .catch((error) => (error instanceof Error ? error.message : String(error)))
                .then((problem) => {
                    if (!live || problem === null) return;
                    if (isZip) failed(`The FEM results are not shown: ${problem}`);
                    else readJson();
                });
        }
        return () => {
            live = false;
            stopWorker();
        };
    }, [
        legendRenderer,
        digitalTwinSelected,
        slideId,
        femQuery,
        femResultDates,
        femResultFileNames,
        opts.femResultDate,
        fetchFemResFileWorker,
        accessToken,
        refreshToken,
        authDispatch,
    ]);

    return {
        femResultDates,
        femResultFileNames,
        femResultData,
        femResultModel,
        femSimulationGeneralInfo,
        ready,
    };
};

const deepEqual = (obj1: string | null, obj2: string | null) => {
    if (obj1 === obj2) return true;

    if (obj1 == null || obj2 == null) return obj1 === obj2;

    if (typeof obj1 !== "object" || typeof obj2 !== "object") {
        // Comparación especial para strings (scripts)
        if (typeof obj1 === "string" && typeof obj2 === "string") {
            const str1 = obj1.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
            const str2 = obj2.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
            return str1 === str2;
        }
        return obj1 === obj2;
    }

    const keys1 = Object.keys(obj1);
    const keys2 = Object.keys(obj2);

    if (keys1.length !== keys2.length) return false;

    for (let key of keys1) {
        if (!keys2.includes(key) || !deepEqual(obj1[key], obj2[key])) {
            return false;
        }
    }

    return true;
};

const normalizeFormData = (data: any, nodeType: string) => {
    const normalized = { ...data };

    // Normalizar valores numéricos
    if (typeof normalized.numOutputs === "string") {
        normalized.numOutputs = parseInt(normalized.numOutputs) || 0;
    }
    if (typeof normalized.duration === "string") {
        normalized.duration = parseFloat(normalized.duration) || 0;
    }
    if (typeof normalized.every === "string") {
        normalized.every = parseFloat(normalized.every) || 0;
    }

    if (nodeType === "MlModel") {
        if (typeof normalized.mlModelId === "string") {
            normalized.mlModelId = parseInt(normalized.mlModelId) || 0;
        }
    }

    const stringFields = ["label", "topic", "to", "subject", "body", "chatId", "telegramBotToken", "message"];
    stringFields.forEach((field) => {
        if (normalized[field] === undefined || normalized[field] === null) {
            normalized[field] = "";
        }
    });

    return normalized;
};

export const useFormChanges = (selectedNode: any) => {
    const [hasChanges, setHasChanges] = useState(false);
    const originalDataRef = useRef(null);

    const checkForChangesInternal = useCallback(
        (currentData: any, nodeType: string) => {
            if (!originalDataRef.current || !selectedNode) {
                setHasChanges(false);
                return false;
            }

            const normalizedCurrent = normalizeFormData(currentData, nodeType);
            const hasChanged = !deepEqual(originalDataRef.current, normalizedCurrent);
            setHasChanges(hasChanged);
            return hasChanged;
        },
        [selectedNode],
    );

    const setOriginalData = useCallback((data: any, nodeType: string) => {
        const normalizedData = normalizeFormData(data, nodeType);
        originalDataRef.current = normalizedData;
        setHasChanges(false);
    }, []);

    const createInputChangeHandler = useCallback(
        (setFormData: (arg0: (prev: any) => any) => void) => {
            return (field: any, value: any) => {
                setFormData((prev: any) => {
                    const newData = {
                        ...prev,
                        [field]: value,
                    };

                    if (field.includes("Script")) {
                        checkForChangesInternal(newData, selectedNode?.type);
                    } else {
                        setTimeout(() => {
                            checkForChangesInternal(newData, selectedNode?.type);
                        }, 0);
                    }

                    return newData;
                });
            };
        },
        [selectedNode, checkForChangesInternal],
    );

    const createDebugToggleHandler = useCallback(
        (
            setFormData: (arg0: (prev: any) => any) => void,
            isDebugEnabled: any,
            setIsDebugEnabled: (arg0: boolean) => void,
        ) => {
            return () => {
                const newDebugState = !isDebugEnabled;
                setIsDebugEnabled(newDebugState);

                setFormData((prev: any) => {
                    const newData = {
                        ...prev,
                        debugEnabled: newDebugState,
                        debug: newDebugState ? "on" : "off",
                    };

                    setTimeout(() => {
                        checkForChangesInternal(newData, selectedNode?.type);
                    }, 0);

                    return newData;
                });
            };
        },
        [selectedNode, checkForChangesInternal],
    );

    // Función pública para verificar cambios (mantener compatibilidad)
    const checkForChanges = useCallback(
        (currentData: any, nodeType: string) => {
            return checkForChangesInternal(currentData, nodeType);
        },
        [checkForChangesInternal],
    );

    return {
        hasChanges,
        setOriginalData,
        checkForChanges,
        createInputChangeHandler,
        createDebugToggleHandler,
    };
};

// useImageFrame — replaces the previous version in hooks.ts.
//
// Frames no longer go through React state. With `imageUrl` as state of
// DigitalTwin3DViewer, every frame (10 per second) re-rendered the whole
// viewer: the R3F <Canvas> and <Model> with dozens of inline props, the
// header, the handlers, useNatsSubscription… even while the 3D view was
// hidden. When a render took longer than the gap between frames, the
// picture fell behind.
//
// Now a frame is handed to whoever is listening (ImageFrame) through a
// stable store, and nothing else re-renders. `handleImageUrlChange` keeps
// its name and signature, so useNatsSubscription is called exactly as
// before, but its identity is now stable: before, it changed on every
// render, and any effect depending on it ran again on every frame.

export type { FrameStore } from "../Workspace/frameStore";

export const useImageFrame = () => {
    // Lazy init: the store is created once and is never null, so no `!` is needed.
    const [{ store, publish }] = useState(createFrameStore);

    // topicRef: the topic the frame arrived on (each Image panel shows one topic, or all of them)
    const handleImageUrlChange = useCallback(
        (imageBytes: Uint8Array, mimeType: string, topicRef?: string) => {
            // Copy: the NATS client may reuse the buffer behind msg.data.
            const blob = new Blob([imageBytes.slice()], { type: mimeType });
            publish(blob, topicRef);
        },
        [publish],
    );

    return {
        frameStore: store,
        handleImageUrlChange,
    };
};

const createPipelineData = (pipelineNodes: IPipelineNode[], pipelineEdges: IPipelineEdge[]): any => {
    const nodes = [] as any[];
    const wiresData = new Map<string, NodeWireData>();
    const nodeNumOutputs = new Map<string, number>();

    for (const edge of pipelineEdges) {
        const sourceNode = edge.source;
        const targetNode = edge.target;
        const outputIndex = edge.sourceHandle ? parseInt(edge.sourceHandle.split("-")[1], 10) : 0;

        const keyWire = `${sourceNode}-${outputIndex}-${targetNode}`;
        if (!wiresData.has(keyWire)) {
            wiresData.set(keyWire, {
                nodeEndUid: targetNode,
                outputIndex,
            });

            const currentNumOutputs = nodeNumOutputs.get(sourceNode) || 0;
            if (!nodeNumOutputs.has(sourceNode)) {
                nodeNumOutputs.set(sourceNode, outputIndex + 1);
            } else {
                nodeNumOutputs.set(sourceNode, Math.max(currentNumOutputs, outputIndex + 1));
            }
        }
    }

    for (const node of pipelineNodes) {
        const settings = node.data.settings;
        const nodeUid = node.id;
        const numOutputs = nodeNumOutputs.get(nodeUid) || 0;
        const debug = node.data.debug || "off";
        const wires = new Array(numOutputs).fill(null).map(() => [] as { nodeEndUid: string }[]);
        for (let [keyNodeUid, wireData] of Array.from(wiresData.entries())) {
            keyNodeUid = keyNodeUid.split("-")[0]; // Extract the nodeUid from the key
            if (keyNodeUid === nodeUid) {
                const newWireItem = {
                    nodeEndUid: wireData.nodeEndUid,
                };
                wires[wireData.outputIndex].push(newWireItem);
            }
        }
        const nodeData = {
            name: node.data.label,
            nodeUid,
            type: node.type,
            x: node.position.x,
            y: node.position.y,
            numOutputs,
            debug,
            settings,
            wires,
        };
        nodes.push(nodeData);
    }

    return nodes;
};

const isStoredPipelineDataChanged = (digitalTwinSelected: IDigitalTwin, pipelineDataNodes: any): boolean => {
    const pipelineDataNodesAux = JSON.parse(JSON.stringify(pipelineDataNodes));
    for (let inode = 0; inode < pipelineDataNodesAux.length; inode++) {
        if (Object.keys(pipelineDataNodesAux[inode].settings).length !== 0) {
            pipelineDataNodesAux[inode].settings = JSON.stringify(pipelineDataNodesAux[inode].settings);
        }
    }

    if (!digitalTwinSelected || !digitalTwinSelected.pipelineFileData) {
        return true;
    }

    const existingPipelineDataString = JSON.stringify(JSON.parse(digitalTwinSelected.pipelineFileData));
    if (JSON.stringify(pipelineDataNodesAux) !== existingPipelineDataString) {
        return true;
    }
    return false;
};

const deployPipeline = (
    pipelineNodes: IPipelineNode[],
    pipelineEdges: IPipelineEdge[],
    handlePipelineUiChanged: (isChanged: boolean) => void,
    handleSetPipelineLogsOpen: (open: boolean) => void,
    refreshDigitalTwins: () => void,
    params: UsePipelineActionsParamsProps,
    onPipelineImported?: (nodes: any[], edges: any[]) => void,
) => {
    const { digitalTwinSelected, accessToken, refreshToken, authDispatch } = params;
    if (!digitalTwinSelected) {
        toast.error("No digital twin selected.");
        return;
    }

    const pipelineDataNodes = createPipelineData(pipelineNodes, pipelineEdges);
    const config = axiosAuth(accessToken);
    const groupId = digitalTwinSelected.groupId;
    const digitalTwinId = digitalTwinSelected.id;
    const urlUploadPipelineBase = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_pipeline`;
    const urlUploadPipeline = `${urlUploadPipelineBase}/${groupId}/${digitalTwinId}`;

    if (pipelineDataNodes && pipelineDataNodes.length === 0) {
        getAxiosInstance(refreshToken, authDispatch)
            .delete(urlUploadPipeline, config)
            .then((response: AxiosResponse<any, any>) => {
                handleSetPipelineLogsOpen(true);
                handlePipelineUiChanged(false);
                toast.success(response.data.message);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
            })
            .finally(() => {
                digitalTwinSelected.pipelineFileData = "";
                refreshDigitalTwins();
            });
        return;
    }

    if (isStoredPipelineDataChanged(digitalTwinSelected, pipelineDataNodes)) {
        const pipelineFileName = `pipeline_${digitalTwinSelected.digitalTwinUid}.yml`;
        const pipelineFileLastModifDate = formatDateString(new Date().toISOString());
        for (let inode = 0; inode < pipelineDataNodes.length; inode++) {
            if (Object.keys(pipelineDataNodes[inode].settings).length !== 0) {
                pipelineDataNodes[inode].settings = JSON.stringify(pipelineDataNodes[inode].settings);
            }
        }
        const newPipelineData = {
            pipelineFileName,
            pipelineFileLastModifDate,
            nodes: pipelineDataNodes,
        };

        if (digitalTwinSelected.pipelineFileData === "") {
            getAxiosInstance(refreshToken, authDispatch)
                .post(urlUploadPipeline, newPipelineData, config)
                .then((response: AxiosResponse<any, any>) => {
                    handleSetPipelineLogsOpen(true);
                    handlePipelineUiChanged(false);
                    digitalTwinSelected.pipelineFileData = JSON.stringify(pipelineDataNodes);
                    toast.success(response.data.message);
                })
                .catch((error: AxiosError) => {
                    axiosErrorHandler(error, authDispatch);
                })
                .finally(() => {
                    refreshDigitalTwins();
                });
        } else {
            getAxiosInstance(refreshToken, authDispatch)
                .patch(urlUploadPipeline, newPipelineData, config)
                .then((response: AxiosResponse<any, any>) => {
                    handleSetPipelineLogsOpen(true);
                    handlePipelineUiChanged(false);
                    digitalTwinSelected.pipelineFileData = JSON.stringify(pipelineDataNodes);
                    toast.success(response.data.message);
                })
                .catch((error: AxiosError) => {
                    axiosErrorHandler(error, authDispatch);
                })
                .finally(() => {
                    refreshDigitalTwins();
                });
        }
    } else {
        const reinitialize = false;
        const urlSetPipelineActionBase = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_pipeline_action`;
        const urlSetPipelineAction = `${urlSetPipelineActionBase}/${groupId}/${digitalTwinId}`;
        const pipelineAction = {
            action: "restart",
            reinitialize,
        };

        getAxiosInstance(refreshToken, authDispatch)
            .post(urlSetPipelineAction, pipelineAction, config)
            .then((response: AxiosResponse<any, any>) => {
                handleSetPipelineLogsOpen(true);
                handlePipelineUiChanged(false);
                toast.success(response.data.message);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
            });
    }
};

const stopPipeline = (handleSetPipelineLogsOpen: (open: boolean) => void, params: UsePipelineActionsParamsProps) => {
    const { digitalTwinSelected, accessToken, refreshToken, authDispatch } = params;
    if (!digitalTwinSelected) {
        toast.error("No digital twin selected.");
        return;
    }
    const groupId = digitalTwinSelected.groupId;
    const digitalTwinId = digitalTwinSelected.id;
    const config = axiosAuth(accessToken);
    const urlSetPipelineActionBase = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_pipeline_action`;
    const urlSetPipelineAction = `${urlSetPipelineActionBase}/${groupId}/${digitalTwinId}`;
    const pipelineAction = {
        action: "stop",
        reinitialize: false,
    };

    getAxiosInstance(refreshToken, authDispatch)
        .post(urlSetPipelineAction, pipelineAction, config)
        .then((response: AxiosResponse<any, any>) => {
            handleSetPipelineLogsOpen(true);
            toast.success(response.data.message);
        })
        .catch((error: AxiosError) => {
            axiosErrorHandler(error, authDispatch);
        });
};

const reinitializePipeline = (
    handleSetPipelineLogsOpen: (open: boolean) => void,
    params: UsePipelineActionsParamsProps,
) => {
    if (!params.digitalTwinSelected) {
        toast.error("No digital twin selected.");
        return;
    }
    const { digitalTwinSelected, accessToken, refreshToken, authDispatch } = params;
    const config = axiosAuth(accessToken);
    const groupId = digitalTwinSelected.groupId;
    const digitalTwinId = digitalTwinSelected.id;
    const urlSetPipelineActionBase = `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_pipeline_action`;
    const urlSetPipelineAction = `${urlSetPipelineActionBase}/${groupId}/${digitalTwinId}`;
    const reinitialize = true;
    const pipelineAction = {
        action: "restart",
        reinitialize,
    };

    getAxiosInstance(refreshToken, authDispatch)
        .post(urlSetPipelineAction, pipelineAction, config)
        .then((response: AxiosResponse<any, any>) => {
            handleSetPipelineLogsOpen(true);
            toast.success(response.data.message);
        })
        .catch((error: AxiosError) => {
            axiosErrorHandler(error, authDispatch);
        });
};

export const createNodesAndEdges = (
    existingNodes: any[],
    existingEdges: any[],
    pipelineNodesData: any,
    natsClient: NatsConnection | null,
    natsSubjectsData: INatsSubjectData[],
) => {
    const nodes = [];
    const edges = [];
    let maxY = 0;
    const existingNodeNameSet = new Set<string>();
    const existingNodeUidSet = new Set<string>();
    if (existingNodes && existingNodes.length > 0) {
        for (const node of existingNodes) {
            nodes.push(node);
            existingNodeNameSet.add(node.data.label);
            existingNodeUidSet.add(node.id);
            if (node.position.y > maxY) {
                maxY = node.position.y;
            }
        }
    }

    if (existingEdges && existingEdges.length > 0) {
        for (const edge of existingEdges) {
            edges.push(edge);
        }
    }

    const nodeUidMap = new Map();
    const pipelineNodes = [] as any[];
    for (const node of pipelineNodesData) {
        if (!existingNodeNameSet.has(node.name) && !existingNodeUidSet.has(node.nodeUid)) {
            pipelineNodes.push(node);
        } else {
            let newNodeUid = nanoid(20).replace(/-/g, "x").replace(/_/g, "X");
            const newNode = { ...node, nodeUid: newNodeUid };
            pipelineNodes.push(newNode);
            nodeUidMap.set(node.nodeUid, newNodeUid);
        }
    }

    for (let inode = 0; inode < pipelineNodes.length; inode++) {
        const node = pipelineNodes[inode];
        for (let outputIndex = 0; outputIndex < node.wires.length; outputIndex++) {
            const wireArray = node.wires[outputIndex];
            if (wireArray && wireArray.length > 0) {
                for (let wireIdx = 0; wireIdx < wireArray.length; wireIdx++) {
                    const wire = wireArray[wireIdx];
                    if (nodeUidMap.has(wire.nodeEndUid)) {
                        pipelineNodes[inode].wires[outputIndex][wireIdx].nodeEndUid = nodeUidMap.get(wire.nodeEndUid);
                    }
                }
            }
        }
    }

    let newNodesMinY = 0;
    for (let inode = 0; inode < pipelineNodes.length; inode++) {
        const node = pipelineNodes[inode];
        if (inode === 0) {
            newNodesMinY = node.y;
        } else {
            if (node.y < newNodesMinY!) {
                newNodesMinY = node.y;
            }
        }
    }

    if (newNodesMinY < 40) {
        maxY += 40 - newNodesMinY;
    }

    for (let inode = 0; inode < pipelineNodes.length; inode++) {
        const nodeItem = pipelineNodes[inode];

        let settings = nodeItem.settings || {};
        if (typeof settings === "string") {
            settings = JSON.parse(settings);
        }

        const nodeData = {
            label: nodeItem.name,
            nodeUid: nodeItem.nodeUid,
            numOutputs: nodeItem.numOutputs || 0,
            debug: nodeItem.debug || "off",
            settings,
        };

        let yPosition = nodeItem.y || 0;
        yPosition += maxY;
        const position = {
            x: nodeItem.x || 0,
            y: yPosition,
        };

        if (nodeItem.type === "Inject" || nodeItem.type === "Approval" || nodeItem.type === "Alarm") {
            (nodeData as any).natsSubjectsData = natsSubjectsData;
            (nodeData as any).natsClient = natsClient;
        }

        nodes.push({
            id: nodeItem.nodeUid,
            type: nodeItem.type,
            position,
            data: nodeData,
        });

        for (let iedge = 0; iedge < nodeItem.wires.length; iedge++) {
            const wireArray = nodeItem.wires[iedge];
            if (wireArray && wireArray.length > 0) {
                for (const wire of wireArray) {
                    edges.push({
                        id: `${nodeItem.nodeUid}-${iedge}-${wire.nodeEndUid}`,
                        source: nodeItem.nodeUid,
                        target: wire.nodeEndUid,
                        sourceHandle: `${nodeData.nodeUid}-${iedge}`,
                    });
                }
            }
        }
    }

    return { nodes, edges };
};

// Serializa nodos y conexiones al formato de nodos del YAML (el mismo que lee createNodesAndEdges)
export const pipelineToYamlNodes = (pipelineNodes: IPipelineNode[], pipelineEdges: IPipelineEdge[]) => {
    // Las conexiones se agrupan por nodo origen y salida. No se usa edge.id para obtener el origen porque
    // las conexiones creadas en el editor tienen ids "xy-edge__..." y se perdían al descargar el YAML.
    const wiresBySource = new Map<string, Map<string, NodeWireData>>();
    const nodeNumOutputs = new Map<string, number>();

    for (const edge of pipelineEdges) {
        const sourceNode = edge.source;
        const targetNode = edge.target;
        const outputIndex = edge.sourceHandle ? parseInt(edge.sourceHandle.split("-")[1], 10) || 0 : 0;
        const keyWire = `${sourceNode}-${outputIndex}-${targetNode}`;
        if (!wiresBySource.has(sourceNode)) wiresBySource.set(sourceNode, new Map());
        const sourceWires = wiresBySource.get(sourceNode)!;
        if (!sourceWires.has(keyWire)) {
            sourceWires.set(keyWire, { nodeEndUid: targetNode, outputIndex });
            nodeNumOutputs.set(sourceNode, Math.max(nodeNumOutputs.get(sourceNode) || 0, outputIndex + 1));
        }
    }

    const nodes = [] as any[];
    for (const node of pipelineNodes) {
        const nodeUid = node.id;
        const numOutputs = Math.max(nodeNumOutputs.get(nodeUid) || 0, (node.data as any).numOutputs || 0);
        const wires = new Array(numOutputs).fill(null).map(() => [] as { nodeEndUid: string }[]);
        for (const wireData of Array.from(wiresBySource.get(nodeUid)?.values() ?? [])) {
            wires[wireData.outputIndex].push({ nodeEndUid: wireData.nodeEndUid });
        }
        nodes.push({
            name: node.data.label,
            nodeUid,
            type: node.type,
            x: node.position.x,
            y: node.position.y,
            numOutputs,
            debug: (node.data as any).debug || "off",
            settings: node.data.settings,
            wires,
        });
    }

    return nodes;
};

// The nodes "Download YAML" saves: the selected ones (and the wires between them) when some are selected, else all
export const yamlDownloadSelection = (pipelineNodes: IPipelineNode[], pipelineEdges: IPipelineEdge[]) => {
    const selected = pipelineNodes.filter((node: any) => node.selected);
    if (selected.length === 0) return { nodes: pipelineNodes, edges: pipelineEdges, partial: false };
    const ids = new Set(selected.map((node) => node.id));
    return {
        nodes: selected,
        edges: pipelineEdges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
        partial: true,
    };
};

const downloadYamlFile = (
    digitalTwinSelected: IDigitalTwin | null,
    pipelineNodes: IPipelineNode[],
    pipelineEdges: IPipelineEdge[],
) => {
    if (!digitalTwinSelected) {
        toast.error("No digital twin selected.");
        return;
    }

    // with nodes selected, only those, and only the wires between them (the format of copy and paste)
    const { nodes: chosenNodes, edges: chosenEdges, partial } = yamlDownloadSelection(pipelineNodes, pipelineEdges);
    const nodes = pipelineToYamlNodes(chosenNodes, chosenEdges);
    const pipelineData = {
        nodes,
    };

    const yamlContentString = YAML.stringify(pipelineData);
    const blob = new Blob([yamlContentString], { type: "text/yaml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = partial
        ? `pipeline_${digitalTwinSelected.digitalTwinUid}_${nodes.length}_nodes.yml`
        : `pipeline_${digitalTwinSelected.digitalTwinUid}.yml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
};

interface UsePipelineActionsParamsProps {
    digitalTwinSelected: IDigitalTwin | null;
    accessToken: string;
    refreshToken: string;
    authDispatch: React.Dispatch<any>;
}

export const usePipelineActions = (
    pipelineNodes: IPipelineNode[],
    pipelineEdges: IPipelineEdge[],
    setPipelineNodes: React.Dispatch<any>,
    setPipelineEdges: React.Dispatch<any>,
    handlePipelineUiChanged: (isChanged: boolean) => void,
    handleSetPipelineLogsOpen: (open: boolean) => void,
    natsClient: NatsConnection | null,
    natsSubjectsData: INatsSubjectData[],
    refreshDigitalTwins: () => void,
    params: UsePipelineActionsParamsProps,
    onPipelineImported?: (nodes: any[], edges: any[]) => void,
) => {
    const handleDeployPipeline = useCallback(() => {
        deployPipeline(
            pipelineNodes,
            pipelineEdges,
            handlePipelineUiChanged,
            handleSetPipelineLogsOpen,
            refreshDigitalTwins,
            params,
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pipelineNodes, pipelineEdges, refreshDigitalTwins, params]);

    const handleFileUpload = useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => {
            const file = event.target.files?.[0];
            if (file) {
                const reader = new FileReader();
                reader.onload = (e) => {
                    const content = e.target?.result as string;
                    try {
                        const yamlData = YAML.parse(content);
                        const newPipelineNodes = yamlData.nodes || [];
                        const { nodes, edges } = createNodesAndEdges(
                            pipelineNodes,
                            pipelineEdges,
                            newPipelineNodes,
                            natsClient,
                            natsSubjectsData,
                        );
                        if (onPipelineImported) {
                            // El editor coloca los nodos nuevos siguiendo al ratón hasta que se hace clic
                            const existingNodeIds = new Set(pipelineNodes.map((node) => node.id));
                            const existingEdgeIds = new Set(pipelineEdges.map((edge) => edge.id));
                            const importedNodes = nodes.filter((node) => !existingNodeIds.has(node.id));
                            const importedEdges = edges.filter((edge) => !existingEdgeIds.has(edge.id));
                            if (importedNodes.length === 0) {
                                toast.warning("The YAML file does not contain any pipeline node");
                                return;
                            }
                            onPipelineImported(importedNodes, importedEdges);
                        } else {
                            setPipelineNodes(nodes);
                            setPipelineEdges(edges);
                            handlePipelineUiChanged(true);
                            toast.success("YAML file loaded successfully");
                        }
                    } catch (error) {
                        toast.error("Error parsing YAML file");
                        console.error("YAML parsing error:", error);
                    }
                };
                reader.onerror = () => {
                    toast.error("Error reading file");
                };
                reader.readAsText(file);
            }
            event.target.value = "";
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [pipelineNodes, pipelineEdges, natsClient, natsSubjectsData, onPipelineImported],
    );

    const handleDownloadYamlFile = useCallback(() => {
        downloadYamlFile(params.digitalTwinSelected, pipelineNodes, pipelineEdges);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [params.digitalTwinSelected, pipelineNodes, pipelineEdges]);

    const handleStopPipeline = useCallback(() => {
        stopPipeline(handleSetPipelineLogsOpen, params);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [params]);

    const handleReinitiatePipeline = useCallback(() => {
        reinitializePipeline(handleSetPipelineLogsOpen, params);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [params]);

    return {
        handleDeployPipeline,
        handleStopPipeline,
        handleFileUpload,
        handleDownloadYamlFile,
        handleReinitiatePipeline,
    };
};

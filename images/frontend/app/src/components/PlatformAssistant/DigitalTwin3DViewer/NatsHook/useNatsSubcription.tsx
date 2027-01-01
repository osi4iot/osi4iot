import { createSavedModelWait, femModelUpdateOf, SAVED_MODEL } from "../Objects/femUpdate";
import type { FemMix } from "../Objects/femContent";
import { femMixOfMessage, withFemMix } from "../Objects/femPlay";
import { sanitizeAnimationCommand, sendAnimationCommand } from "../Utils/viewerCommands";
import { useEffect, useRef } from "react";
import { objectFieldValue } from "../ViewerTools/objectFields";
import { sanitizeTranslation } from "../ChatAssitant/chatLanguages";
import { sanitizeAttachments } from "../ChatAssitant/chatAttachments";
import { type NatsConnection } from "@nats-io/nats-core";
import { StringCodec } from "../../../../tools/natsCodec";
import * as THREE from "three";
import { matches, mqttTopicToNatsSubject } from "./tools";
import { IAssetObject, IFemSimulationObject, IGenericObject, IMqttTopicData, INatsSubjectData, ISensorObject } from "../Main/Model";
import { AssetState, FemSimulationObjectState, GenericObjectState, isSensorValue, SensorState } from "../ViewerTools/ViewerUtils";
import { IThreeMesh } from "../Types/threeInterfaces";
import formatDateString from "../../../../tools/formatDate";
import { ChatChart, ChatMessage, LlmMessage } from "../ChatAssitant/ChatAssistant";
import { sanitizeCharts } from "../ChatAssitant/chatCharts";
import { sanitizeConfirmations } from "../ChatAssitant/ChatConfirmations";
import { PipelineLog } from "../Pipeline/PipelineLogs";
import { IMessage } from "./interfaces";
import { natsInboxPrefix, natsUserInboxSubject, USER_PRIVATE_TOPIC_REFS } from "../../../../tools/natsInbox";
import { sendCameraCommand } from "../Utils/cameraControl";
import { scopeReaches } from "../Workspace/liveValues";
import { type NewSlideModel, newSlideModelOf } from "../Workspace/pipelineModel";
import { createSimulationFilter, ownSimulation } from "../Workspace/ownSimulation";
import { announceGeoSet, newGeoSetOf } from "../Workspace/map/geoSets";

const sc = StringCodec();

// what the 3D model takes to be the saved one again: FEM_UPDATE_MS of DigitalTwin3DViewer, and its rendering
const SAVED_MODEL_MS = 250;

const useNatsSubscription = (
    natsClient: NatsConnection | null,
    natsSubjects: string | string[],
    natsSubjectsData: INatsSubjectData[],
    topicIdBySensorRef: Record<string, Id>,
    sensorsState: Record<string, SensorState>,
    assetsState: Record<string, AssetState>,
    genericObjectsState: Record<string, GenericObjectState>,
    femSimulationObjectsState: FemSimulationObjectState[],
    digitalTwinSimulatorSendData: boolean,
    sensorObjects: ISensorObject[],
    assetObjects: IAssetObject[],
    genericObjects: IGenericObject[],
    femSimulationObjects: IFemSimulationObject[],
    setAssetsState: React.Dispatch<React.SetStateAction<Record<string, AssetState>>>,
    setSensorsState: React.Dispatch<React.SetStateAction<Record<string, SensorState>>>,
    setGenericObjectsState: React.Dispatch<React.SetStateAction<Record<string, GenericObjectState>>>,
    setFemSimulationObjectsState: React.Dispatch<React.SetStateAction<FemSimulationObjectState[]>>,
    femResultData: any,
    setFemResFilesLastUpdate: (femResFilesLastUpdate: Date) => void,
    isGroupDTDemo: boolean,
    setDigitalTwinState: React.Dispatch<React.SetStateAction<string>>,
    handleImageUrlChange: (imageBytes: Uint8Array, mimeType: string, topicRef?: string) => void,
    handleUpdateChatAssistantMessages: (newMessage: LlmMessage) => void,
    handleUpdateLogMessages: (newLogMessage: PipelineLog) => void,
    handlePipelineStatusChange: (pipelineStatus: string, tabs?: Record<string, string>) => void,
    handlePipelineLeaderReplicaIndexChange: (index: number) => void,
    handleSetChatMessages: (messages: ChatMessage[] | undefined, owner?: string, chart?: ChatChart) => void,
    // usuario conectado: las respuestas del AI Agent y su historial llegan a su buzón (natsUserInboxSubject)
    userName?: string,
    // the scope (slide, or slide:frame) whose 3D model is shown: a message of another one ("$slide") does not move it
    modelSlideRef?: { current: string | undefined },
    // set here: gives the model of a scope the messages it missed while it was not shown
    replayRef?: { current: ((scope: string) => void) | null },
    // the pipeline saved a new 3D model in a slide (dtm2sim)
    onNewSlideModel?: (model: NewSlideModel, update: any) => void,
    // the pipeline sends the FEM model as it is now (dtm2sim, femModelUpdate); true: the one shown is going to be another
    onFemModelUpdate?: (update: any) => boolean,
    // ...or a history of the coefficients of its states (dtm2sim, femResultsHistory); null: other coefficients came, which
    // end the one played
    onFemHistory?: (history: any) => void,
    // ...or other values of the variables that its results depend on (dtm2sim, femResultsParameters); with the reason why
    // they are not shown, when they were not calculated together
    onFemParameters?: (problem: string) => void,
) => {
    let femResultNames: string[] = [];
    if (femSimulationObjects.length && Array.isArray(femResultData?.metadata?.resultFields)) {
        femResultNames = femResultData.metadata.resultFields.map(
            (resultField: { resultName: string }) => resultField.resultName,
        );
    }

    const stateRef = useRef({
        sensorsState,
        assetsState,
        genericObjectsState,
        femSimulationObjectsState,
        digitalTwinSimulatorSendData,
        femResultNames,
        femResultData,
    });

    useEffect(() => {
        stateRef.current = {
            sensorsState,
            assetsState,
            genericObjectsState,
            femSimulationObjectsState,
            digitalTwinSimulatorSendData,
            femResultNames,
            femResultData,
        };
    });

    // Everything the messages are applied to, as it is now. The subscriptions last while the connection does, so
    // they read it here: the 3D model of a slide is loaded after the viewer opens (when its slide is shown), and its
    // objects (sensors, FEM meshes…) given when the subscriptions started would be those of no model at all.
    const live = useRef({
        natsSubjectsData,
        topicIdBySensorRef,
        sensorObjects,
        assetObjects,
        genericObjects,
        femSimulationObjects,
        setAssetsState,
        setSensorsState,
        setGenericObjectsState,
        setFemSimulationObjectsState,
        setFemResFilesLastUpdate,
        isGroupDTDemo,
        setDigitalTwinState,
        handleImageUrlChange,
        handleUpdateChatAssistantMessages,
        handleUpdateLogMessages,
        handlePipelineStatusChange,
        handlePipelineLeaderReplicaIndexChange,
        handleSetChatMessages,
        onNewSlideModel,
        onFemModelUpdate,
        onFemHistory,
        onFemParameters,
    });
    live.current = {
        natsSubjectsData,
        topicIdBySensorRef,
        sensorObjects,
        assetObjects,
        genericObjects,
        femSimulationObjects,
        setAssetsState,
        setSensorsState,
        setGenericObjectsState,
        setFemSimulationObjectsState,
        setFemResFilesLastUpdate,
        isGroupDTDemo,
        setDigitalTwinState,
        handleImageUrlChange,
        handleUpdateChatAssistantMessages,
        handleUpdateLogMessages,
        handlePipelineStatusChange,
        handlePipelineLeaderReplicaIndexChange,
        handleSetChatMessages,
        onNewSlideModel,
        onFemModelUpdate,
        onFemHistory,
        onFemParameters,
    };
    // (the first render's functions serve: they only read what live and stateRef have now)
    const savedModel = useRef<ReturnType<typeof createSavedModelWait<IMessage>> | null>(null);
    savedModel.current ??= createSavedModelWait<IMessage>(
        () => live.current.onFemModelUpdate?.(SAVED_MODEL) ?? false,
        (message) => applyValues(message),
        SAVED_MODEL_MS,
    );
    useEffect(() => () => savedModel.current?.drop(), []);
    // a message applied to the model and the rest of the page (as everything is now: live, stateRef)
    const apply = (receivedMessage: IMessage) => {
        const update = receivedMessage.isDtm2sim && typeof receivedMessage.message === "string" ? femModelUpdateOf(receivedMessage.message) : null;
        if (update === SAVED_MODEL) {
            if (savedModel.current?.hold(receivedMessage)) return;
        } else if (update) {
            savedModel.current?.drop();
            live.current.onFemModelUpdate?.(update);
        }
        applyValues(receivedMessage);
    };
    const applyValues = (receivedMessage: IMessage) => {
        const s = stateRef.current;
        const l = live.current;
        updateObjectsState(
            receivedMessage,
            l.natsSubjectsData,
            l.topicIdBySensorRef,
            s.sensorsState,
            s.assetsState,
            s.genericObjectsState,
            s.femSimulationObjectsState,
            s.digitalTwinSimulatorSendData,
            l.sensorObjects,
            l.assetObjects,
            l.genericObjects,
            l.femSimulationObjects,
            l.setAssetsState,
            l.setSensorsState,
            l.setGenericObjectsState,
            l.setFemSimulationObjectsState,
            s.femResultNames,
            l.setFemResFilesLastUpdate,
            l.isGroupDTDemo,
            l.setDigitalTwinState,
            l.handleUpdateChatAssistantMessages,
            l.handleUpdateLogMessages,
            l.handlePipelineStatusChange,
            l.handlePipelineLeaderReplicaIndexChange,
            l.handleSetChatMessages,
            s.femResultData,
            l.onFemHistory,
            l.onFemParameters,
        );
    };
    const missed = useRef(createMissedMessages());
    // the last answers that everybody sees (dtm2sim), for when this person ends its own simulation
    const common = useRef(createMissedMessages());

    // the subjects listened to: subscribed again when they change (the twin's topics read after the connection)
    const subjectsKey = JSON.stringify([
        [natsSubjects].flat(),
        userName ?? "",
        natsSubjectsData.filter((d) => d.natsSubject && USER_PRIVATE_TOPIC_REFS.includes(d.topicRef)).map((d) => d.natsSubject),
    ]);

    useEffect(() => {
        if (!natsClient) return;
        const subjects = [natsSubjects].flat().map(mqttTopicToNatsSubject);
        const inboxPrefix = userName ? `${natsInboxPrefix(userName)}.` : "";
        if (userName) {
            for (const data of natsSubjectsData) {
                if (data.natsSubject && USER_PRIVATE_TOPIC_REFS.includes(data.topicRef)) {
                    subjects.push(natsUserInboxSubject(userName, data.natsSubject));
                }
            }
        }
        const subscriptions = subjects.map((subject) => natsClient.subscribe(subject));
        const abortController = new AbortController();
        const filterSimulation = createSimulationFilter();
        const refOf = (subject: string) =>
            live.current.natsSubjectsData.find((d) => d.natsSubject && matches(mqttTopicToNatsSubject(d.natsSubject), subject))?.topicRef ?? "";
        const offSent = ownSimulation.onSent((natsSubject, text) => {
            if (isOtherSlide(text, modelSlideRef?.current)) return;
            // (once this render ends: with the first message, the page does not know yet that it simulates)
            window.setTimeout(() => apply({ topic: mqttTopicToNatsSubject(natsSubject), message: text, isDtm2sim: false }));
        });

        for (const sub of subscriptions) {
            (async () => {
                for await (const msg of sub) {
                    if (abortController.signal.aborted) break;

                    let subject = mqttTopicToNatsSubject(msg.subject);
                    if (!subjects.some((pattern) => matches(pattern, subject))) continue;
                    // lo que llega al buzón del usuario se trata como del tópico (llm2sim, state2sim)
                    const fromInbox = inboxPrefix !== "" && subject.startsWith(inboxPrefix);
                    if (fromInbox) subject = subject.slice(inboxPrefix.length);

                    // Check Content-Type header to decide how to process the payload
                    const contentType = msg.headers?.get("Content-Type") ?? "";

                    if (contentType.startsWith("image/")) {
                        // (not those of another window of this user that simulates)
                        if (fromInbox && filterSimulation(refOf(subject), true, msg.headers, null) !== "show") continue;
                        // Binary image payload — pass bytes and mime type directly,
                        // no JSON parsing needed
                        // the topic it came on, for the Image panels that show only one topic
                        const source = live.current.natsSubjectsData.find(
                            (data) => data.natsSubject && matches(mqttTopicToNatsSubject(data.natsSubject), subject),
                        );
                        live.current.handleImageUrlChange(msg.data, contentType, source?.topicRef);
                        continue;
                    }

                    // JSON payload — decode and pass to state update logic
                    const receivedMessage: IMessage = {
                        topic: subject,
                        message: sc.decode(msg.data),
                    };

                    // a geo set saved or removed in a slide: its Map panels read the sets again (map/geoSets.ts)
                    const geoNotice = typeof receivedMessage.message === "string" ? newGeoSetOf(receivedMessage.message) : null;
                    if (geoNotice && live.current.natsSubjectsData.some((d) => d.topicRef === "dtm2sim" && d.natsSubject && matches(mqttTopicToNatsSubject(d.natsSubject), subject))) {
                        announceGeoSet(geoNotice);
                        continue;
                    }
                    const newModel = typeof receivedMessage.message === "string" ? newSlideModelOf(receivedMessage.message) : null;
                    if (newModel && live.current.natsSubjectsData.some((d) => d.topicRef === "dtm2sim" && d.natsSubject && matches(mqttTopicToNatsSubject(d.natsSubject), subject))) {
                        live.current.onNewSlideModel?.(newModel, femModelUpdateOf(receivedMessage.message as string));
                        continue;
                    }
                    receivedMessage.isDtm2sim = live.current.natsSubjectsData.some((d) => d.topicRef === "dtm2sim" && d.natsSubject && matches(mqttTopicToNatsSubject(d.natsSubject), subject));
                    if (typeof receivedMessage.message === "string") {
                        const shown = filterSimulation(refOf(subject), fromInbox, msg.headers, parsed(receivedMessage.message));
                        if (receivedMessage.isDtm2sim && !fromInbox) {
                            common.current.keep(messageScope(receivedMessage.message) ?? "", receivedMessage);
                        }
                        if (shown !== "show") continue;
                    }
                    if (typeof receivedMessage.message === "string" && isOtherSlide(receivedMessage.message, modelSlideRef?.current)) {
                        // kept for its model, until it is shown again (what moves a model: not the chat, nor the logs)
                        const ref = live.current.natsSubjectsData.find((d) => d.natsSubject && matches(mqttTopicToNatsSubject(d.natsSubject), subject))?.topicRef;
                        if (ref && !NOT_REPLAYED.includes(ref)) missed.current.keep(messageScope(receivedMessage.message) as string, receivedMessage);
                        continue;
                    }
                    apply(receivedMessage);
                }
            })().catch(() => undefined); // a refused subject ends its subscription: noted by the connection
        }

        return () => {
            abortController.abort();
            offSent();
            for (const sub of subscriptions) {
                sub.unsubscribe();
            }
        };

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [natsClient, subjectsKey]);

    // the simulation of this person ended: the model takes again what everybody sees (once the initial state of its objects
    // is set, as when any simulation stops)
    useEffect(
        () =>
            ownSimulation.onEnd(() =>
                window.setTimeout(() => {
                    const scope = modelSlideRef?.current;
                    common.current.of(scope ?? "").forEach((message, i) => window.setTimeout(() => apply(message), 60 * i));
                }, 100),
            ),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    );

    // the messages the model of a scope missed while it was not shown (the last one of each topic), given to it once
    // it is shown again; one after the other, so that each one sees the state the previous one left
    useEffect(() => {
        if (!replayRef) return;
        replayRef.current = (scope: string) => {
            missed.current.take(scope).forEach((message, i) =>
                window.setTimeout(() => {
                    if (modelSlideRef?.current === scope) apply(message);
                }, 60 * (i + 1)),
            );
        };
        return () => {
            replayRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [replayRef]);
};

const parsed = (text: string): unknown => {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
};

const updateObjectsState = (
    recievedMessage: IMessage,
    natsSubjectsData: INatsSubjectData[],
    topicIdBySensorRef: Record<string, Id>,
    sensorsState: Record<string, SensorState>,
    assetsState: Record<string, AssetState>,
    genericObjectsState: Record<string, GenericObjectState>,
    femSimulationObjectsState: FemSimulationObjectState[],
    digitalTwinSimulatorSendData: boolean,
    sensorObjects: ISensorObject[],
    assetObjects: IAssetObject[],
    genericObjects: IGenericObject[],
    femSimulationObjects: IFemSimulationObject[],
    setAssetsState: React.Dispatch<React.SetStateAction<Record<string, AssetState>>>,
    setSensorsState: React.Dispatch<React.SetStateAction<Record<string, SensorState>>>,
    setGenericObjectsState: React.Dispatch<React.SetStateAction<Record<string, GenericObjectState>>>,
    setFemSimulationObjectsState: React.Dispatch<React.SetStateAction<FemSimulationObjectState[]>>,
    femResultNames: string[],
    setFemResFilesLastUpdate: (femResFilesLastUpdate: Date) => void,
    isGroupDTDemo: boolean,
    setDigitalTwinState: React.Dispatch<React.SetStateAction<string>>,
    // Note: handleImageUrlChange is no longer a parameter here — image messages
    // are intercepted before reaching this function (see Content-Type check above)
    handleUpdateChatAssistantMessages: (newMessage: LlmMessage) => void,
    handleUpdateLogMessages: (newLogMessage: PipelineLog) => void,
    handlePipelineStatusChange: (pipelineStatus: string, tabs?: Record<string, string>) => void,
    handlePipelineLeaderReplicaIndexChange: (index: number) => void,
    handleSetChatMessages: (messages: ChatMessage[] | undefined, owner?: string, chart?: ChatChart) => void,
    femResultData?: any,
    onFemHistory?: (history: any) => void,
    onFemParameters?: (problem: string) => void,
) => {
    const natsSubjects = natsSubjectsData
        .map((subjectData) => subjectData.natsSubject)
        .filter((subject) => subject !== "");
    const sim2dtmTopicId = natsSubjectsData.filter((subjectData) => subjectData.topicRef === "sim2dtm")[0].topicId;
    const dev2simTopicId = natsSubjectsData.filter((subjectData) => subjectData.topicRef === "dev2sim")[0].topicId;
    const natsSubjectIndex = natsSubjects.findIndex(
        (subject) => subject === mqttTopicToNatsSubject(recievedMessage.topic),
    );
    const messageTopicId = natsSubjectsData[natsSubjectIndex].topicId;
    const messageTopicRef = natsSubjectsData[natsSubjectIndex].topicRef;
    // the values that move the objects of the scene whatever the simulator does: those sent for it (dev2sim) and
    // those the pipeline computes (dtm2sim: a field of the message, as hangar.PT1)
    const fromTwinOrDevice = dev2simTopicId === messageTopicId || messageTopicRef === "dtm2sim";
    let natsMessage: any;
    try {
        natsMessage = JSON.parse(recievedMessage.message as string);
        if (natsMessage) {
            const messagePayloadKeys = Object.keys(natsMessage);
            const sensorsNewState = { ...sensorsState };
            let isSensorStateChanged = false;
            const assestsNewState = { ...assetsState };
            let isAssetStateChanged = false;
            const genericObjectNewState = { ...genericObjectsState };
            let isGenericObjectsStateChanged = false;
            let isfemSimulationObjectsStateChanged = false;

            let femSimulationObjectsNewState = femSimulationObjectsState.map((obj) => ({
                ...obj,
                resultFieldModalValues: Object.fromEntries(
                    Object.entries(obj.resultFieldModalValues).map(([key, value]) => [key, [...value]]),
                ),
            }));

            let digitalTwinState = "OK";

            // the pipeline moves the animation of the FEM results (a slider of the simulator over a precomputed
            // analysis): its bar follows it, as the commands of the AI agent
            if (messageTopicRef === "dtm2sim") {
                const animation = sanitizeAnimationCommand(natsMessage.femAnimation);
                if (animation) sendAnimationCommand(animation);
            }

            if (isGroupDTDemo && messageTopicRef === "dev2pdb_3") {
                genericObjects.forEach((obj) => {
                    const objName = obj.node.name;
                    if (objName === "EMPTY_CONTROL_POINTER") {
                        setOrientationForGroupDemoDT(obj.node, natsMessage);
                    }
                });
            }

            if (messageTopicRef === "llm2sim" && typeof natsMessage.transcription === "string") {
                // pregunta de voz (sensor "Mobile audio", Telegram) transcrita en el pipeline, que también la envía
                // al AI Agent: se muestra en el chat como del usuario (ver DigitalTwin3DViewer)
                handleUpdateChatAssistantMessages({
                    message: natsMessage.transcription,
                    userName: typeof natsMessage.userName === "string" ? natsMessage.userName : undefined,
                    via: typeof natsMessage.via === "string" ? natsMessage.via : undefined,
                    attachments: sanitizeAttachments(natsMessage.attachments),
                    uiOpts: {},
                    mcpToolCalls: [],
                    sender: "user",
                });
            } else if (messageTopicRef === "llm2sim") {
                const newMessage: LlmMessage = {
                    message: natsMessage.message,
                    uiOpts: natsMessage.uiOpts,
                    mcpToolCalls: natsMessage.mcpToolCalls,
                    charts: sanitizeCharts(natsMessage.charts),
                    confirmations: sanitizeConfirmations(natsMessage.confirmations),
                    sender: "assistant",
                    // chat bilingüe: la respuesta y la pregunta en el otro idioma
                    translation: sanitizeTranslation(natsMessage.translation),
                    questionTranslation: sanitizeTranslation(natsMessage.questionTranslation),
                    // la pregunta se paró con el botón Stop
                    ...(natsMessage.stopped === true ? { stopped: true } : {}),
                };
                handleUpdateChatAssistantMessages(newMessage);
            }

            if (messageTopicRef === "dtmlog") {
                const newLogMessage: PipelineLog = {
                    level: natsMessage.level,
                    component: natsMessage.component,
                    name: natsMessage.name,
                    uid: natsMessage.uid,
                    message: natsMessage.message,
                    description: natsMessage.description,
                    outputIndex: natsMessage.outputIndex || 0,
                    payload: natsMessage.payload || {},
                    state: natsMessage.state || {},
                    date: formatDateString(new Date().toISOString()),
                    receivedAt: Date.now(),
                };
                handleUpdateLogMessages(newLogMessage);
            }

            if (messageTopicRef === "state2sim") {
                if (natsMessage.pipelineStatus !== undefined) {
                    handlePipelineStatusChange(natsMessage.pipelineStatus, natsMessage.tabs);
                }
                if (natsMessage.replicaIndexLeader !== undefined) {
                    handlePipelineLeaderReplicaIndexChange(natsMessage.replicaIndexLeader);
                }
                // the conversation of a user, or a chart of it: each viewer keeps its user's only
                if (natsMessage.chatMessages !== undefined || natsMessage.chatChart !== undefined) {
                    handleSetChatMessages(natsMessage.chatMessages, natsMessage.userName, natsMessage.chatChart);
                }
            }

            if (
                (messageTopicRef.slice(0, 7) === "dev2pdb" && !digitalTwinSimulatorSendData) ||
                fromTwinOrDevice ||
                (messageTopicRef === "sim2dtm" && digitalTwinSimulatorSendData)
            ) {
                sensorObjects.forEach((obj) => {
                    const objName = obj.node.name;
                    const sensorRef = obj.node.userData.sensorRef;
                    const sensorTopicId = topicIdBySensorRef[sensorRef];
                    if (
                        sensorTopicId === messageTopicId ||
                        sim2dtmTopicId === messageTopicId ||
                        fromTwinOrDevice
                    ) {
                        const fieldName = obj.node.userData.fieldName;
                        const value = objectFieldValue(natsMessage, fieldName);
                            if (value !== undefined) {
                            let stateString = sensorsNewState[objName].stateString;
                            if (
                                isSensorValue(value)
                            ) {
                                if (sensorTopicId === messageTopicId || messageTopicRef === "dtm2sim") stateString = "on";
                                sensorsNewState[objName] = {
                                    ...sensorsNewState[objName],
                                    stateString,
                                    sensorValue: value,
                                    valueTimestamp: Date.now(),
                                };
                                isSensorStateChanged = true;
                            }
                        }
                    }
                    const animationType = obj.node.userData.animationType;
                    // an endless clip with a value plays at that speed (0 stops it: a fan that turns while its motor runs)
                    if (animationType === "blenderTemporary" || animationType === "blenderEndless") {
                        const clipSensorRef = obj.node.userData.clipSensorRef;
                        const clipTopicId = topicIdBySensorRef[clipSensorRef];
                        if (
                            (clipTopicId !== undefined && clipTopicId === messageTopicId) ||
                            sim2dtmTopicId === messageTopicId ||
                            fromTwinOrDevice
                        ) {
                            let clipValue = sensorsNewState[objName].clipValue;
                            const fieldName = obj.node.userData.clipFieldName;
                            const value = objectFieldValue(natsMessage, fieldName);
                                if (value !== undefined) {
                                if (typeof value === "number") {
                                    clipValue = value;
                                    isSensorStateChanged = true;
                                }
                            }
                            sensorsNewState[objName] = { ...sensorsNewState[objName], clipValue };
                        }
                    }
                });

                assetObjects.forEach((obj) => {
                    const objName = obj.node.name;
                    const animationType = obj.node.userData.animationType;
                    if (animationType === "blenderTemporary") {
                        const clipSensorRef = obj.node.userData.clipSensorRef;
                        const clipTopicId = topicIdBySensorRef[clipSensorRef];
                        if (
                            (clipTopicId !== undefined && clipTopicId === messageTopicId) ||
                            sim2dtmTopicId === messageTopicId ||
                            fromTwinOrDevice
                        ) {
                            let clipValue = assestsNewState[objName].clipValue;
                            const fieldName = obj.node.userData.clipFieldName;
                            const value = objectFieldValue(natsMessage, fieldName);
                                if (value !== undefined) {
                                if (typeof value === "number") {
                                    clipValue = value;
                                    isAssetStateChanged = true;
                                }
                            }
                            assestsNewState[objName] = { ...assestsNewState[objName], clipValue };
                        }
                    }
                });

                genericObjects.forEach((obj) => {
                    const objName = obj.node.name;
                    const animationType = obj.node.userData.animationType;
                    if (animationType === "blenderTemporary") {
                        const clipSensorRef = obj.node.userData.clipSensorRef;
                        const clipTopicId = topicIdBySensorRef[clipSensorRef];
                        if (
                            (clipTopicId !== undefined && clipTopicId === messageTopicId) ||
                            sim2dtmTopicId === messageTopicId ||
                            fromTwinOrDevice
                        ) {
                            let clipValue = genericObjectNewState[objName].clipValue;
                            const fieldName = obj.node.userData.clipFieldName;
                            const value = objectFieldValue(natsMessage, fieldName);
                                if (value !== undefined) {
                                if (typeof value === "number") {
                                    clipValue = value;
                                    isGenericObjectsStateChanged = true;
                                }
                            }
                            genericObjectNewState[objName] = { ...genericObjectNewState[objName], clipValue };
                        }
                    }
                });

                femSimulationObjects.forEach((obj, index) => {
                    const clipSensorRef = obj.node.userData.clipSensorRef;
                    const clipTopicId = topicIdBySensorRef[clipSensorRef];
                    if (
                        (clipTopicId !== undefined && clipTopicId === messageTopicId) ||
                        sim2dtmTopicId === messageTopicId ||
                        fromTwinOrDevice
                    ) {
                        if (
                            femSimulationObjectsNewState[index] !== undefined &&
                            femSimulationObjectsNewState[index].clipValue !== null
                        ) {
                            let clipValue = femSimulationObjectsNewState[index].clipValue;
                            const fieldName = obj.node.userData.clipFieldName;
                            if (fieldName !== undefined) {
                                const value = objectFieldValue(natsMessage, fieldName);
                                    if (value !== undefined) {
                                    if (typeof value === "number") {
                                        clipValue = value;
                                        isfemSimulationObjectsStateChanged = true;
                                    }
                                }
                                femSimulationObjectsNewState[index] = {
                                    ...femSimulationObjectsNewState[index],
                                    clipValue,
                                };
                            }
                        }
                    }
                });
            }

            // the camera driven by a pipeline (e.g. the pose of a phone camera): {camera: {position, quaternion,
            // fov, follow...}} (Utils/cameraControl.ts)
            if (messageTopicRef === "dtm2sim" && natsMessage.camera !== undefined) {
                sendCameraCommand(natsMessage.camera);
            }
            if (messageTopicRef === "dtm2sim" || messageTopicRef === "llm2sim") {
                let eventTriggerTopicType = "dev2pdb";
                if (messagePayloadKeys.includes("eventTriggerTopicType")) {
                    eventTriggerTopicType = natsMessage["eventTriggerTopicType"];
                }
                if (
                    (digitalTwinSimulatorSendData && eventTriggerTopicType === "sim2dtm") ||
                    (!digitalTwinSimulatorSendData &&
                        (eventTriggerTopicType === "dev2pdb" ||
                            eventTriggerTopicType === "dev2pdb_wt" ||
                            eventTriggerTopicType === "dev2sim" ||
                            eventTriggerTopicType === "llm2sim"))
                ) {
                    sensorObjects.forEach((obj) => {
                        const objName = obj.node.name;
                        const fieldName = obj.node.userData.fieldName;
                        let llmResponseValue: null | number = null;
                        if (eventTriggerTopicType === "llm2sim" && messagePayloadKeys.includes("uiOpts")) {
                            const dtSimState = natsMessage.uiOpts?.digitalTwinSimulatorState;
                            if (dtSimState != null && dtSimState[fieldName] != null) {
                                llmResponseValue = natsMessage.uiOpts.digitalTwinSimulatorState[fieldName];
                            }
                        }
                        const fieldValue = llmResponseValue === null ? objectFieldValue(natsMessage, fieldName) : llmResponseValue;
                        if (fieldValue !== undefined) {
                            const value = fieldValue;
                            if (
                                isSensorValue(value)
                            ) {
                                sensorsNewState[objName] = { ...sensorsNewState[objName], sensorValue: value };
                                isSensorStateChanged = true;
                            }
                        }
                        if (obj.node.blenderAnimationTypes.includes("blenderEndless")) {
                            let clipValue = genericObjectNewState[objName].clipValue;
                            const fieldName = "endlessTimeFactor";
                            if (messagePayloadKeys.indexOf(fieldName) !== -1) {
                                const value = natsMessage[fieldName][objName];
                                if (typeof value === "number") {
                                    clipValue = value;
                                    isSensorStateChanged = true;
                                }
                            }
                            sensorsNewState[objName] = { ...sensorsNewState[objName], clipValue };
                        }

                        // any node of the model named in customAnimation (animationType "custom" is not needed)
                        if (messagePayloadKeys.includes("customAnimation")) {
                            updateCustomAnimationState(obj.node, natsMessage);
                        }

                        if (obj.node.onOffObjectNames.length !== 0) {
                            const fieldName = "objectOnOff";
                            if (messagePayloadKeys.includes(fieldName)) {
                                setObjectsOnOff(obj.node, natsMessage[fieldName]);
                            }
                        }
                    });

                    assetObjects.forEach((obj) => {
                        const objName = obj.node.name;
                        if (obj.node.blenderAnimationTypes.includes("blenderEndless")) {
                            let clipValue = assestsNewState[objName].clipValue;
                            const fieldName = "endlessTimeFactor";
                            if (messagePayloadKeys.indexOf(fieldName) !== -1) {
                                const value = natsMessage[fieldName][objName];
                                if (typeof value === "number") {
                                    clipValue = value;
                                    isAssetStateChanged = true;
                                }
                            }
                            assestsNewState[objName] = { ...assestsNewState[objName], clipValue };
                        }

                        // any node of the model named in customAnimation (animationType "custom" is not needed)
                        if (messagePayloadKeys.includes("customAnimation")) {
                            updateCustomAnimationState(obj.node, natsMessage);
                        }

                        if (obj.node.onOffObjectNames.length !== 0) {
                            const fieldName = "objectOnOff";
                            if (messagePayloadKeys.includes(fieldName)) {
                                setObjectsOnOff(obj.node, natsMessage[fieldName]);
                            }
                        }

                        if (natsMessage.assetPartsState !== undefined) {
                            const assetPartIndex = obj.node.userData.assetPartIndex;
                            const stateNumber = parseInt(natsMessage.assetPartsState[assetPartIndex - 1], 10);
                            if (stateNumber === 1) {
                                assestsNewState[objName] = { ...assestsNewState[objName], stateString: "alerting" };
                                digitalTwinState = "Alerting";
                            } else if (stateNumber === 0) {
                                assestsNewState[objName] = { ...assestsNewState[objName], stateString: "ok" };
                            }
                            isAssetStateChanged = true;
                        }
                    });

                    genericObjects.forEach((obj) => {
                        const objName = obj.node.name;
                        if (obj.node.blenderAnimationTypes.includes("blenderEndless")) {
                            let clipValue = genericObjectNewState[objName].clipValue;
                            const fieldName = "endlessTimeFactor";
                            if (messagePayloadKeys.indexOf(fieldName) !== -1) {
                                const value = natsMessage[fieldName][objName];
                                if (typeof value === "number") {
                                    clipValue = value;
                                    isGenericObjectsStateChanged = true;
                                }
                            }
                            genericObjectNewState[objName] = { ...genericObjectNewState[objName], clipValue };
                        }

                        // any node of the model named in customAnimation (animationType "custom" is not needed)
                        if (messagePayloadKeys.includes("customAnimation")) {
                            updateCustomAnimationState(obj.node, natsMessage);
                        }

                        if (obj.node.onOffObjectNames.length !== 0) {
                            const fieldName = "objectOnOff";
                            if (messagePayloadKeys.includes(fieldName)) {
                                setObjectsOnOff(obj.node, natsMessage[fieldName]);
                            }
                        }
                    });

                    femSimulationObjects.forEach((obj, index) => {
                        const objName = obj.node.name;
                        if (obj.node.blenderAnimationTypes.includes("blenderEndless")) {
                            let clipValue = genericObjectNewState[objName].clipValue;
                            const fieldName = "endlessTimeFactor";
                            if (messagePayloadKeys.indexOf(fieldName) !== -1) {
                                const value = natsMessage[fieldName][objName];
                                if (typeof value === "number") {
                                    clipValue = value;
                                    isfemSimulationObjectsStateChanged = true;
                                }
                            }
                            femSimulationObjectsNewState[index] = { ...femSimulationObjectsNewState[index], clipValue };
                        }

                        if (obj.node.customAnimationObjectNames.length !== 0) {
                            const fieldName = "customAnimation";
                            if (messagePayloadKeys.includes(fieldName)) {
                                updateCustomAnimationState(obj.node, natsMessage);
                                const customAnimationPayloadKeys = Object.keys(natsMessage.customAnimation[objName]);
                                if (customAnimationPayloadKeys.indexOf("position") !== -1) {
                                    const wirePos = obj.node.position;
                                    obj.wireFrameMesh.position.set(wirePos.x, wirePos.y, wirePos.z);
                                }
                                if (customAnimationPayloadKeys.indexOf("scale") !== -1) {
                                    const wireScale = obj.node.scale;
                                    obj.wireFrameMesh.scale.set(wireScale.x, wireScale.y, wireScale.z);
                                }
                                if (customAnimationPayloadKeys.indexOf("quaternion") !== -1) {
                                    const qres = obj.node.quaternion;
                                    obj.wireFrameMesh.quaternion.set(qres.x, qres.y, qres.z, qres.w);
                                }
                            }
                        }

                        if (obj.node.onOffObjectNames.length !== 0) {
                            const fieldName = "objectOnOff";
                            if (messagePayloadKeys.includes(fieldName)) {
                                setObjectsOnOff(obj.node, natsMessage[fieldName]);
                            }
                        }

                        if (natsMessage.femResultsModalValues !== undefined) {
                            for (let imesh = 0; imesh < femSimulationObjectsState.length; imesh++) {
                                for (let ires = 0; ires < femResultNames.length; ires++) {
                                    const resultName = femResultNames[ires];
                                    const femResultsModalValue = natsMessage.femResultsModalValues[imesh]?.[ires];
                                    // a message of another model: it does not say anything of this field
                                    if (!Array.isArray(femResultsModalValue)) continue;
                                    femSimulationObjectsNewState[imesh].resultFieldModalValues[resultName] =
                                        femResultsModalValue;
                                    isfemSimulationObjectsStateChanged = true;
                                }
                            }
                        }
                    });

                    // the coefficients of the states, by their names or in their order
                    let mix: FemMix | null = null;
                    let problem = "";
                    try {
                        mix = femMixOfMessage(femResultData, natsMessage.femResultsModalValues, natsMessage.femResultsParameters);
                    } catch (error) {
                        problem = error instanceof Error ? error.message : String(error);
                    }
                    if (mix && femSimulationObjects.length !== 0) {
                        femSimulationObjectsNewState = withFemMix(femResultData, femSimulationObjectsNewState, mix);
                        isfemSimulationObjectsStateChanged = true;
                    }
                    if (messageTopicRef === "dtm2sim") {
                        if (natsMessage.femResultsHistory) onFemHistory?.(natsMessage.femResultsHistory);
                        else if (natsMessage.femResultsModalValues !== undefined || natsMessage.femResultsParameters !== undefined) onFemHistory?.(null);
                        if (mix?.place || problem) onFemParameters?.(problem || mix?.place?.notices.join("; ") || "");
                    }

                    if (natsMessage.newFemResFile !== undefined) {
                        const femResFilesLastUpdate = new Date();
                        setFemResFilesLastUpdate(femResFilesLastUpdate);
                    }
                }
            }

            if (isSensorStateChanged) setSensorsState(sensorsNewState);
            if (isAssetStateChanged) {
                setAssetsState(assestsNewState);
                setDigitalTwinState(digitalTwinState);
            }
            if (isGenericObjectsStateChanged) setGenericObjectsState(genericObjectNewState);
            if (isfemSimulationObjectsStateChanged) setFemSimulationObjectsState(femSimulationObjectsNewState);
        }
    } catch (error) {
        console.log("Error reading NATS message: ", error);
    }
};

// The nodes named in customAnimation that are in this object (the object itself or a descendant). Before, only the
// nodes with the property animationType = "custom" in the glb were moved; a model exported without it (OC4.glb, the
// rotor "rotate") could not be animated. The message names the node, which is enough.
export const updateCustomAnimationState = (node: IThreeMesh, natsMessage: any) => {
    const animation = natsMessage.customAnimation;
    if (animation !== undefined && animation !== null && typeof animation === "object") {
        for (const objName of Object.keys(animation)) {
            if (!animation[objName] || typeof animation[objName] !== "object") continue;
            const messagePayloadKeys = Object.keys(natsMessage.customAnimation[objName]);
            const msgData = natsMessage.customAnimation[objName];
            findObjectAndSetCustomProperties(node, objName, messagePayloadKeys, msgData);
        }
    }
};

const findObjectAndSetCustomProperties = (
    node: IThreeMesh,
    objName: string,
    messagePayloadKeys: string[],
    msgData: any,
) => {
    if (node.name === objName) {
        if (messagePayloadKeys.indexOf("position") !== -1) {
            const values = msgData["position"];
            if (Array.isArray(values) && values.length === 3) {
                node.position.set(values[0], values[1], values[2]);
            }
        }
        if (messagePayloadKeys.indexOf("scale") !== -1) {
            const values = msgData["scale"];
            if (Array.isArray(values) && values.length === 3) {
                node.scale.set(values[0], values[1], values[2]);
            }
        }
        if (messagePayloadKeys.indexOf("quaternion") !== -1) {
            const values = msgData["quaternion"];
            if (Array.isArray(values) && values.length === 4) {
                const qr = new THREE.Quaternion(values[0], values[1], values[2], values[3]);
                // the orientation of the node in the glb, kept the first time it is moved (nodes without animationType
                // "custom" do not have it from the loading)
                if (!node.quaternionIni) node.quaternionIni = new THREE.Quaternion().copy(node.quaternion);
                const qres = new THREE.Quaternion().multiplyQuaternions(qr, node.quaternionIni);
                node.quaternion.set(qres.x, qres.y, qres.z, qres.w);
            }
        }
        return;
    } else {
        for (const childNode of node.children) {
            findObjectAndSetCustomProperties(childNode as IThreeMesh, objName, messagePayloadKeys, msgData);
        }
    }
};

const setOrientationForGroupDemoDT = (node: IThreeMesh, natsMessage: any) => {
    if (natsMessage.mobile_quaternion) {
        const mobile_quaternion = natsMessage.mobile_quaternion;
        const quaternion = [mobile_quaternion[0], mobile_quaternion[2], -mobile_quaternion[1], mobile_quaternion[3]];
        const qr = new THREE.Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
        const qres = new THREE.Quaternion().multiplyQuaternions(qr, node.quaternionIni);
        node.quaternion.set(qres.x, qres.y, qres.z, qres.w);
    }
};

const setObjectsOnOff = (node: IThreeMesh, natsMessage: any) => {
    const msgObjNames = Object.keys(natsMessage);
    const objNamesFiltered = node.onOffObjectNames.filter((objName) => msgObjNames.includes(objName));
    for (const objName of objNamesFiltered) {
        const onOff = natsMessage[objName];
        findOnOffObjectAndSetProperty(node, objName, onOff);
    }
};

const findOnOffObjectAndSetProperty = (node: IThreeMesh, objName: string, onOff: string) => {
    if (node.name === objName) {
        if (onOff === "on") {
            node.visible = true;
        } else if (onOff === "off") {
            node.visible = false;
        }
        return;
    } else {
        for (const childNode of node.children) {
            findOnOffObjectAndSetProperty(childNode as IThreeMesh, objName, onOff);
        }
    }
};

export default useNatsSubscription;

// The scope a message names ("$slide": a slide, or a frame of its canvas, "<slide>:<frame>"), or null
export const messageScope = (text: string): string | null => {
    if (!text.includes('"$slide"')) return null;
    try {
        const value = JSON.parse(text);
        return !!value && typeof value === "object" && typeof value.$slide === "string" ? value.$slide : null;
    } catch {
        return null;
    }
};

// A message of another scope than that of the model shown: of another slide, or of another frame. A message of no
// slide is for every model, and one of a slide for the models of its frames too (scopeReaches).
export const isOtherSlide = (text: string, modelSlide: string | undefined): boolean => {
    if (!modelSlide) return false;
    const scope = messageScope(text);
    return scope !== null && !scopeReaches(scope, modelSlide);
};

// The last message of each topic for the scopes whose model is not shown (another frame, another slide): given to
// their model when it is shown again
const MISSED_SCOPES = 20;
// the topics whose messages are not given again (they do not move the model: the chat, the pipeline's logs)
const NOT_REPLAYED = ["llm2sim", "dtmlog", "state2sim", "sim2llm"];
export const createMissedMessages = () => {
    const byScope = new Map<string, Map<string, IMessage>>();
    return {
        keep: (scope: string, message: IMessage) => {
            const topics = byScope.get(scope) ?? new Map<string, IMessage>();
            byScope.delete(scope);
            topics.set(message.topic, message);
            byScope.set(scope, topics);
            while (byScope.size > MISSED_SCOPES) byScope.delete(byScope.keys().next().value as string);
        },
        // those for the model of a scope (its own; those of its slide stay for its other frames)
        take: (scope: string): IMessage[] => {
            const out: IMessage[] = [];
            for (const [key, topics] of Array.from(byScope.entries())) {
                if (!scopeReaches(key, scope)) continue;
                out.push(...topics.values());
                if (key === scope) byScope.delete(key);
            }
            return out;
        },
        // those that reach a scope, and those of none (""): they stay
        of: (scope: string): IMessage[] =>
            Array.from(byScope.entries()).flatMap(([key, topics]) => (key === "" || scopeReaches(key, scope) ? Array.from(topics.values()) : [])),
    };
};

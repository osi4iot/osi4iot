import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { getViewerMemory, rememberViewer } from "../../../../state/viewerMemoryStore";
import { useMlModelsInGroup } from "../../../../state";
import { X, Save, RotateCcw, Bug } from "lucide-react";
import { indentUnit, indentOnInput } from "@codemirror/language";
import { completionKeymap } from "@codemirror/autocomplete";
import { indentWithTab } from "@codemirror/commands";

// Importaciones de CodeMirror
import CodeMirror, { keymap, hoverTooltip } from "@uiw/react-codemirror";
import { javascript, javascriptLanguage } from "@codemirror/lang-javascript";
import { sql } from "@codemirror/lang-sql";
import { oneDark } from "@codemirror/theme-one-dark";
import { useUpdateNodeInternals } from "@xyflow/react";
import { useFormChanges } from "../Utils/customHooks";
import { IMqttTopicData, INatsSubjectData } from "../Main/Model";
import { json } from "@codemirror/lang-json";
import { IDigitalTwin } from "../../TableColumns/digitalTwinsColumns";
import LlmModelSelect from "./LlmModelSelect";
import AiAgentToolsSelect from "./AiAgentToolsSelect";
import AiToolParametersEditor from "./AiToolParametersEditor";
import { SignalNodeSettings } from "./SignalNodesSettings";
import { FEM_JSON_EXAMPLE, femJsonProblems, isSignalNode } from "./signalNodes";
import { AI_TOOL_MAX_TIMEOUT, AI_TOOL_PREFIX, aiToolProblems, pipelineAiTools } from "./aiTool";
import { TimeSelector } from "./Utils/TimeSelector";
import { timezoneOptions } from "./Utils/timezones";
import {
    PanelContainer,
    PanelHeader,
    PanelTitle,
    CloseButton,
    FormGroup,
    Label,
    Input,
    CheckboxGroup,
    CheckboxItem,
    CheckboxInput,
    Select,
    TextArea,
    TextAreaSystemPrompt,
    ButtonGroup,
    Button,
    TabsContainer,
    TabContent,
    Tab,
    PanelContent,
    TabContentFunction,
    ReIndentCommand,
    CheckboxContainer,
    ResizeHandle,
    NodeTypeIndicator,
    HeaderControls,
    DebugToggle,
} from "./types";
import IAssetS3Folder from "../../TableColumns/assetS3FolderColumns";
import { CodeMirrorWrapper } from "../../../Tools/CodeMirrorWrapper";
import { CopyCodeButton } from "./CopyCodeButton";

//New
import { buildEditorExtensions, disposeEditor, restartEditor } from "./editor";
import { NODE_FUNCTION_SCRIPTS } from "./NodePalette";
import { HelpTab } from "./HelpTab";
import { InjectFileSettingsEditor } from "./InjectFileSettings";
import { assetTopicsRef } from "./assetTopics";
import { IGroup } from "../../TableColumns/groupsColumns";

const CODEMIRROR_SETUP = {
    lineNumbers: true,
    foldGutter: true,
    bracketMatching: true,
    closeBrackets: true,
    syntaxHighlighting: true,
    autocompletion: true,
    tabSize: 4,
    searchKeymap: true,
} as const;

const daysOfWeek = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const MAX_WIDTH = 1370;
const MIN_WIDTH = 550;

const handleDayChange = (
    selectedDay: string,
    isChecked: boolean,
    formData: any,
    handleInputChange: (field: string, value: any) => void,
) => {
    const currentDays = formData.daysOfWeek || [];
    let updatedDays;

    if (isChecked) {
        updatedDays = [...currentDays, selectedDay];
    } else {
        updatedDays = currentDays.filter((day: string) => day !== selectedDay);
    }

    handleInputChange("daysOfWeek", updatedDays);
};

const SystemMonitoringTopicMap = new Map();
SystemMonitoringTopicMap.set("system_1", "System logs");
SystemMonitoringTopicMap.set("system_2", "Host metrics");
SystemMonitoringTopicMap.set("system_3", "Host state");
SystemMonitoringTopicMap.set("system_4", "Container metrics");
SystemMonitoringTopicMap.set("system_5", "Volume metrics");
SystemMonitoringTopicMap.set("system_6", "WAL archiver metrics");
SystemMonitoringTopicMap.set("system_7", "System alert");

export interface NodeData {
    label: string;
    nodeUid: string;
    debug: string;
    numOutputs: number;
    settings: any;
}

// The subjects that somebody writes are only those of the group: admin_api refuses the others when the pipeline is saved
const GroupSubjectHint = ({ subjects, separator }: { subjects?: INatsSubjectData[]; separator: string }) => {
    const group = subjects?.map((one) => /\.(Group_[^.]+)\./.exec(one.natsSubject ?? "")?.[1]).find(Boolean) ?? "Group_<uid>";
    return (
        <div style={{ color: "#9a9a9a", fontSize: 12, marginTop: 6, lineHeight: 1.45, overflowWrap: "anywhere" }}>
            Only subjects of this group: {["<type>", group, "Topic_<uid>"].join(separator)}, or {["test", group].join(separator)} and what
            follows it, free for what its pipelines tell each other.
        </div>
    );
};

interface NodePropertiesPanelProps {
    isOpen: boolean;
    onClose: () => void;
    selectedNode: {
        id: string;
        type: string;
        position: { x: number; y: number };
        data: NodeData;
    } | null;
    onUpdateNode: (nodeId: string, newData: Partial<NodeData>) => void;
    digitalTwinSelected: IDigitalTwin;
    groupSelected: IGroup | null;
    handlePipelineUiChanged: (isPipelineUiChanged: any) => void;
    natsSubjectsData: INatsSubjectData[];
    assetS3Folders: IAssetS3Folder[];
    // the nodes of the pipeline (the AI Tool nodes an AI Agent may call)
    pipelineNodes?: { id: string; type?: string; data?: any }[];
    // the scripts of a View tab may not call every function of the library
    isViewTab?: boolean;
    // where what is written and not applied is kept (viewerMemoryStore.ts): of the tab shown
    memoryKey: string;
    // the role of who looks does not change the tab: it only reads the settings
    readOnly?: boolean;
}

interface SysMonitoringTopic {
    topicRef: string;
    description: string;
}

const NodePropertiesPanel: React.FC<NodePropertiesPanelProps> = ({
    isOpen,
    onClose,
    selectedNode,
    onUpdateNode,
    digitalTwinSelected,
    groupSelected,
    handlePipelineUiChanged,
    natsSubjectsData,
    assetS3Folders,
    pipelineNodes = [],
    isViewTab = false,
    readOnly = false,
    memoryKey,
}) => {
    const [isClosing, setIsClosing] = useState(false);
    const [formData, setFormData] = useState<any>({});
    const [activeTab, setActiveTab] = useState<string>("settings");
    const [isDebugEnabled, setIsDebugEnabled] = useState(false);
    const { hasChanges, setOriginalData, checkForChanges, createInputChangeHandler, createDebugToggleHandler } =
        useFormChanges(selectedNode);
    const dtUid = digitalTwinSelected?.digitalTwinUid ?? "";
    const updateNodeInternals = useUpdateNodeInternals();
    const [listenTopicsRef, setListenTopicsRef] = useState<string[]>([]);
    const [publishTopicsRef, setPublishTopicsRef] = useState<string[]>([]);
    const [dev2pdbTopicsRef, setDev2pdbTopicsRef] = useState<string[]>([]);
    // the topics of the computed sensors of the asset (dtm2pdb_n): where an IoTDB node stores what the pipeline computes
    const [dtm2pdbTopicsRef, setDtm2pdbTopicsRef] = useState<string[]>([]);
    // Device topics of the asset (dev2dtm_n, dtm2dev_n) and the digital twin's own topics to publish to
    const [dev2dtmTopicsRef, setDev2dtmTopicsRef] = useState<string[]>([]);
    const [dtm2devTopicsRef, setDtm2devTopicsRef] = useState<string[]>([]);
    const [dtPublishTopicsRef, setDtPublishTopicsRef] = useState<string[]>([]);
    const [systemMonitoringTopicsRef, setSystemMonitoringTopicsRef] = useState<SysMonitoringTopic[]>([]);

    // Estados para el redimensionamiento - Enfoque híbrido optimizado
    const [width, setWidth] = useState(MIN_WIDTH);
    const [isDragging, setIsDragging] = useState(false);
    const dragStartRef = useRef({ x: 0, widthInicial: 0 });
    const panelRef = useRef<HTMLDivElement>(null);
    const mlModelsTable = useMlModelsInGroup(digitalTwinSelected.groupId);

    // Función para actualizar el width usando CSS nativo
    const updatePanelWidth = useCallback((newWidth: number) => {
        if (panelRef.current) {
            panelRef.current.style.setProperty("--panel-width", `${newWidth}px`);
            setWidth(newWidth);
        }
    }, []);

    // Manejar clases CSS para el estado de dragging
    const setDraggingClass = useCallback((dragging: boolean) => {
        if (panelRef.current) {
            if (dragging) {
                panelRef.current.classList.add("dragging");
            } else {
                panelRef.current.classList.remove("dragging");
            }
        }
    }, []);

    const startDrag = useCallback(
        (e: React.MouseEvent) => {
            setIsDragging(true);
            setDraggingClass(true);
            dragStartRef.current = {
                x: e.clientX,
                widthInicial: width,
            };

            document.body.style.userSelect = "none";
            document.body.style.cursor = "ew-resize";
        },
        [width, setDraggingClass],
    );

    const handleDrag = useCallback(
        (e: MouseEvent) => {
            if (!isDragging) return;

            const deltaX = e.clientX - dragStartRef.current.x;
            const newWidth = dragStartRef.current.widthInicial + deltaX;

            const widthMin = MIN_WIDTH;
            const widthMax = MAX_WIDTH;

            if (newWidth >= widthMin && newWidth <= widthMax) {
                // Solo actualización CSS, sin setState durante el drag
                updatePanelWidth(newWidth);
            }
        },
        [isDragging, updatePanelWidth],
    );

    const finishDrag = useCallback(() => {
        setIsDragging(false);
        setDraggingClass(false);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";

        // Sincronizar el estado final con el valor actual del CSS
        if (panelRef.current) {
            const computedWidth = panelRef.current.offsetWidth;
            setWidth(computedWidth);
        }
    }, [setDraggingClass]);

    useEffect(() => {
        if (isDragging) {
            document.addEventListener("mousemove", handleDrag);
            document.addEventListener("mouseup", finishDrag);

            return () => {
                document.removeEventListener("mousemove", handleDrag);
                document.removeEventListener("mouseup", finishDrag);
            };
        }
    }, [isDragging, handleDrag, finishDrag]);

    // Inicializar CSS custom property
    useEffect(() => {
        if (panelRef.current) {
            panelRef.current.style.setProperty("--panel-width", `${width}px`);
        }
    }, [width]);

    useEffect(() => {
        const listenTopics: string[] = [];
        const dtPublishTopics: string[] = [];
        const assetTopics = assetTopicsRef(natsSubjectsData);
        const systemMonitoringTopics: SysMonitoringTopic[] = [];

        (natsSubjectsData ?? []).forEach((subjectData) => {
            if (
                groupSelected?.isAdminGroup &&
                digitalTwinSelected.description === "System monitoring" &&
                subjectData.topicRef.indexOf("system_") !== -1
            ) {
                const sysMonDescription = SystemMonitoringTopicMap.get(subjectData.topicRef);
                if (sysMonDescription) {
                    systemMonitoringTopics.push({ topicRef: subjectData.topicRef, description: sysMonDescription });
                }
            }
        });

        if (groupSelected?.isAdminGroup && digitalTwinSelected?.description === "System monitoring") {
            dtPublishTopics.push("System alert");
        } else {
            listenTopics.push("sim2dtm", "dev2dtm", "sim2llm", "sim2state");
            dtPublishTopics.push(
                "dtm2sim",
                "sim2dtm",
                "dtm2pdb",
                "dev2dtm",
                "dtm2dev",
                "dev2sim",
                "sim2llm",
                "llm2sim",
                "state2sim",
                "sim2state",
            );
        }

        setListenTopicsRef(listenTopics);
        setPublishTopicsRef([...assetTopics.dev2pdb, ...assetTopics.dev2dtm, ...assetTopics.dtm2dev, ...dtPublishTopics]);
        setDev2pdbTopicsRef(assetTopics.dev2pdb);
        setDtm2pdbTopicsRef(assetTopics.dtm2pdb);
        setDev2dtmTopicsRef(assetTopics.dev2dtm);
        setDtm2devTopicsRef(assetTopics.dtm2dev);
        setDtPublishTopicsRef(dtPublishTopics);
        setSystemMonitoringTopicsRef(systemMonitoringTopics);
    }, [natsSubjectsData, groupSelected?.isAdminGroup, digitalTwinSelected?.description]);

    useEffect(() => {
        if (selectedNode) {
            if (selectedNode.type === "MlModel" && mlModelsTable.length > 0) {
                if (selectedNode.data.settings && !selectedNode.data.settings.mlModelId) {
                    selectedNode.data.settings.mlModelId = mlModelsTable[0].id;
                }
            }
            const initialData = {
                label: selectedNode.data.label,
                numOutputs: selectedNode.data.numOutputs,
                debug: selectedNode.data.debug || "off",
                ...selectedNode.data.settings,
            };

            setOriginalData(initialData, selectedNode.type);
            const defaultTab = selectedNode.type === "Function" ? "onMessage" : "settings";

            // El mismo nodo que el usuario tenía abierto al salir del editor: lo que llevaba escrito sin
            // aplicar, la pestaña y el ancho del panel
            const draft = getViewerMemory(memoryKey).openNode;
            if (draft && draft.nodeId === selectedNode.id && draft.formData) {
                const draftData = draft.formData as any;
                setFormData(draftData);
                setIsDebugEnabled(draftData.debug === "on");
                setActiveTab(draft.activeTab ?? defaultTab);
                if (draft.width && draft.width >= MIN_WIDTH && draft.width <= MAX_WIDTH) setWidth(draft.width);
                setTimeout(() => checkForChanges(draftData, selectedNode.type), 0);
            } else {
                setFormData(initialData);
                setIsDebugEnabled(selectedNode.data.debug === "on");
                setActiveTab(defaultTab);
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedNode, setOriginalData]);

    useEffect(() => {
        if (isOpen && selectedNode) {
            rememberViewer(memoryKey, { openNode: { nodeId: selectedNode.id, activeTab, width, formData } });
        }
    }, [dtUid, isOpen, selectedNode, activeTab, width, formData]);

    const handleClose = useCallback(() => {
        setIsClosing(true);
        setWidth(MIN_WIDTH); // Reinitialize width on close
        setTimeout(() => {
            setIsClosing(false);
            onClose();
        }, 300);
    }, [onClose]);

    const handleInputChange = useMemo(() => createInputChangeHandler(setFormData), [createInputChangeHandler]);

    const handleDebugToggle = useMemo(
        () => createDebugToggleHandler(setFormData, isDebugEnabled, setIsDebugEnabled),
        [createDebugToggleHandler, isDebugEnabled],
    );

    const handleSave = useCallback(() => {
        if (!selectedNode) return;

        const { label, numOutputs, debug, ...settings } = formData;
        const newNodeData = {
            label,
            numOutputs,
            debug,
            settings: { ...settings },
        };

        onUpdateNode(selectedNode.id, newNodeData);
        updateNodeInternals(selectedNode.id);

        // Actualizar datos originales después de guardar
        setOriginalData(formData, selectedNode.type);

        if (hasChanges) {
            handlePipelineUiChanged(true);
        }

        handleClose();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedNode, formData, onUpdateNode, handleClose, setOriginalData, hasChanges]);

    const handleReset = useCallback(() => {
        if (selectedNode) {
            const resetData = {
                label: selectedNode.data.label,
                numOutputs: selectedNode.data.numOutputs || 1,
                debug: selectedNode.data.debug || "off",
                ...selectedNode.data.settings,
            };

            setFormData(resetData);
            setOriginalData(resetData, selectedNode.type);
            setIsDebugEnabled(selectedNode.data.debug === "on");
        }
    }, [selectedNode, setOriginalData]);

    // Función para determinar si un nodo debe mostrar el selector de outputs
    const shouldShowOutputSelector = (nodeType: string) => {
        const excludedTypes = ["Publish", "Email", "Splitter"];
        // the signal nodes set their outputs from their settings (rules, blocked output) or have one
        return !excludedTypes.includes(nodeType) && !isSignalNode(nodeType);
    };

    const codeMirrorSqlExtensions = useMemo(
        () => [
            sql(),
            indentUnit.of("    "),
            indentOnInput(),
            keymap.of([...completionKeymap, indentWithTab, ReIndentCommand]),
        ],
        [],
    );

    const codeMirrorJSExtensions = useMemo(
        () =>
            buildEditorExtensions({
                lintDelay: 500, // ms de debounce (default 500)
                showLintGutter: true, // iconos de error en el gutter izquierdo (default true)
                isViewTab,
            }),
        [isViewTab],
    );

    useEffect(() => {
        restartEditor();
        return () => disposeEditor();
    }, []);

    // Renderizar el selector de número de outputs
    const renderOutputSelector = () => {
        if (!selectedNode || !shouldShowOutputSelector(selectedNode.type)) {
            return null;
        }

        return (
            <FormGroup>
                <Label>Number of outputs</Label>
                <Input
                    type="number"
                    step="1"
                    value={formData.numOutputs || 0}
                    onChange={(e: { target: { value: string } }) =>
                        handleInputChange("numOutputs", Math.max(0, parseInt(e.target.value)))
                    }
                    placeholder="1"
                />
            </FormGroup>
        );
    };

    // Renderizar las pestañas para nodos Function
    const renderFunctionTabs = () => {
        const tabs = [
            { id: "settings", label: "Settings" },
            { id: "onInitiation", label: "On Init" },
            { id: "onStart", label: "On Start" },
            { id: "onMessage", label: "On Message" },
            { id: "help", label: "Help" },
        ];

        return (
            <>
                <TabsContainer>
                    {tabs.map((tab) => (
                        <Tab key={tab.id} isActive={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}>
                            {tab.label}
                        </Tab>
                    ))}
                    {(activeTab === "onInitiation" || activeTab === "onStart" || activeTab === "onMessage") && (
                        <CopyCodeButton
                            code={formData[`${activeTab}Script`] ?? NODE_FUNCTION_SCRIPTS[activeTab]}
                            label={`Copy the code of ${tabs.find((t) => t.id === activeTab)?.label ?? "the tab"}`}
                        />
                    )}
                </TabsContainer>
                <PanelContent>
                    <TabContentFunction>
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("label", e.target.value)
                                        }
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                {renderOutputSelector()}
                            </>
                        )}
                        {(["onInitiation", "onStart", "onMessage"] as const).map((tabId) =>
                            activeTab === tabId ? (
                                <CodeMirrorWrapper key={tabId}>
                                    <CodeMirror
                                        key={tabId}
                                        value={formData[`${tabId}Script`] ?? NODE_FUNCTION_SCRIPTS[tabId]}
                                        height="auto"
                                        minHeight="500px"
                                        extensions={codeMirrorJSExtensions}
                                        theme={oneDark}
                                        onChange={(value) => handleInputChange(`${tabId}Script`, value)}
                                        basicSetup={CODEMIRROR_SETUP}
                                    />
                                </CodeMirrorWrapper>
                            ) : null,
                        )}
                        {activeTab === "help" && <HelpTab nodeType="Function" />}
                    </TabContentFunction>
                </PanelContent>
            </>
        );
    };

    const renderInjectTabs = () => {
        const tabs = [
            { id: "settings", label: "Settings" },
            { id: "injection", label: "Injection" },
            { id: "help", label: "Help" },
        ];

        return (
            <>
                <TabsContainer>
                    {tabs.map((tab) => (
                        <Tab key={tab.id} isActive={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}>
                            {tab.label}
                        </Tab>
                    ))}
                </TabsContainer>
                <PanelContent>
                    <TabContentFunction>
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("label", e.target.value)
                                        }
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                {renderOutputSelector()}
                                <FormGroup>
                                    <Label>Repeat</Label>
                                    <Select
                                        value={formData.injectionType === "File" ? "none" : formData.repeat || "none"}
                                        disabled={formData.injectionType === "File"}
                                        title={formData.injectionType === "File" ? "A file is sent from the node's button" : undefined}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("repeat", e.target.value)
                                        }
                                    >
                                        <option value="none">None</option>
                                        <option value="interval">Interval</option>
                                        <option value="interval_between_times">Interval between times</option>
                                        <option value="interval_at_specific_time">Interval at specific time</option>
                                    </Select>
                                </FormGroup>
                                {(formData.repeat === "interval" || formData.repeat === "interval_between_times") && (
                                    <FormGroup>
                                        <Label>Every (seconds)</Label>
                                        <Input
                                            type="number"
                                            step="0.1"
                                            value={formData.every || 0}
                                            onChange={(e: { target: { value: string } }) =>
                                                handleInputChange("every", Math.max(0, parseFloat(e.target.value)))
                                            }
                                            placeholder="1.0"
                                        />
                                    </FormGroup>
                                )}
                                {formData.repeat === "interval_between_times" && (
                                    <>
                                        <TimeSelector
                                            value={formData.startTime || "00:00"}
                                            onChange={(value) => handleInputChange("startTime", value)}
                                            label="Start time"
                                        />
                                        <TimeSelector
                                            value={formData.endTime || "01:00"}
                                            onChange={(value) => handleInputChange("endTime", value)}
                                            label="End time"
                                        />
                                    </>
                                )}
                                {formData.repeat === "interval_at_specific_time" && (
                                    <TimeSelector
                                        value={formData.specificTime || "00:00"}
                                        onChange={(value) => handleInputChange("specificTime", value)}
                                        label="Specific time"
                                    />
                                )}
                                {(formData.repeat === "interval_between_times" ||
                                    formData.repeat === "interval_at_specific_time") && (
                                    <>
                                        <FormGroup>
                                            <Label>Timezone</Label>
                                            <Select
                                                value={formData.timezone || "Europe/Madrid"}
                                                onChange={(e: { target: { value: any } }) =>
                                                    handleInputChange("timezone", e.target.value)
                                                }
                                            >
                                                {timezoneOptions.map((option) => (
                                                    <option key={option.value} value={option.value}>
                                                        {option.label}
                                                    </option>
                                                ))}
                                            </Select>
                                        </FormGroup>
                                        <FormGroup>
                                            <Label>Days of the week</Label>
                                            <CheckboxGroup>
                                                {daysOfWeek.map((day) => (
                                                    <CheckboxItem
                                                        key={day}
                                                        data-checked={formData.daysOfWeek?.includes(day) || false}
                                                    >
                                                        <CheckboxInput
                                                            type="checkbox"
                                                            checked={formData.daysOfWeek?.includes(day) || false}
                                                            onChange={(e: { target: { checked: boolean } }) =>
                                                                handleDayChange(
                                                                    day,
                                                                    e.target.checked,
                                                                    formData,
                                                                    handleInputChange,
                                                                )
                                                            }
                                                        />
                                                        {day}
                                                    </CheckboxItem>
                                                ))}
                                            </CheckboxGroup>
                                        </FormGroup>
                                    </>
                                )}
                            </>
                        )}
                        {activeTab === "injection" && (
                            <>
                                <FormGroup>
                                    <Label>Injection type</Label>
                                    <Select
                                        value={formData.injectionType || "Timestamp"}
                                        onChange={(e: { target: { value: any } }) => {
                                            handleInputChange("injectionType", e.target.value);
                                            // a file is sent from the button: nothing to repeat
                                            if (e.target.value === "File") handleInputChange("repeat", "none");
                                        }}
                                    >
                                        <option value="Timestamp">Timestamp</option>
                                        <option value="JSON">JSON</option>
                                        <option value="File">File (image, video, audio)</option>
                                    </Select>
                                </FormGroup>
                                {formData.injectionType === "File" && selectedNode && (
                                    <InjectFileSettingsEditor
                                        nodeUid={selectedNode.data.nodeUid}
                                        settings={formData}
                                        onChange={handleInputChange}
                                    />
                                )}
                                {formData.injectionType === "JSON" && (
                                    <FormGroup>
                                        <Label>JSON</Label>
                                        <CodeMirrorWrapper>
                                            <CodeMirror
                                                value={formData.json || "{}"}
                                                height="auto"
                                                minHeight="350px"
                                                extensions={[
                                                    json(),
                                                    indentUnit.of("    "),
                                                    indentOnInput(),
                                                    keymap.of([...completionKeymap, indentWithTab, ReIndentCommand]),
                                                ]}
                                                theme={oneDark}
                                                onChange={(value) => handleInputChange("json", value)}
                                                basicSetup={{
                                                    lineNumbers: true,
                                                    foldGutter: true,
                                                    bracketMatching: true,
                                                    closeBrackets: true,
                                                    syntaxHighlighting: true,
                                                    autocompletion: true,
                                                    tabSize: 4,
                                                    searchKeymap: true,
                                                }}
                                            />
                                        </CodeMirrorWrapper>
                                    </FormGroup>
                                )}
                            </>
                        )}
                        {activeTab === "help" && <HelpTab nodeType="Inject" />}
                    </TabContentFunction>
                </PanelContent>
            </>
        );
    };

    const renderTriggerProperties = () => {
        const tabs = [
            { id: "settings", label: "Settings" },
            { id: "first_message", label: "First message" },
            { id: "second_message", label: "Second message" },
            { id: "help", label: "Help" },
        ];

        if (formData.sendMode !== "wait_for") {
            tabs.splice(2, 1); // Remove "Second message" tab if not needed
        }

        const sendModeOptions = [
            { value: "wait_for", label: "Wait for delay and then send second message" },
            { value: "resend_every", label: "Resend every" },
            { value: "wait_to_be_reset", label: "Wait to be reset" },
        ];

        const resetTriggerOptions = [
            { value: "msg.payload.reset", label: "msg.payload.reset is set" },
            { value: "optional msg.payload field", label: "Optional msg.payload field is set" },
        ];

        const firstMessageTypeOptions = [
            { value: "Timestamp", label: "Timestamp" },
            { value: "first_message", label: "Existing message object" },
            { value: "JSON", label: "Custom JSON" },
            { value: "nothing", label: "Nothing" },
        ];

        const secondMessageTypeOptions = [
            { value: "Timestamp", label: "Timestamp" },
            { value: "first_message", label: "Original message object" },
            { value: "latest_message", label: "Latest message object" },
            { value: "JSON", label: "Custom JSON" },
            { value: "nothing", label: "Nothing" },
        ];

        const handleMessagesOptions = [
            { value: "all", label: "All Messages" },
            { value: "stream_name", label: "By stream field in payload" },
        ];

        return (
            <>
                <TabsContainer>
                    {tabs.map((tab) => (
                        <Tab key={tab.id} isActive={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}>
                            {tab.label}
                        </Tab>
                    ))}
                </TabsContainer>
                <PanelContent>
                    <TabContentFunction>
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("label", e.target.value)
                                        }
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                <FormGroup>
                                    <Label>Send first message and then</Label>
                                    <Select
                                        value={formData.sendMode || "wait_for"}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("sendMode", e.target.value)
                                        }
                                    >
                                        {sendModeOptions.map((option) => (
                                            <option key={option.value} value={option.value}>
                                                {option.label}
                                            </option>
                                        ))}
                                    </Select>
                                </FormGroup>
                                {(formData.sendMode === "wait_for" || formData.sendMode === "resend_every") && (
                                    <>
                                        {formData.sendMode === "wait_for" && (
                                            <FormGroup>
                                                <Label>Delay (seconds)</Label>
                                                <Input
                                                    type="number"
                                                    step="0.1"
                                                    value={formData.delay || 0}
                                                    onChange={(e: { target: { value: string } }) =>
                                                        handleInputChange(
                                                            "delay",
                                                            Math.max(0, parseFloat(e.target.value)),
                                                        )
                                                    }
                                                    placeholder="1.0"
                                                />
                                            </FormGroup>
                                        )}
                                        {formData.sendMode === "resend_every" && (
                                            <FormGroup>
                                                <Label>Every (seconds)</Label>
                                                <Input
                                                    type="number"
                                                    step="0.01"
                                                    value={formData.resendInterval || 0}
                                                    onChange={(e: { target: { value: string } }) =>
                                                        handleInputChange(
                                                            "resendInterval",
                                                            Math.max(0, parseFloat(e.target.value)),
                                                        )
                                                    }
                                                    placeholder="1.0"
                                                />
                                            </FormGroup>
                                        )}
                                        <CheckboxContainer>
                                            <CheckboxItem data-checked={formData.overrideDelay || false}>
                                                <CheckboxInput
                                                    type="checkbox"
                                                    checked={formData.overrideDelay || false}
                                                    onChange={(e: { target: { checked: any } }) =>
                                                        handleInputChange("overrideDelay", e.target.checked)
                                                    }
                                                    onClick={(e: { stopPropagation: () => any }) => e.stopPropagation()}
                                                />
                                                <span>Allow msg.payload.delay to override delay setting</span>
                                            </CheckboxItem>
                                        </CheckboxContainer>
                                    </>
                                )}
                                {formData.sendMode === "wait_for" && (
                                    <>
                                        <CheckboxContainer>
                                            <CheckboxItem data-checked={formData.extendDelay || false}>
                                                <CheckboxInput
                                                    type="checkbox"
                                                    checked={formData.extendDelay || false}
                                                    onChange={(e: { target: { checked: any } }) =>
                                                        handleInputChange("extendDelay", e.target.checked)
                                                    }
                                                    onClick={(e: { stopPropagation: () => any }) => e.stopPropagation()}
                                                />
                                                <span>Extend delay if new message arrives</span>
                                            </CheckboxItem>
                                        </CheckboxContainer>
                                    </>
                                )}
                                <FormGroup>
                                    <Label>Reset the trigger if:</Label>
                                    <Select
                                        value={formData.resetTriggerOption || "msg.payload.reset"}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("resetTriggerOption", e.target.value)
                                        }
                                    >
                                        {resetTriggerOptions.map((option) => (
                                            <option key={option.value} value={option.value}>
                                                {option.label}
                                            </option>
                                        ))}
                                    </Select>
                                </FormGroup>
                                {formData.resetTriggerOption === "optional msg.payload field" && (
                                    <FormGroup>
                                        <Label>Custom payload field</Label>
                                        <Input
                                            type="text"
                                            value={formData.customPayloadFieldForReset || ""}
                                            onChange={(e: { target: { value: any } }) =>
                                                handleInputChange("customPayloadFieldForReset", e.target.value)
                                            }
                                            placeholder="custom_field"
                                        />
                                    </FormGroup>
                                )}
                                <FormGroup>
                                    <Label>Handling</Label>
                                    <Select
                                        value={formData.handleMessagesBy || "all"}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("handleMessagesBy", e.target.value)
                                        }
                                    >
                                        {handleMessagesOptions.map((option) => (
                                            <option key={option.value} value={option.value}>
                                                {option.label}
                                            </option>
                                        ))}
                                    </Select>
                                </FormGroup>
                            </>
                        )}
                        {activeTab === "first_message" && (
                            <>
                                <FormGroup>
                                    <Label>Message type</Label>
                                    <Select
                                        value={formData.firstMessageType || "Timestamp"}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("firstMessageType", e.target.value)
                                        }
                                    >
                                        {firstMessageTypeOptions.map((option) => (
                                            <option key={option.value} value={option.value}>
                                                {option.label}
                                            </option>
                                        ))}
                                    </Select>
                                </FormGroup>
                                {formData.firstMessageType === "JSON" && (
                                    <FormGroup>
                                        <Label>JSON</Label>
                                        <CodeMirrorWrapper>
                                            <CodeMirror
                                                value={formData.firstMessagePayload || "{}"}
                                                height="auto"
                                                minHeight="350px"
                                                extensions={[
                                                    json(),
                                                    indentUnit.of("    "),
                                                    indentOnInput(),
                                                    keymap.of([...completionKeymap, indentWithTab, ReIndentCommand]),
                                                ]}
                                                theme={oneDark}
                                                onChange={(value) => handleInputChange("firstMessagePayload", value)}
                                                basicSetup={{
                                                    lineNumbers: true,
                                                    foldGutter: true,
                                                    bracketMatching: true,
                                                    closeBrackets: true,
                                                    syntaxHighlighting: true,
                                                    autocompletion: true,
                                                    tabSize: 4,
                                                    searchKeymap: true,
                                                }}
                                            />
                                        </CodeMirrorWrapper>
                                    </FormGroup>
                                )}
                            </>
                        )}
                        {formData.sendMode === "wait_for" && activeTab === "second_message" && (
                            <>
                                <FormGroup>
                                    <Label>Message</Label>
                                    <Select
                                        value={formData.secondMessageType || "Timestamp"}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("secondMessageType", e.target.value)
                                        }
                                    >
                                        {secondMessageTypeOptions.map((option) => (
                                            <option key={option.value} value={option.value}>
                                                {option.label}
                                            </option>
                                        ))}
                                    </Select>
                                </FormGroup>
                                {formData.secondMessageType === "JSON" && (
                                    <FormGroup>
                                        <Label>JSON</Label>
                                        <CodeMirrorWrapper>
                                            <CodeMirror
                                                value={formData.secondMessagePayload || "{}"}
                                                height="auto"
                                                minHeight="350px"
                                                extensions={[
                                                    json(),
                                                    indentUnit.of("    "),
                                                    indentOnInput(),
                                                    keymap.of([...completionKeymap, indentWithTab, ReIndentCommand]),
                                                ]}
                                                theme={oneDark}
                                                onChange={(value) => handleInputChange("secondMessagePayload", value)}
                                                basicSetup={{
                                                    lineNumbers: true,
                                                    foldGutter: true,
                                                    bracketMatching: true,
                                                    closeBrackets: true,
                                                    syntaxHighlighting: true,
                                                    autocompletion: true,
                                                    tabSize: 4,
                                                    searchKeymap: true,
                                                }}
                                            />
                                        </CodeMirrorWrapper>
                                    </FormGroup>
                                )}
                                <CheckboxContainer>
                                    <CheckboxItem data-checked={formData.separateOutput || false}>
                                        <CheckboxInput
                                            type="checkbox"
                                            checked={formData.separateOutput || false}
                                            onChange={(e: { target: { checked: any } }) => {
                                                if (e.target.checked) {
                                                    handleInputChange("numOutputs", 2);
                                                } else {
                                                    handleInputChange("numOutputs", 1);
                                                }
                                                handleInputChange("separateOutput", e.target.checked);
                                            }}
                                            onClick={(e: { stopPropagation: () => any }) => e.stopPropagation()}
                                        />
                                        <span>Send second message to separate output</span>
                                    </CheckboxItem>
                                </CheckboxContainer>
                            </>
                        )}
                        {activeTab === "help" && <HelpTab nodeType="Trigger" />}
                    </TabContentFunction>
                </PanelContent>
            </>
        );
    };

    const renderAiAgentTabs = () => {
        const tabs = [
            { id: "settings", label: "Settings" },
            { id: "system_prompt", label: "System prompt" },
            { id: "tools", label: "Tools" },
            { id: "help", label: "Help" },
        ];

        return (
            <>
                <TabsContainer>
                    {tabs.map((tab) => (
                        <Tab key={tab.id} isActive={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}>
                            {tab.label}
                        </Tab>
                    ))}
                </TabsContainer>
                <PanelContent>
                    <TabContentFunction>
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("label", e.target.value)
                                        }
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                {renderOutputSelector()}
                                <FormGroup>
                                    <Label>Model</Label>
                                    <LlmModelSelect
                                        groupId={digitalTwinSelected.groupId}
                                        value={formData.llmModel || ""}
                                        onChange={(model) => handleInputChange("llmModel", model)}
                                    />
                                </FormGroup>
                                <FormGroup>
                                    <Label>Image model</Label>
                                    <LlmModelSelect
                                        groupId={digitalTwinSelected.groupId}
                                        value={formData.imageModel || ""}
                                        onChange={(model) => handleInputChange("imageModel", model)}
                                        emptyLabel="Default (gpt-5-mini or gemini-2.5-flash if granted; else the agent's model)"
                                    />
                                    <div style={{ color: "#9a9a9a", fontSize: 11, marginTop: 4 }}>
                                        Reads once the images attached to the chat (it needs vision): it transcribes
                                        text and formulas for the agent. A cheap model is enough. Images are read only if
                                        the group has chat attachments enabled.
                                    </div>
                                </FormGroup>
                                <FormGroup>
                                    <Label>Temperature</Label>
                                    <Input
                                        type="number"
                                        step="0.01"
                                        max="1.0"
                                        min="0.0"
                                        value={formData.llmTemperature || 0.7}
                                        onChange={(e: { target: { value: string } }) =>
                                            handleInputChange("llmTemperature", parseFloat(e.target.value))
                                        }
                                        placeholder="0.7"
                                    />
                                </FormGroup>
                                <FormGroup>
                                    <Label>Top K</Label>
                                    <Input
                                        type="number"
                                        step="1"
                                        max="100"
                                        min="1"
                                        value={formData.llmTopK || 40}
                                        onChange={(e: { target: { value: string } }) =>
                                            handleInputChange("llmTopK", parseInt(e.target.value))
                                        }
                                        placeholder="40"
                                    />
                                </FormGroup>
                                <FormGroup>
                                    <Label>Top P</Label>
                                    <Input
                                        type="number"
                                        step="0.01"
                                        max="1.0"
                                        min="0.0"
                                        value={formData.llmTopP || 0.95}
                                        onChange={(e: { target: { value: string } }) =>
                                            handleInputChange("llmTopP", parseFloat(e.target.value))
                                        }
                                        placeholder="0.95"
                                    />
                                </FormGroup>
                            </>
                        )}
                        {activeTab === "system_prompt" && (
                            <>
                                <FormGroup>
                                    {/* <Label>System Prompt</Label> */}
                                    <TextAreaSystemPrompt
                                        value={formData.systemPrompt || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("systemPrompt", e.target.value)
                                        }
                                        placeholder="Your system prompt"
                                        rows={4}
                                    />
                                </FormGroup>
                            </>
                        )}
                        {activeTab === "tools" && (
                            <AiAgentToolsSelect
                                groupId={digitalTwinSelected.groupId}
                                mcpServers={Array.isArray(formData.mcpServers) ? formData.mcpServers : undefined}
                                skills={Array.isArray(formData.skills) ? formData.skills : []}
                                onChangeMcpServers={(servers) => handleInputChange("mcpServers", servers)}
                                onChangeSkills={(skills) => handleInputChange("skills", skills)}
                                flowTools={pipelineAiTools(pipelineNodes)}
                                flowToolsSelected={Array.isArray(formData.flowTools) ? formData.flowTools : undefined}
                                onChangeFlowTools={(tools) => handleInputChange("flowTools", tools)}
                            />
                        )}
                        {activeTab === "help" && <HelpTab nodeType="AiAgent" />}
                    </TabContentFunction>
                </PanelContent>
            </>
        );
    };

    // AI Tool: the tool's declaration (name, description, timeout) and its parameters
    const renderAiToolTabs = () => {
        const tabs = [
            { id: "settings", label: "Settings" },
            { id: "parameters", label: "Parameters" },
            { id: "help", label: "Help" },
        ];
        const otherNames = pipelineAiTools(pipelineNodes)
            .filter((tool) => tool.nodeId !== selectedNode?.id)
            .map((tool) => tool.toolName);
        const problems = aiToolProblems(formData, otherNames);
        return (
            <>
                <TabsContainer>
                    {tabs.map((tab) => (
                        <Tab key={tab.id} isActive={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}>
                            {tab.label}
                        </Tab>
                    ))}
                </TabsContainer>
                <PanelContent>
                    <TabContent>
                        {problems.length > 0 && activeTab !== "help" && (
                            <div
                                role="alert"
                                style={{ marginBottom: 14, padding: "8px 10px", borderRadius: 6, border: "1px solid #f2495c", color: "#ffb3b3", fontSize: 12, lineHeight: 1.5 }}
                            >
                                {problems.map((problem) => (
                                    <div key={problem}>{problem}</div>
                                ))}
                            </div>
                        )}
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) => handleInputChange("label", e.target.value)}
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                <FormGroup>
                                    <Label>
                                        Tool name{" "}
                                        <span style={{ color: "#9ca3af", fontWeight: 400 }}>
                                            (the model sees {AI_TOOL_PREFIX}
                                            {formData.toolName || "<name>"})
                                        </span>
                                    </Label>
                                    <Input
                                        type="text"
                                        value={formData.toolName || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("toolName", e.target.value.trim())
                                        }
                                        placeholder="e.g. wind_load"
                                    />
                                </FormGroup>
                                <FormGroup>
                                    <Label>
                                        Description{" "}
                                        <span style={{ color: "#9ca3af", fontWeight: 400 }}>
                                            (what it does and when to use it: the model chooses the tool by it)
                                        </span>
                                    </Label>
                                    <TextArea
                                        rows={6}
                                        value={formData.description || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("description", e.target.value)
                                        }
                                        placeholder="Computes the load factor and the safety factor of the tower for a wind speed. Use it when the user asks what would happen with a given wind."
                                    />
                                </FormGroup>
                                <FormGroup>
                                    <Label>
                                        Timeout (s){" "}
                                        <span style={{ color: "#9ca3af", fontWeight: 400 }}>
                                            (the model gets an error if the flow has not replied by then)
                                        </span>
                                    </Label>
                                    <Input
                                        type="number"
                                        min="1"
                                        max={AI_TOOL_MAX_TIMEOUT}
                                        step="1"
                                        value={formData.timeoutSeconds ?? 30}
                                        onChange={(e: { target: { value: string } }) =>
                                            handleInputChange(
                                                "timeoutSeconds",
                                                Math.min(AI_TOOL_MAX_TIMEOUT, Math.max(1, parseInt(e.target.value) || 30)),
                                            )
                                        }
                                    />
                                </FormGroup>
                            </>
                        )}
                        {activeTab === "parameters" && (
                            <AiToolParametersEditor
                                value={Array.isArray(formData.parameters) ? formData.parameters : []}
                                onChange={(parameters) => handleInputChange("parameters", parameters)}
                            />
                        )}
                        {activeTab === "help" && <HelpTab nodeType="AiTool" />}
                    </TabContent>
                </PanelContent>
            </>
        );
    };

    const renderIotDBTabs = () => {
        const tabs = [
            { id: "settings", label: "Settings" },
            { id: "sql_query", label: "SQL Query" },
            { id: "help", label: "Help" },
        ];

        return (
            <>
                <TabsContainer>
                    {tabs
                        .filter(
                            (tab) =>
                                !(
                                    tab.id === "sql_query" &&
                                    (formData.action === "Insert" || formData.queryMode === "query_from_payload")
                                ),
                        )
                        .map((tab) => (
                            <Tab key={tab.id} isActive={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}>
                                {tab.label}
                            </Tab>
                        ))}
                </TabsContainer>
                <PanelContent>
                    <TabContentFunction>
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("label", e.target.value)
                                        }
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                {renderOutputSelector()}
                                <FormGroup>
                                    <Label>Query mode</Label>
                                    <Select
                                        value={formData.queryMode || "static_query"}
                                        onChange={(e: { target: { value: any } }) => {
                                            handleInputChange("queryMode", e.target.value);
                                        }}
                                    >
                                        <option value="static_query">Static query</option>
                                        <option value="query_from_payload">Query from msg.payload.sql</option>
                                    </Select>
                                </FormGroup>
                                {formData.queryMode === "static_query" && (
                                    <>
                                        <FormGroup>
                                            <Label>Action</Label>
                                            <Select
                                                value={formData.action || "Insert"}
                                                onChange={(e: { target: { value: any } }) => {
                                                    handleInputChange("action", e.target.value);
                                                }}
                                            >
                                                <option value="Insert">Insert</option>
                                                <option value="Read">Read</option>
                                            </Select>
                                        </FormGroup>
                                        {formData.action === "Insert" && (
                                            <FormGroup>
                                                <Label>Topic</Label>
                                                <Select
                                                    value={formData.insertTopicRef ?? ""}
                                                    onChange={(e: { target: { value: any } }) =>
                                                        handleInputChange("insertTopicRef", e.target.value)
                                                    }
                                                >
                                                    {dev2pdbTopicsRef.length > 0 && (
                                                        <optgroup label="Sensors of the asset (dev2pdb)">
                                                            {dev2pdbTopicsRef.map((topic) => (
                                                                <option key={topic} value={topic}>
                                                                    {topic}
                                                                </option>
                                                            ))}
                                                        </optgroup>
                                                    )}
                                                    {dtm2pdbTopicsRef.length > 0 && (
                                                        <optgroup label="Computed sensors of the asset (dtm2pdb)">
                                                            {dtm2pdbTopicsRef.map((topic) => (
                                                                <option key={topic} value={topic}>
                                                                    {topic}
                                                                </option>
                                                            ))}
                                                        </optgroup>
                                                    )}
                                                </Select>
                                            </FormGroup>
                                        )}
                                    </>
                                )}
                            </>
                        )}
                        {activeTab === "sql_query" &&
                            formData.queryMode === "static_query" &&
                            formData.action === "Read" && (
                                <FormGroup>
                                    <CodeMirrorWrapper>
                                        <CodeMirror
                                            value={
                                                formData.sqlQuery ||
                                                "SELECT * FROM iot_table \nWHERE topic = $__topicFun('dev2pdb_1') \nAND timestamp >= $__timeFun('now-25s') \nAND timestamp <= $__timeFun('now') \nORDER BY timestamp DESC;"
                                            }
                                            height="auto"
                                            minHeight="500px"
                                            extensions={codeMirrorSqlExtensions}
                                            theme={oneDark}
                                            onChange={(value) => handleInputChange("sqlQuery", value)}
                                            basicSetup={{
                                                lineNumbers: true,
                                                foldGutter: true,
                                                bracketMatching: true,
                                                closeBrackets: true,
                                                syntaxHighlighting: true,
                                                autocompletion: true,
                                                tabSize: 4,
                                                searchKeymap: true,
                                            }}
                                        />
                                    </CodeMirrorWrapper>
                                </FormGroup>
                            )}
                        {activeTab === "help" && <HelpTab nodeType="IoTDb" />}
                    </TabContentFunction>
                </PanelContent>
            </>
        );
    };

    const renderS3StorageTabs = () => {
        const tabs = [
            { id: "settings", label: "Settings" },
            { id: "duckdb_query", label: "DuckDB query" },
            { id: "help", label: "Help" },
        ];

        return (
            <>
                <TabsContainer>
                    {tabs
                        .filter(
                            (tab) =>
                                !(
                                    tab.id === "duckdb_query" &&
                                    (formData.action === "Insert" || formData.queryMode === "query_from_payload")
                                ),
                        )
                        .map((tab) => (
                            <Tab key={tab.id} isActive={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}>
                                {tab.label}
                            </Tab>
                        ))}
                </TabsContainer>
                <PanelContent>
                    <TabContentFunction>
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("label", e.target.value)
                                        }
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                {renderOutputSelector()}
                                <FormGroup>
                                    <Label>Query mode</Label>
                                    <Select
                                        value={formData.queryMode || "static_query"}
                                        onChange={(e: { target: { value: any } }) => {
                                            handleInputChange("queryMode", e.target.value);
                                        }}
                                    >
                                        <option value="static_query">Static query</option>
                                        <option value="query_from_payload">Query from msg.payload.s3Storage</option>
                                    </Select>
                                </FormGroup>
                                {formData.queryMode === "static_query" && (
                                    <>
                                        <FormGroup>
                                            <Label>Action</Label>
                                            <Select
                                                value={formData.action || "Insert"}
                                                onChange={(e: { target: { value: any } }) => {
                                                    handleInputChange("action", e.target.value);
                                                }}
                                            >
                                                <option value="Insert">Insert</option>
                                                <option value="Read">Read</option>
                                            </Select>
                                        </FormGroup>
                                        {formData.action === "Insert" && (
                                            <FormGroup>
                                                <Label>Folder name</Label>
                                                <Select
                                                    value={formData.folderName ?? ""}
                                                    onChange={(e: { target: { value: any } }) =>
                                                        handleInputChange("folderName", e.target.value)
                                                    }
                                                >
                                                    {assetS3Folders.map((assetS3Folder) => (
                                                        <option
                                                            key={assetS3Folder.folderName}
                                                            value={assetS3Folder.folderName}
                                                        >
                                                            {assetS3Folder.folderName}
                                                        </option>
                                                    ))}
                                                </Select>
                                            </FormGroup>
                                        )}
                                    </>
                                )}
                            </>
                        )}
                        {activeTab === "duckdb_query" &&
                            formData.queryMode === "static_query" &&
                            formData.action === "Read" && (
                                <FormGroup>
                                    <CodeMirrorWrapper>
                                        <CodeMirror
                                            value={
                                                formData.duckdbQuery ||
                                                "SELECT * FROM s3_storage('folder_1') WHERE timestamp >= $__timeFun('now-1d/d') AND timestamp <= $__timeFun('now/d') ORDER BY timestamp DESC;"
                                            }
                                            height="auto"
                                            minHeight="500px"
                                            extensions={codeMirrorSqlExtensions}
                                            theme={oneDark}
                                            onChange={(value) => handleInputChange("duckdbQuery", value)}
                                            basicSetup={{
                                                lineNumbers: true,
                                                foldGutter: true,
                                                bracketMatching: true,
                                                closeBrackets: true,
                                                syntaxHighlighting: true,
                                                autocompletion: true,
                                                tabSize: 4,
                                                searchKeymap: true,
                                            }}
                                        />
                                    </CodeMirrorWrapper>
                                </FormGroup>
                            )}
                        {activeTab === "help" && <HelpTab nodeType="S3Storage" />}
                    </TabContentFunction>
                </PanelContent>
            </>
        );
    };

    const renderAssetStateTabs = () => {
        const tabs = [
            { id: "settings", label: "Settings" },
            { id: "json", label: "JSON" },
            { id: "help", label: "Help" },
        ];

        return (
            <>
                <TabsContainer>
                    {tabs
                        .filter(
                            (tab) =>
                                !(
                                    tab.id === "json" &&
                                    (formData.setStateMode === "state_from_payload" ||
                                        formData.action === "Get state of current asset" ||
                                        formData.action === "Get states of assets in current group" ||
                                        formData.action === "Update geolocation of current asset" ||
                                        formData.action === "Update geolocation of subassets")
                                ),
                        )
                        .map((tab) => (
                            <Tab key={tab.id} isActive={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}>
                                {tab.label}
                            </Tab>
                        ))}
                </TabsContainer>
                <PanelContent>
                    <TabContentFunction>
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("label", e.target.value)
                                        }
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                {renderOutputSelector()}
                                <FormGroup>
                                    <Label>Action</Label>
                                    <Select
                                        value={formData.action || "Set or update state of current asset"}
                                        onChange={(e: { target: { value: any } }) => {
                                            handleInputChange("action", e.target.value);
                                        }}
                                    >
                                        <option value="Set or update state of current asset">
                                            Set or update state of current asset
                                        </option>
                                        <option value="Get state of current asset">Get state of current asset</option>
                                        <option value="Get states of assets in current group">
                                            Get states of assets in current group
                                        </option>
                                        <option value="Update geolocation of current asset">
                                            Update geolocation of current asset
                                        </option>
                                        <option value="Update geolocation of subassets">Update geolocation of subassets</option>
                                    </Select>
                                    {formData.action === "Update geolocation of subassets" && (
                                        <div style={{ color: "#9a9a9a", fontSize: 12, marginTop: 6, lineHeight: 1.45 }}>
                                            Keeps the position of each subasset of this asset (a fleet) in its own state, from the
                                            messages of a Listen node with Geolocation of subassets (payload.assetUid says whose; or
                                            payload.assetDescription, its name, from a Function node that simulates the fleet). The
                                            same throttle as the asset's own; the route is kept when this asset keeps it (Edit asset,
                                            State history). No output.
                                        </div>
                                    )}
                                    {formData.action === "Update geolocation of current asset" && (
                                        <div style={{ color: "#9a9a9a", fontSize: 12, marginTop: 6, lineHeight: 1.45 }}>
                                            Keeps the latitude and longitude of each message (a Mobile geolocation or Geolocation
                                            sensor) in the asset state, under geolocation: the map places the asset there. Written at
                                            most every 5 s, and every minute while it does not move; messages without a position are
                                            ignored. No output.
                                        </div>
                                    )}
                                </FormGroup>
                                {formData.action === "Set or update state of current asset" && (
                                    <FormGroup>
                                        <Label>Set state mode</Label>
                                        <Select
                                            value={formData.setStateMode || "custom_state"}
                                            onChange={(e: { target: { value: any } }) => {
                                                handleInputChange("setStateMode", e.target.value);
                                            }}
                                        >
                                            <option value="custom_state">Custom state</option>
                                            <option value="state_from_payload">State from msg.payload.state</option>
                                        </Select>
                                        <div style={{ color: "#9a9a9a", fontSize: 12, marginTop: 6, lineHeight: 1.45 }}>
                                            The output sends a message only when the status changes (with status,
                                            previousStatus and a text in message), e.g. to an Email or Telegram node.
                                        </div>
                                    </FormGroup>
                                )}
                            </>
                        )}
                        {activeTab === "json" &&
                            formData.setStateMode === "custom_state" &&
                            formData.action === "Set or update state of current asset" && (
                                <FormGroup>
                                    <CodeMirrorWrapper>
                                        <CodeMirror
                                            value={formData.customState || '{\n    "status": "OK"\n}'}
                                            height="auto"
                                            minHeight="350px"
                                            extensions={[
                                                json(),
                                                indentUnit.of("    "),
                                                indentOnInput(),
                                                keymap.of([...completionKeymap, indentWithTab, ReIndentCommand]),
                                            ]}
                                            theme={oneDark}
                                            onChange={(value) => handleInputChange("customState", value)}
                                            basicSetup={{
                                                lineNumbers: true,
                                                foldGutter: true,
                                                bracketMatching: true,
                                                closeBrackets: true,
                                                syntaxHighlighting: true,
                                                autocompletion: true,
                                                tabSize: 4,
                                                searchKeymap: true,
                                            }}
                                        />
                                    </CodeMirrorWrapper>
                                </FormGroup>
                            )}
                        {activeTab === "help" && <HelpTab nodeType="AssetState" />}
                    </TabContentFunction>
                </PanelContent>
            </>
        );
    };

    // Renderizado de formularios según el tipo de nodo (sin colapsables)
    const renderNodeContent = () => {
        if (!selectedNode) return null;

        const nodeType = selectedNode.type;

        if (nodeType === "Function") {
            return renderFunctionTabs();
        } else if (nodeType === "Comment") {
            return null;
        } else if (nodeType === "Inject") {
            return renderInjectTabs();
        } else if (nodeType === "Trigger") {
            return renderTriggerProperties();
        } else if (nodeType === "AiAgent") {
            return renderAiAgentTabs();
        } else if (nodeType === "AiTool") {
            return renderAiToolTabs();
        } else if (nodeType === "IoTDb") {
            return renderIotDBTabs();
        } else if (nodeType === "S3Storage") {
            return renderS3StorageTabs();
        } else if (nodeType === "AssetState") {
            return renderAssetStateTabs();
        }

        // the FEM JSON of a FEM Runner node whose model is written in it
        const femJsonTab = nodeType === "FemRunner" && formData.modelSource === "node";

        // Para otros tipos de nodos, mostrar contenido simple
        return (
            <>
                <TabsContainer>
                    <Tab isActive={activeTab === "settings"} onClick={() => setActiveTab("settings")}>
                        Settings
                    </Tab>
                    {femJsonTab && (
                        <Tab isActive={activeTab === "femJson"} onClick={() => setActiveTab("femJson")}>
                            FEM JSON
                        </Tab>
                    )}
                    <Tab isActive={activeTab === "help"} onClick={() => setActiveTab("help")}>
                        Help
                    </Tab>
                </TabsContainer>
                <PanelContent>
                    <TabContent>
                        {activeTab === "settings" && (
                            <>
                                <FormGroup>
                                    <Label>Node Name</Label>
                                    <Input
                                        type="text"
                                        value={formData.label || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("label", e.target.value)
                                        }
                                        placeholder="Node name"
                                    />
                                </FormGroup>
                                {renderOutputSelector()}
                                {renderNodeSpecificFields()}
                            </>
                        )}
                        {activeTab === "femJson" && femJsonTab && renderFemJson()}
                        {activeTab === "help" && <HelpTab nodeType={nodeType} />}
                    </TabContent>
                </PanelContent>
            </>
        );
    };

    // the topic references of the digital twin that a signal node may name
    const signalTopicRefs = () =>
        Array.from(new Set([...dev2pdbTopicsRef, ...dtm2pdbTopicsRef, ...dev2dtmTopicsRef, ...dtm2devTopicsRef, ...listenTopicsRef]));

    const renderFemJson = () => {
        const text: string = formData.femJson ?? "";
        const problems = femJsonProblems(text, signalTopicRefs());
        return (
            <>
                <div style={{ color: "#9a9a9a", fontSize: 12, marginBottom: 8, lineHeight: 1.45 }}>
                    A FEM model, as fem.Solve takes it. A value may come from the messages: <code>{"{{dev2pdb_1.cyclesPerHour|0}}"}</code> is the
                    field cyclesPerHour of the last message of the topic dev2pdb_1, or 0 while it has sent none. Any topic reference of the digital
                    twin, or <code>payload</code> (the message that came). The path as in the measurements of a sensor: <code>.a.b</code>,{" "}
                    <code>.sensors.0.t</code>, <code>.sensors.*.t</code> (the list of all) or <code>/power/dc.v</code> (JSON Pointer, for names with
                    dots). The whole of a text (<code>{'"{{…}}"'}</code>) or without quotes, it is the value itself; inside a text, it is written in
                    it. Any message sends the model with the last values.
                </div>
                {problems.length > 0 && (
                    <div role="alert" style={{ color: "#e5a54b", fontSize: 12, marginBottom: 8 }}>
                        {problems.map((p) => (
                            <div key={p}>{p}</div>
                        ))}
                    </div>
                )}
                <FormGroup>
                    <CodeMirrorWrapper>
                        <CodeMirror
                            value={text}
                            placeholder={FEM_JSON_EXAMPLE}
                            height="auto"
                            minHeight="350px"
                            extensions={[
                                json(),
                                indentUnit.of("    "),
                                indentOnInput(),
                                keymap.of([...completionKeymap, indentWithTab, ReIndentCommand]),
                            ]}
                            theme={oneDark}
                            onChange={(value) => handleInputChange("femJson", value)}
                            basicSetup={{
                                lineNumbers: true,
                                foldGutter: true,
                                bracketMatching: true,
                                closeBrackets: true,
                                syntaxHighlighting: true,
                                autocompletion: true,
                                tabSize: 4,
                                searchKeymap: true,
                            }}
                        />
                    </CodeMirrorWrapper>
                </FormGroup>
                {text.trim() === "" && (
                    <Button type="button" variant="secondary" onClick={() => handleInputChange("femJson", FEM_JSON_EXAMPLE)}>
                        Start from an example
                    </Button>
                )}
            </>
        );
    };

    const renderNodeSpecificFields = () => {
        if (!selectedNode) return null;

        const nodeType = selectedNode.type;

        if (isSignalNode(nodeType)) {
            return (
                <SignalNodeSettings type={nodeType} formData={formData} onChange={handleInputChange} topicRefs={signalTopicRefs()}
                    twin={{ groupId: digitalTwinSelected.groupId, digitalTwinId: digitalTwinSelected.id }} links={pipelineNodes
                        .filter((node) => node.type === "LinkIn")
                        .map((node) => `${node.data?.settings?.linkName ?? ""}`.trim())
                        .filter((link) => link !== "")}
                    otherActions={pipelineNodes
                        .filter((node) => node.type === "Action" && node.id !== selectedNode.id)
                        .map((node) => `${node.data?.settings?.actionName ?? ""}`.trim())} />
            );
        }

        switch (nodeType) {
            case "Listen":
                return (
                    <>
                        <FormGroup>
                            <Label>Listen To</Label>
                            <Select
                                value={formData.listenTo || "Topic reference"}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("listenTo", e.target.value)
                                }
                            >
                                <option value="Topic reference">Topic reference</option>
                                <option value="Generic nats">Generic nats</option>
                                <option value="Generic mqtt">Generic mqtt</option>
                                <option value="Geolocation of subassets">Geolocation of subassets</option>
                            </Select>
                            {formData.listenTo === "Geolocation of subassets" && (
                                <div style={{ color: "#9a9a9a", fontSize: 12, marginTop: 6, lineHeight: 1.45 }}>
                                    Listens to the geolocation sensors of all the subassets of this asset (Group admin, Asset
                                    graph) and adds to each message assetUid, assetDescription and path (its folders). Follows the
                                    graph when it changes.
                                </div>
                            )}
                        </FormGroup>
                        {formData.listenTo !== "Geolocation of subassets" && (
                        <FormGroup>
                            <Label>Topic</Label>
                            {formData.listenTo === "Topic reference" ? (
                                <Select
                                    value={formData.topic ?? ""}
                                    onChange={(e: { target: { value: any } }) => 
                                        handleInputChange("topic", e.target.value)
                                    }
                                >
                                    {/* also without topics yet: they may be added later */}
                                    <optgroup label="Subscribe to all dev2pdb topics">
                                        <option value="all_dev2pdb">all dev2pdb</option>
                                        <option value="all_dev2pdb_subassets">all dev2pdb of the subassets</option>
                                    </optgroup>
                                    {dev2pdbTopicsRef.length > 0 && (
                                        <optgroup label="Select single dev2pdb topic">
                                            {dev2pdbTopicsRef.map((topic) => (
                                                <option key={topic} value={topic}>
                                                    {topic}
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                    {dev2dtmTopicsRef.length > 0 && (
                                        <optgroup label="Select single dev2dtm topic">
                                            {dev2dtmTopicsRef.map((topic) => (
                                                <option key={topic} value={topic}>
                                                    {topic}
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                    {dtm2devTopicsRef.length > 0 && (
                                        <optgroup label="Select single dtm2dev topic">
                                            {dtm2devTopicsRef.map((topic) => (
                                                <option key={topic} value={topic}>
                                                    {topic}
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                    {listenTopicsRef.length > 0 && (
                                        <optgroup label="Select custom listen topics">
                                            {listenTopicsRef.map((topic) => (
                                                <option key={topic} value={topic}>
                                                    {topic}
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                    {systemMonitoringTopicsRef.length > 0 && (
                                        <optgroup label="Select system monitoring topics">
                                            {systemMonitoringTopicsRef.map((topic) => (
                                                <option key={topic.topicRef} value={topic.topicRef}>
                                                    {topic.description}
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                </Select>
                            ) : (
                                <Input
                                    type="text"
                                    value={
                                        listenTopicsRef.includes(formData.topic) ? "your_topic" : (formData.topic ?? "")
                                    }
                                    onChange={(e: { target: { value: any } }) =>
                                        handleInputChange("topic", e.target.value)
                                    }
                                    placeholder="your_topic"
                                />
                            )}
                            {(formData.listenTo === "Generic nats" || formData.listenTo === "Generic mqtt") && (
                                <GroupSubjectHint subjects={natsSubjectsData} separator={formData.listenTo === "Generic mqtt" ? "/" : "."} />
                            )}
                        </FormGroup>
                        )}
                    </>
                );

            case "Publish":
                return (
                    <>
                        <FormGroup>
                            <Label>Publish To</Label>
                            <Select
                                value={formData.publishTo || "Topic reference"}
                                onChange={(e: { target: { value: string } }) => {
                                    handleInputChange("publishTo", e.target.value);
                                    if (e.target.value === "Topic reference") {
                                        handleInputChange("topic", "dtm2sim");
                                    }
                                }}
                            >
                                <option value="Topic reference">Topic reference</option>
                                <option value="Generic nats">Generic nats</option>
                                <option value="Generic mqtt">Generic mqtt</option>
                                <option value="Reply">Reply</option>
                            </Select>
                        </FormGroup>
                        {formData.publishTo === "Topic reference" && (
                            <FormGroup>
                                <Label>Topic</Label>
                                <Select
                                    value={formData.topic ?? ""}
                                    onChange={(e: { target: { value: any } }) =>
                                        handleInputChange("topic", e.target.value)
                                    }
                                >
                                    {[
                                        { label: "dev2pdb topics of the asset", topics: dev2pdbTopicsRef },
                                        { label: "dev2dtm topics of the asset", topics: dev2dtmTopicsRef },
                                        { label: "dtm2dev topics of the asset", topics: dtm2devTopicsRef },
                                        { label: "Digital twin topics", topics: dtPublishTopicsRef },
                                    ]
                                        .filter((group) => group.topics.length > 0)
                                        .map((group) => (
                                            <optgroup key={group.label} label={group.label}>
                                                {group.topics.map((topic) => (
                                                    <option key={topic} value={topic}>
                                                        {topic}
                                                    </option>
                                                ))}
                                            </optgroup>
                                        ))}
                                </Select>
                            </FormGroup>
                        )}
                        {(formData.publishTo === "Generic nats" || formData.publishTo === "Generic mqtt") && (
                            <FormGroup>
                                <Label>Topic</Label>
                                <Input
                                    type="text"
                                    value={
                                        publishTopicsRef.includes(formData.topic)
                                            ? "your_topic"
                                            : (formData.topic ?? "")
                                    }
                                    onChange={(e: { target: { value: any } }) =>
                                        handleInputChange("topic", e.target.value)
                                    }
                                    placeholder="your_topic"
                                />
                                <GroupSubjectHint subjects={natsSubjectsData} separator={formData.publishTo === "Generic mqtt" ? "/" : "."} />
                            </FormGroup>
                        )}
                    </>
                );
            case "Delay":
                return (
                    <FormGroup>
                        <Label>Duration (seconds)</Label>
                        <Input
                            type="number"
                            step="0.1"
                            value={formData.duration || 0}
                            onChange={(e: { target: { value: string } }) =>
                                handleInputChange("duration", Math.max(0, parseFloat(e.target.value)))
                            }
                            placeholder="0.0"
                        />
                    </FormGroup>
                );
            case "Transcriptor":
                return (
                    <>
                        <FormGroup>
                            <Label>Language</Label>
                            <Select
                                value={formData.language || "en"}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("language", e.target.value)
                                }
                            >
                                <option value="auto">Automatic (detected from the audio)</option>
                                <option value="en">English</option>
                                <option value="es">Spanish</option>
                                <option value="fr">French</option>
                                <option value="de">German</option>
                                <option value="it">Italian</option>
                                <option value="pt">Portuguese</option>
                                <option value="ca">Catalan</option>
                            </Select>
                        </FormGroup>
                    </>
                );
            case "Translator":
                return (
                    <>
                        <FormGroup>
                            <Label>Target language</Label>
                            <Select
                                value={formData.targetLanguage || "en"}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("targetLanguage", e.target.value)
                                }
                            >
                                <option value="en">English</option>
                                <option value="es">Spanish</option>
                                <option value="fr">French</option>
                                <option value="de">German</option>
                                <option value="it">Italian</option>
                                <option value="pt">Portuguese</option>
                                <option value="ca">Catalan</option>
                            </Select>
                        </FormGroup>
                        <FormGroup>
                            <Label>LLM Model</Label>
                            <LlmModelSelect
                                groupId={digitalTwinSelected.groupId}
                                value={formData.llmModel || ""}
                                onChange={(model) => handleInputChange("llmModel", model)}
                            />
                        </FormGroup>
                    </>
                );

            case "Text2Speech":
                return (
                    <>
                        <FormGroup>
                            <Label>TTS mode</Label>
                            <Select
                                value={formData.ttsMode || "edge-tts"}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("ttsMode", e.target.value)
                                }
                            >
                                <option value="edge-tts">Microsoft Edge's text-to-speech service</option>
                                <option value="openai-tts">OpenAI's text-to-speech service</option>
                            </Select>
                        </FormGroup>
                        {formData.ttsMode === "edge-tts" && (
                            <>
                                <FormGroup>
                                    <Label>Voice language</Label>
                                    <Select
                                        value={formData.voiceLanguage || "en"}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("voiceLanguage", e.target.value)
                                        }
                                    >
                                        <option value="en">English</option>
                                        <option value="es">Spanish</option>
                                        <option value="fr">French</option>
                                        <option value="de">German</option>
                                        <option value="it">Italian</option>
                                        <option value="pt">Portuguese</option>
                                        <option value="ca">Catalan</option>
                                    </Select>
                                </FormGroup>
                                <FormGroup>
                                    <Label>Voice gender</Label>
                                    <Select
                                        value={formData.voiceGender || "female"}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("voiceGender", e.target.value)
                                        }
                                    >
                                        <option value="female">Female</option>
                                        <option value="male">Male</option>
                                    </Select>
                                </FormGroup>
                            </>
                        )}
                    </>
                );

            case "Splitter":
                return (
                    <>
                        <FormGroup>
                            <Label>Node Name</Label>
                            <Input
                                type="text"
                                value={formData.label || ""}
                                onChange={(e: { target: { value: any } }) => handleInputChange("label", e.target.value)}
                                placeholder="Node name"
                            />
                        </FormGroup>
                        <FormGroup>
                            <Label>
                                Weights{" "}
                                <span style={{ color: "#9ca3af", fontWeight: 400 }}>
                                    (one per output, e.g. 1 4 → output 0 every 1 in 5, output 1 every 4 in 5)
                                </span>
                            </Label>
                            {(formData.weights || [1, 1]).map((w: number, idx: number) => (
                                <div
                                    key={idx}
                                    style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}
                                >
                                    <span style={{ color: "#9ca3af", minWidth: "64px", fontSize: "12px" }}>
                                        Output {idx}
                                    </span>
                                    <Input
                                        type="number"
                                        step="1"
                                        min="1"
                                        value={w}
                                        onChange={(e: { target: { value: string } }) => {
                                            const newWeights = [...(formData.weights || [1, 1])];
                                            newWeights[idx] = Math.max(1, parseInt(e.target.value) || 1);
                                            handleInputChange("weights", newWeights);
                                            handleInputChange("numOutputs", newWeights.length);
                                        }}
                                    />
                                    <Button
                                        variant="secondary"
                                        onClick={() => {
                                            const newWeights = (formData.weights || [1, 1]).filter(
                                                (_: number, i: number) => i !== idx,
                                            );
                                            if (newWeights.length >= 1) {
                                                handleInputChange("weights", newWeights);
                                                handleInputChange("numOutputs", newWeights.length);
                                            }
                                        }}
                                        style={{ padding: "4px 8px", minWidth: "32px" }}
                                    >
                                        −
                                    </Button>
                                </div>
                            ))}
                            <Button
                                variant="secondary"
                                onClick={() => {
                                    const newWeights = [...(formData.weights || [1, 1]), 1];
                                    handleInputChange("weights", newWeights);
                                    handleInputChange("numOutputs", newWeights.length);
                                }}
                                style={{ marginTop: "4px" }}
                            >
                                + Add output
                            </Button>
                        </FormGroup>
                    </>
                );

            case "MlModel":
                return (
                    <>
                        <FormGroup>
                            <Label>Machine learning model</Label>
                            <Select
                                value={formData.mlModelId ?? ""}
                                onChange={(e: { target: { value: string } }) =>
                                    handleInputChange("mlModelId", e.target.value)
                                }
                            >
                                {mlModelsTable.map((model) => (
                                    <option key={model.id} value={model.id}>
                                        {model.description}
                                    </option>
                                ))}
                            </Select>
                        </FormGroup>
                        <FormGroup>
                            <Label>Batch size</Label>
                            <Input
                                type="number"
                                value={formData.batchSize ?? 1}
                                onChange={(e: { target: { value: string } }) =>
                                    handleInputChange("batchSize", parseInt(e.target.value))
                                }
                                placeholder="1"
                            />
                        </FormGroup>
                    </>
                );

            case "Email":
                return (
                    <>
                        <FormGroup>
                            <Label>To Options</Label>
                            <Select
                                value={formData.toOptions || "Group email notification channel"}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("toOptions", e.target.value)
                                }
                            >
                                <option value="Group email notification channel">
                                    Group email notification channel
                                </option>
                                <option value="Custom email">Custom email</option>
                            </Select>
                        </FormGroup>
                        {formData.toOptions === "Custom email" && (
                            <FormGroup>
                                <Label>Email Address</Label>
                                <Input
                                    type="email"
                                    value={formData.to || ""}
                                    onChange={(e: { target: { value: any } }) =>
                                        handleInputChange("to", e.target.value)
                                    }
                                    placeholder="myemail@example.com"
                                />
                            </FormGroup>
                        )}
                        <FormGroup>
                            <Label>Message Options</Label>
                            <Select
                                value={formData.messageOptions || "Use subject and body from incoming message"}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("messageOptions", e.target.value)
                                }
                            >
                                <option value="Use subject and body from incoming message">
                                    Use subject and body from incoming message
                                </option>
                                <option value="Custom message">Custom message</option>
                            </Select>
                        </FormGroup>
                        {formData.messageOptions === "Custom message" && (
                            <>
                                <FormGroup>
                                    <Label>Subject</Label>
                                    <Input
                                        type="text"
                                        value={formData.subject || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("subject", e.target.value)
                                        }
                                        placeholder="Email Subject"
                                    />
                                </FormGroup>
                                <FormGroup>
                                    <Label>Body</Label>
                                    <TextArea
                                        value={formData.body || ""}
                                        onChange={(e: { target: { value: any } }) =>
                                            handleInputChange("body", e.target.value)
                                        }
                                        placeholder="Email Body"
                                        rows={4}
                                    />
                                </FormGroup>
                            </>
                        )}
                    </>
                );

            case "TelegramListen":
                return (
                    <>
                        <FormGroup>
                            <Label>Chat ID</Label>
                            <Input
                                type="text"
                                value={formData.chatId || ""}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("chatId", e.target.value)
                                }
                                placeholder="123456789"
                            />
                        </FormGroup>
                    </>
                );
            case "TelegramSend":
                return (
                    <>
                        <FormGroup>
                            <Label>Chat ID</Label>
                            <Input
                                type="text"
                                value={formData.chatId || ""}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("chatId", e.target.value)
                                }
                                placeholder="123456789"
                            />
                        </FormGroup>
                        <FormGroup>
                            <Label>Message Options</Label>
                            <Select
                                value={formData.messageOptions || "Use message from incoming payload"}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("messageOptions", e.target.value)
                                }
                            >
                                <option value="Use message from incoming payload">
                                    Use message from incoming payload
                                </option>
                                <option value="Custom message">Custom message</option>
                            </Select>
                        </FormGroup>
                        {formData.messageOptions === "Custom message" && (
                            <FormGroup>
                                <Label>Message</Label>
                                <TextArea
                                    value={formData.messageToSend || ""}
                                    onChange={(e: { target: { value: any } }) =>
                                        handleInputChange("messageToSend", e.target.value)
                                    }
                                    placeholder="Hello from OSI4IOT!"
                                    rows={4}
                                />
                            </FormGroup>
                        )}
                    </>
                );
            case "Batch":
                return (
                    <>
                        <FormGroup>
                            <Label>Mode</Label>
                            <Select
                                value={formData.batchMode || "Group by number of messages"}
                                onChange={(e: { target: { value: any } }) =>
                                    handleInputChange("batchMode", e.target.value)
                                }
                            >
                                <option value="Group by number of messages">Group by number of messages</option>
                                <option value="Group by time interval">Group by time interval</option>
                            </Select>
                        </FormGroup>
                        {formData.batchMode === "Group by number of messages" && (
                            <FormGroup>
                                <Label>Number of messages</Label>
                                <Input
                                    type="number"
                                    step="1"
                                    value={formData.batchSize || 1}
                                    onChange={(e: { target: { value: string } }) =>
                                        handleInputChange("batchSize", Math.max(1, parseInt(e.target.value)))
                                    }
                                    placeholder="1"
                                />
                            </FormGroup>
                        )}
                        {formData.batchMode === "Group by time interval" && (
                            <FormGroup>
                                <Label>Time interval (seconds)</Label>
                                <Input
                                    type="number"
                                    step="1"
                                    value={formData.batchInterval || 1}
                                    onChange={(e: { target: { value: string } }) =>
                                        handleInputChange("batchInterval", Math.max(1, parseInt(e.target.value)))
                                    }
                                    placeholder="1"
                                />
                            </FormGroup>
                        )}
                    </>
                );

            default:
                return <p style={{ color: "#9ca3af" }}>No additional settings available for this node type.</p>;
        }
    };

    if (!isOpen) return null;

    return (
        <PanelContainer ref={panelRef} isOpen={isOpen} isClosing={isClosing}>
            <ResizeHandle isDragging={isDragging} onMouseDown={startDrag} />
            {selectedNode && (
                <>
                    <PanelHeader>
                        <PanelTitle>
                            <NodeTypeIndicator nodeType={selectedNode.type}>{selectedNode.type}</NodeTypeIndicator>
                            Node Uid: {selectedNode.data.nodeUid}
                        </PanelTitle>
                        <HeaderControls>
                            <DebugToggle isActive={isDebugEnabled} onClick={readOnly ? undefined : handleDebugToggle}>
                                <Bug size={14} />
                                {isDebugEnabled ? "Debug ON" : "Debug OFF"}
                            </DebugToggle>
                            <CloseButton onClick={handleClose}>
                                <X size={16} />
                            </CloseButton>
                        </HeaderControls>
                    </PanelHeader>

                    {renderNodeContent()}

                    {readOnly ? <p style={{ color: "#9ca3af" }}>Your role does not change this node: what is written here is not kept.</p> : <ButtonGroup>
                        <Button variant="secondary" onClick={handleReset}>
                            <RotateCcw size={16} />
                            Reset
                        </Button>
                        <Button variant="primary" onClick={handleSave}>
                            <Save size={16} />
                            Save
                        </Button>
                    </ButtonGroup>}
                </>
            )}
        </PanelContainer>
    );
};

export default NodePropertiesPanel;

// The "Files" tab of the 3D model settings (AssistantPanel, placement "panel"): the scene, its FEM models (each with its
// FEM results: Main/femModels.ts) and the FEM results of the scene's own FEM objects, for the group's editors and
// administrators. Loading goes through the Viewer data dialog (what each file is, what
// loading it does, how far each upload went); downloading, removing the model and how many FEM results are kept
// are done here.
import { FC, ReactNode, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { Box, Download, Layers, Loader2, Plus, Scissors, Trash2, Upload } from "lucide-react";
import { SecondaryButton, panelColors as c } from "./controls";
import PipelineModelOption, { PipelineModelProps } from "../Workspace/PipelineModelOption";
import { isPipelineModelFile } from "../Workspace/pipelineModel";
import { DEFAULT_FEM_MODEL, FEM_MODEL_NAME, MAX_FEM_MODELS } from "../Main/femModels";

export const Block = styled.section`
    margin: 6px 12px 14px;
    padding: 12px;
    border: 1px solid ${c.border};
    border-radius: 10px;

    h3 {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0 0 4px;
        font-size: 13px;
        font-weight: 500;
        color: ${c.text};
    }
    h3 svg {
        width: 15px;
        height: 15px;
        color: ${c.textMuted};
    }
    .detail {
        margin: 0 0 10px;
        font-size: 12px;
        color: ${c.textMuted};
        overflow-wrap: anywhere;
    }
    .actions {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
        gap: 6px;
    }
    .danger {
        color: #ff8a95;
        border-color: rgba(242, 73, 92, 0.45);
    }
    .confirm {
        margin: 8px 0 0;
        font-size: 12px;
        color: #ffb3bb;
    }
    .spin {
        animation: model-files-spin 1s linear infinite;
    }
    @keyframes model-files-spin {
        to {
            transform: rotate(360deg);
        }
    }
`;

const Keep = styled.label`
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 10px;
    font-size: 12px;
    color: ${c.textMuted};

    input {
        width: 60px;
        height: 30px;
        padding: 0 6px;
        background: #0b0c0e;
        color: ${c.text};
        border: 1px solid #2c3235;
        border-radius: 6px;
        font:
            400 12px Roboto,
            "Helvetica Neue",
            Arial,
            sans-serif;
    }
    button {
        width: auto;
        height: 30px;
        padding: 0 12px;
    }
`;

const Busy = styled.p`
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 4px 14px 8px;
    font-size: 12px;
    color: ${c.textSecondary};

    svg {
        width: 14px;
        height: 14px;
        animation: model-files-spin 1s linear infinite;
    }
`;

export interface ModelFilesTabProps {
    // the stored model's file name (null: none): the scene
    model: string | null;
    // the FEM models over the scene (Main/femModels.ts): their names, files and number of FEM result files
    femModels?: FemModelFiles[];
    // a FEM model loaded (a new name: another FEM model), downloaded, removed (with its results)
    onLoadFemModel?: (name: string, file: File) => void;
    onDownloadFemModel?: (name: string) => void;
    onRemoveFemModel?: (name: string) => void;
    // its FEM results loaded, or downloaded
    onLoadFemResults?: (name: string, files: File[]) => void;
    onDownloadFemResults?: (name: string) => void;
    // the scene has FEM objects of its own: they become the FEM model "fem" (with the scene's results), and the scene
    // keeps the rest
    onSeparateFem?: () => void;
    // the stored FEM result files (null: not read yet) and how many are kept
    femCount: number | null;
    femMax: number;
    // what is being loaded or downloaded: the buttons wait
    busy: string | null;
    // the tab was shown: read what the twin has (the FEM results)
    onShow?: () => void;
    // files chosen to load (they go through the Viewer data dialog)
    onLoadFiles: (files: File[]) => void;
    onDownloadModel: () => void;
    onRemoveModel: () => void;
    onDownloadFem: () => void;
    onSetFemMax: (max: number) => void;
    // whether the pipeline can replace the model
    pipelineModel?: PipelineModelProps;
    // "Calculate on the server" and the FEM jobs of the twin (FemJobsBlock), at the end
    serverJobs?: ReactNode;
}

export interface FemModelFiles {
    name: string;
    file: string;
    results: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const NameInput = styled.input`
    width: 100%;
    height: 30px;
    box-sizing: border-box;
    padding: 0 6px;
    margin-bottom: 6px;
    background: #0b0c0e;
    color: ${c.text};
    border: 1px solid #2c3235;
    border-radius: 6px;
    font-size: 12px;

    &[aria-invalid="true"] {
        border-color: rgba(242, 73, 92, 0.75);
    }
`;

interface FemModelRowProps {
    model: FemModelFiles;
    waiting: boolean;
    onLoadFemModel?: (name: string, file: File) => void;
    onDownloadFemModel?: (name: string) => void;
    onRemoveFemModel?: (name: string) => void;
    onLoadFemResults?: (name: string, files: File[]) => void;
    onDownloadFemResults?: (name: string) => void;
}

// a FEM model: its file and its FEM results
const FemModelRow: FC<FemModelRowProps> = ({
    model,
    waiting,
    onLoadFemModel,
    onDownloadFemModel,
    onRemoveFemModel,
    onLoadFemResults,
    onDownloadFemResults,
}) => {
    const glbInput = useRef<HTMLInputElement>(null);
    const resultsInput = useRef<HTMLInputElement>(null);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const { name, file, results } = model;
    return (
        <Block aria-label={`FEM model ${name}`}>
            <h3>
                <Box aria-hidden="true" />
                FEM model {name}
            </h3>
            <p className="detail">
                {file ? (isPipelineModelFile(file) ? `${file} (saved by the pipeline)` : file) : "No model file"} ·{" "}
                {results === 0 ? "no FEM results" : plural(results, "FEM results file", "FEM results files")}
            </p>
            <div className="actions">
                <SecondaryButton
                    type="button"
                    disabled={waiting}
                    onClick={() => glbInput.current?.click()}
                    title="Load a .glb with FEM objects (as fem.ToViewer writes it): it replaces this FEM model; the scene stays"
                >
                    <Upload aria-hidden="true" />
                    Replace
                </SecondaryButton>
                <SecondaryButton
                    type="button"
                    disabled={waiting || !file}
                    onClick={() => onDownloadFemModel?.(name)}
                    aria-label={`Download the FEM model ${name}`}
                >
                    <Download aria-hidden="true" />
                    Download
                </SecondaryButton>
                <SecondaryButton
                    type="button"
                    disabled={waiting}
                    onClick={() => resultsInput.current?.click()}
                    title={`Load the FEM results of ${name}: the two files of GiD together (.post.msh and .post.res, with their .states.json if there is one), a .zip of Parquet files, or .json files`}
                    aria-label={`Load FEM results of ${name}`}
                >
                    <Layers aria-hidden="true" />
                    Results
                </SecondaryButton>
                <SecondaryButton
                    type="button"
                    disabled={waiting || results === 0}
                    onClick={() => onDownloadFemResults?.(name)}
                    aria-label={`Download the FEM results of ${name}`}
                >
                    <Download aria-hidden="true" />
                    Results
                </SecondaryButton>
                <SecondaryButton
                    type="button"
                    className="danger"
                    disabled={waiting}
                    aria-label={confirmRemove ? `Confirm: remove the FEM model ${name}` : `Remove the FEM model ${name}`}
                    onClick={() => {
                        if (!confirmRemove) {
                            setConfirmRemove(true);
                            return;
                        }
                        setConfirmRemove(false);
                        onRemoveFemModel?.(name);
                    }}
                    onBlur={() => setConfirmRemove(false)}
                >
                    <Trash2 aria-hidden="true" />
                    {confirmRemove ? "Confirm" : "Remove"}
                </SecondaryButton>
            </div>
            {confirmRemove && (
                <p className="confirm" role="status">
                    Click again to remove the FEM model {name} and its FEM results (the 3D model stays).
                </p>
            )}
            <input
                ref={glbInput}
                type="file"
                accept=".glb"
                hidden
                data-testid={`fem-model-file-${name}`}
                onChange={(e) => {
                    const picked = e.target.files?.[0];
                    e.target.value = "";
                    if (picked) onLoadFemModel?.(name, picked);
                }}
            />
            <input
                ref={resultsInput}
                type="file"
                accept=".json,.zip,.msh,.res"
                multiple
                hidden
                data-testid={`fem-results-files-${name}`}
                onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    if (picked.length) onLoadFemResults?.(name, picked);
                }}
            />
        </Block>
    );
};

export const ModelFilesTab: FC<ModelFilesTabProps> = ({
    model,
    femCount,
    femMax,
    busy,
    onShow,
    onLoadFiles,
    onDownloadModel,
    onRemoveModel,
    onDownloadFem,
    onSetFemMax,
    pipelineModel,
    femModels = [],
    onLoadFemModel,
    onDownloadFemModel,
    onRemoveFemModel,
    onLoadFemResults,
    onDownloadFemResults,
    onSeparateFem,
    serverJobs,
}) => {
    const modelInput = useRef<HTMLInputElement>(null);
    const newFemInput = useRef<HTMLInputElement>(null);
    const [newFemName, setNewFemName] = useState("");
    const femInput = useRef<HTMLInputElement>(null);
    const [confirmSeparate, setConfirmSeparate] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [keep, setKeep] = useState(String(femMax));
    useEffect(() => setKeep(String(femMax)), [femMax]);
    useEffect(() => onShow?.(), []);

    const keepValue = Number(keep);
    const keepValid = Number.isInteger(keepValue) && keepValue >= 1 && keepValue <= 100;
    const waiting = !!busy;
    const picked = (input: HTMLInputElement | null) => {
        const files = Array.from(input?.files ?? []);
        if (input) input.value = "";
        if (files.length > 0) onLoadFiles(files);
    };

    return (
        <>
            {busy && (
                <Busy role="status">
                    <Loader2 aria-hidden="true" />
                    {busy}
                </Busy>
            )}
            <Block aria-label="3D model file">
                <h3>
                    <Box aria-hidden="true" />
                    3D model
                </h3>
                <p className="detail">{isPipelineModelFile(model) ? `${model} (saved by the pipeline)` : model ?? "None"}</p>
                <div className="actions">
                    <SecondaryButton
                        type="button"
                        disabled={waiting}
                        onClick={() => modelInput.current?.click()}
                        title="Load a .glb or .gltf file: it replaces the current model"
                    >
                        <Upload aria-hidden="true" />
                        {model ? "Replace" : "Load"}
                    </SecondaryButton>
                    <SecondaryButton
                        type="button"
                        disabled={waiting || !model}
                        onClick={onDownloadModel}
                        aria-label="Download the 3D model"
                    >
                        <Download aria-hidden="true" />
                        Download
                    </SecondaryButton>
                    <SecondaryButton
                        type="button"
                        className="danger"
                        disabled={waiting || !model}
                        aria-label={confirmRemove ? "Confirm: remove the 3D model" : "Remove the 3D model"}
                        onClick={() => {
                            if (!confirmRemove) {
                                setConfirmRemove(true);
                                return;
                            }
                            setConfirmRemove(false);
                            onRemoveModel();
                        }}
                        onBlur={() => setConfirmRemove(false)}
                    >
                        <Trash2 aria-hidden="true" />
                        {confirmRemove ? "Confirm" : "Remove"}
                    </SecondaryButton>
                </div>
                {confirmRemove && (
                    <p className="confirm" role="status">
                        {femModels.length
                            ? "Click again to remove the 3D model (its FEM models and their results stay)."
                            : "Click again to remove the 3D model and its FEM results."}
                    </p>
                )}
                {pipelineModel && <PipelineModelOption {...pipelineModel} disabled={waiting || pipelineModel.disabled} />}
                <input
                    ref={modelInput}
                    type="file"
                    accept=".glb,.gltf"
                    hidden
                    data-testid="model-file"
                    onChange={(e) => picked(e.target)}
                />
            </Block>

            {onSeparateFem && (
                <Block aria-label="Separate the FEM from the scene">
                    <h3>
                        <Scissors aria-hidden="true" />
                        FEM objects in the scene
                    </h3>
                    <p className="detail">
                        The 3D model has FEM objects of its own. Separated, they become the FEM model "{DEFAULT_FEM_MODEL}" with the
                        scene's FEM results, and the scene keeps the rest: then it can be exported again without breaking them.
                    </p>
                    <div className="actions">
                        <SecondaryButton
                            type="button"
                            disabled={waiting}
                            aria-label={confirmSeparate ? "Confirm: separate the FEM from the scene" : "Separate the FEM from the scene"}
                            onClick={() => {
                                if (!confirmSeparate) {
                                    setConfirmSeparate(true);
                                    return;
                                }
                                setConfirmSeparate(false);
                                onSeparateFem();
                            }}
                            onBlur={() => setConfirmSeparate(false)}
                        >
                            <Scissors aria-hidden="true" />
                            {confirmSeparate ? "Confirm" : "Separate the FEM from the scene"}
                        </SecondaryButton>
                    </div>
                    {confirmSeparate && (
                        <p className="confirm" role="status">
                            {femModels.some((m) => m.name === DEFAULT_FEM_MODEL)
                                ? `Click again: the FEM model "${DEFAULT_FEM_MODEL}" and its results are replaced.`
                                : "Click again to separate them."}
                        </p>
                    )}
                </Block>
            )}

            {femModels.map((m) => (
                <FemModelRow
                    key={m.name}
                    model={m}
                    waiting={waiting}
                    onLoadFemModel={onLoadFemModel}
                    onDownloadFemModel={onDownloadFemModel}
                    onRemoveFemModel={onRemoveFemModel}
                    onLoadFemResults={onLoadFemResults}
                    onDownloadFemResults={onDownloadFemResults}
                />
            ))}

            {onLoadFemModel && femModels.length < MAX_FEM_MODELS && (
                <Block aria-label="Add a FEM model">
                    <h3>
                        <Plus aria-hidden="true" />
                        {femModels.length ? "Add a FEM model" : "FEM model over the 3D model"}
                    </h3>
                    <p className="detail">
                        A .glb with FEM objects (as fem.ToViewer writes it), put in the 3D model, which stays. Each FEM model has
                        its name, its FEM results and its place in the scene.
                    </p>
                    <NameInput
                        type="text"
                        aria-label="Name of the new FEM model"
                        placeholder={femModels.length ? "Name: letters, digits, _ and -" : DEFAULT_FEM_MODEL}
                        value={newFemName}
                        aria-invalid={newFemName !== "" && !FEM_MODEL_NAME.test(newFemName)}
                        onChange={(e) => setNewFemName(e.target.value.trim())}
                    />
                    <div className="actions">
                        <SecondaryButton
                            type="button"
                            disabled={
                                waiting ||
                                (newFemName === "" ? femModels.length > 0 : !FEM_MODEL_NAME.test(newFemName)) ||
                                femModels.some((m) => m.name === (newFemName || DEFAULT_FEM_MODEL))
                            }
                            onClick={() => newFemInput.current?.click()}
                            title="Load a .glb file as a new FEM model"
                            aria-label="Load the new FEM model"
                        >
                            <Upload aria-hidden="true" />
                            Load
                        </SecondaryButton>
                    </div>
                    <input
                        ref={newFemInput}
                        type="file"
                        accept=".glb"
                        hidden
                        data-testid="fem-model-file"
                        onChange={(e) => {
                            const picked = e.target.files?.[0];
                            e.target.value = "";
                            if (!picked) return;
                            onLoadFemModel(newFemName || DEFAULT_FEM_MODEL, picked);
                            setNewFemName("");
                        }}
                    />
                </Block>
            )}

            <Block aria-label="FEM results files">
                <h3>
                    <Layers aria-hidden="true" />
                    {femModels.length ? "FEM results of the scene" : "FEM results"}
                </h3>
                <p className="detail">{femCount === null ? "…" : femCount === 0 ? "None" : plural(femCount, "file", "files")}</p>
                <div className="actions">
                    <SecondaryButton
                        type="button"
                        disabled={waiting}
                        onClick={() => femInput.current?.click()}
                        title="Load FEM results: the two files of GiD together (.post.msh and .post.res: they make a FEM model; with their .states.json if there is one), a .zip of Parquet files, or .json files"
                    >
                        <Upload aria-hidden="true" />
                        Load
                    </SecondaryButton>
                    <SecondaryButton
                        type="button"
                        disabled={waiting || !femCount}
                        onClick={onDownloadFem}
                        aria-label="Download the FEM results"
                    >
                        <Download aria-hidden="true" />
                        Download
                    </SecondaryButton>
                </div>
                <Keep>
                    Keep the newest
                    <input
                        type="number"
                        min={1}
                        max={100}
                        aria-label="FEM result files kept"
                        value={keep}
                        onChange={(e) => setKeep(e.target.value)}
                    />
                    <SecondaryButton
                        type="button"
                        disabled={!keepValid || keepValue === femMax || waiting}
                        onClick={() => onSetFemMax(keepValue)}
                    >
                        Save
                    </SecondaryButton>
                </Keep>
                <input
                    ref={femInput}
                    type="file"
                    accept=".json,.zip,.msh,.res"
                    multiple
                    hidden
                    data-testid="fem-files"
                    onChange={(e) => picked(e.target)}
                />
            </Block>
            {serverJobs}
        </>
    );
};

export default ModelFilesTab;

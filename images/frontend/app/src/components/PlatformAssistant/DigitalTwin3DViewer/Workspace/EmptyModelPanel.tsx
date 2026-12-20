// A 3D Model panel whose slide has no model yet (each slide has its own: Main/slideModel.ts), or whose model is
// being read. The group's editors and administrators load the model here: a scene (.glb or .gltf), or a FEM model with
// its mesh and its results (those of go.fem or the two files of GiD), or the .json of a FEM model, which fem_runner
// calculates (Workspace/femJobsApi.ts): the panel says how it goes until its results arrive. The files can also be
// dropped on the panel.
import { DragEvent, FC, useState } from "react";
import styled, { keyframes } from "styled-components";
import { Box, Grid3x3, Loader2, Upload } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";
import PipelineModelOption, { PipelineModelProps } from "./PipelineModelOption";

const spin = keyframes`
    to { transform: rotate(360deg); }
`;

const Wrap = styled.div<{ $over?: boolean }>`
    position: absolute;
    inset: 0;
    border: 2px dashed ${({ $over }) => ($over ? c.accentStrong : "transparent")};
    border-radius: 8px;
    background-color: ${({ $over }) => ($over ? "rgba(59, 130, 246, 0.08)" : "transparent")};
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 16px;
    text-align: center;
    color: ${c.textMuted};
    font: 13px Roboto, "Helvetica Neue", Arial, sans-serif;

    > svg {
        width: 34px;
        height: 34px;
        color: ${c.textDisabled};
    }
    p {
        margin: 0;
        max-width: 360px;
    }
`;

const Spinner = styled(Loader2)`
    animation: ${spin} 1s linear infinite;
`;

const Problem = styled.p`
    color: ${c.danger};
`;

const Button = styled.button`
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 14px;
    border-radius: 8px;
    border: 1px solid transparent;
    background-color: ${c.accentStrong};
    color: #ffffff;
    font: 500 13px Roboto, "Helvetica Neue", Arial, sans-serif;
    cursor: pointer;
    ${focusRing}

    &:hover:not(:disabled) {
        background-color: ${c.accentHover};
    }
    &:disabled {
        opacity: 0.5;
        cursor: default;
    }
    svg {
        width: 15px;
        height: 15px;
    }
`;

const Buttons = styled.div`
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px;
`;

// the .json of a FEM model sent to fem_runner from this panel, until its results arrive
export interface ServerFemJob {
    // the file
    name: string;
    // it waits or calculates
    active: boolean;
    // how it goes (femJobSummary), or why it ended without results
    text: string;
    failed?: boolean;
}

export interface EmptyModelPanelProps {
    // the model is being read: the fraction of its download
    loading?: number | null;
    error?: string | null;
    // something of the viewer data is being loaded (its text)
    busy?: string | null;
    // the group's editors and administrators: load the slide's model
    onLoad?: () => void;
    // the same, a FEM model with its results
    onLoadFem?: () => void;
    // the layout is being edited: the model is loaded once the slide is saved
    editing?: boolean;
    // whether the pipeline can save its model here
    pipelineModel?: PipelineModelProps;
    // a .glb or .gltf, or the files of a FEM model, dropped on the panel (with onLoad: who can load it)
    onDropFiles?: (files: File[], kind: "model" | "fem") => void;
    serverJob?: ServerFemJob | null;
}

// a 3D model: .glb, or .gltf (with the files it names)
export const modelFiles = (files: File[]): File[] | null =>
    files.some((f) => /\.(glb|gltf)$/i.test(f.name)) ? files : null;

// the files of a FEM model: its results (.json, .zip, or the .post.msh and .post.res of GiD, with the <project>.states.json
// that says what their analyses are), with its .glb if they do not bring the mesh; or a .json alone, the data of a model
export const FEM_FILES = ".glb,.json,.zip,.msh,.res";
export const femFiles = (files: File[]): File[] | null =>
    files.some((f) => /\.(json|zip|msh|res)$/i.test(f.name)) && files.every((f) => /\.(glb|json|zip|msh|res)$/i.test(f.name)) ? files : null;

const Calculating = styled.p`
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: ${c.text};

    svg {
        width: 15px;
        height: 15px;
        flex-shrink: 0;
    }
`;

const EmptyModelPanel: FC<EmptyModelPanelProps> = ({
    loading = null,
    error = null,
    busy = null,
    onLoad,
    onLoadFem,
    editing = false,
    pipelineModel,
    onDropFiles,
    serverJob = null,
}) => {
    const [over, setOver] = useState(false);
    const [wrong, setWrong] = useState("");
    const takes = !!onLoad && !!onDropFiles && !editing && !busy && loading === null;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const drag = takes
        ? {
              onDragOver: (e: DragEvent) => {
                  if (!hasFiles(e)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  setOver(true);
              },
              onDragLeave: (e: DragEvent) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
              },
              onDrop: (e: DragEvent) => {
                  if (!hasFiles(e)) return;
                  e.preventDefault();
                  setOver(false);
                  const dropped = Array.from(e.dataTransfer.files);
                  const fem = femFiles(dropped);
                  const files = fem ?? modelFiles(dropped);
                  if (!files) {
                      setWrong("Drop a .glb or .gltf file, or the files of a FEM model.");
                      return;
                  }
                  setWrong("");
                  onDropFiles?.(files, fem ? "fem" : "model");
              },
          }
        : {};
    if (loading !== null) {
        return (
            <Wrap role="status" data-testid="empty-model-panel">
                <Spinner aria-hidden="true" />
                <p>Loading the 3D model… {Math.round(loading * 100)}%</p>
            </Wrap>
        );
    }
    return (
        <Wrap data-testid="empty-model-panel" $over={over} {...drag}>
            <Box aria-hidden="true" />
            {error || wrong ? <Problem role="alert">{error || wrong}</Problem> : !serverJob && <p>This slide has no 3D model yet.</p>}
            {serverJob &&
                (serverJob.failed ? (
                    <Problem role="alert">
                        {serverJob.name}: {serverJob.text}
                    </Problem>
                ) : (
                    <>
                        <Calculating role="status">
                            {serverJob.active && <Spinner aria-hidden="true" />}
                            {serverJob.name} on the server: {serverJob.text}
                        </Calculating>
                        <p>Its results appear here when it ends. Its log is in the panel &ldquo;FEM runner logs&rdquo;.</p>
                    </>
                ))}
            {editing ? (
                <p>Save the slide, then load its 3D model here.</p>
            ) : onLoad ? (
                <>
                    <Buttons>
                        <Button type="button" onClick={onLoad} disabled={!!busy}>
                            {busy ? <Spinner aria-hidden="true" /> : <Upload aria-hidden="true" />}
                            {busy ?? "Load 3D model"}
                        </Button>
                        {onLoadFem && !busy && (
                            <Button type="button" onClick={onLoadFem}>
                                <Grid3x3 aria-hidden="true" />
                                Load FEM model
                            </Button>
                        )}
                    </Buttons>
                    {over ? (
                        <p>Drop it to load it.</p>
                    ) : (
                        <>
                            <p>3D model: a .glb or .gltf file.</p>
                            {onLoadFem && (
                                <p>
                                    FEM model: the .json of its data (that of GiD&rsquo;s femgo problemtype), calculated on the server. Or with its
                                    mesh and its results: the .post.msh and .post.res of GiD together (and their .states.json, if there is one), a
                                    .zip, or the .glb and the .json of fem.ToViewer.
                                </p>
                            )}
                            <p>They can also be dropped here.</p>
                        </>
                    )}
                    {pipelineModel && <PipelineModelOption {...pipelineModel} />}
                </>
            ) : null}
        </Wrap>
    );
};

export default EmptyModelPanel;

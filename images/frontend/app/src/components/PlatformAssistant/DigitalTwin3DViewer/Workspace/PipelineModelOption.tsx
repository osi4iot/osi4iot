// "The pipeline can replace this model" of a 3D Model panel, for the editors of the group: in the Files tab of its
// settings, and in the panel when it has no model yet. Replacing a model loaded by hand is confirmed first.
import { FC, useState } from "react";
import styled from "styled-components";
import { SecondaryButton, panelColors as c } from "../AssistantPanel/controls";
import { isPipelineModelFile } from "./pipelineModel";

const Box = styled.div`
    max-width: 420px;
    margin-top: 10px;
    font-size: 12px;
    text-align: left;
    color: ${c.textMuted};

    label {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        color: ${c.textSecondary};
        cursor: pointer;
    }
    input {
        margin: 1px 0 0;
    }
    p {
        margin: 6px 0 0;
    }
    code {
        color: ${c.text};
        overflow-wrap: anywhere;
    }
    .actions {
        display: flex;
        gap: 6px;
        margin-top: 8px;
    }
    .confirm {
        color: #ffb3bb;
    }
`;

export interface PipelineModelProps {
    checked: boolean;
    // the slide of the panel, or the frame of its canvas: what the script names
    scope: string;
    // the model's file (null: none)
    model: string | null;
    disabled?: boolean;
    onChange: (on: boolean) => void;
}

const PipelineModelOption: FC<PipelineModelProps> = ({ checked, scope, model, disabled = false, onChange }) => {
    const [confirm, setConfirm] = useState(false);
    const byHand = !!model && !isPipelineModelFile(model);
    return (
        <Box>
            <label>
                <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled || confirm}
                    onChange={(e) => {
                        if (e.target.checked && byHand) setConfirm(true);
                        else onChange(e.target.checked);
                    }}
                />
                The pipeline can replace this 3D model
            </label>
            {confirm ? (
                <div role="alertdialog" aria-label="Let the pipeline replace the 3D model">
                    <p className="confirm">
                        {model} was loaded by hand. The FEM models of the pipeline are drawn over it, and it stays with its sensors. A scene that the
                        pipeline saves (the geometry of a wind calculation, or one of an AI agent) does replace it: download it first if you
                        want to keep it.
                    </p>
                    <div className="actions">
                        <SecondaryButton type="button" onClick={() => setConfirm(false)}>
                            Cancel
                        </SecondaryButton>
                        <SecondaryButton
                            type="button"
                            onClick={() => {
                                setConfirm(false);
                                onChange(true);
                            }}
                        >
                            Allow
                        </SecondaryButton>
                    </div>
                </div>
            ) : (
                checked && (
                    <p>
                        With <code>{`fem.SaveToSlide(export, { slide: "${scope}" })`}</code>
                    </p>
                )
            )}
        </Box>
    );
};

export default PipelineModelOption;

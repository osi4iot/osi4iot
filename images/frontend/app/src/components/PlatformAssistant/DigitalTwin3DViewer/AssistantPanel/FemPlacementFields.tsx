// Where the FEM model goes in the scene of its slide (Main/femScene.ts), in the settings of the 3D model: its position,
// rotation (degrees) and scale in the axes of the scene, typed or dragged with the handles over the model. What is
// changed is seen at once; "Save placement" keeps it in the slide's 3D Model panel, for everyone.
import { femSourceLabel } from "../Main/femModels";
import { FC, useEffect, useState } from "react";
import styled from "styled-components";
import { Move3d, RotateCw, Scaling } from "lucide-react";
import { IconToggle, SecondaryButton, SelectField, panelColors } from "./controls";
import { FEM_PLACEMENT_MAX_DISTANCE, FEM_PLACEMENT_SCALE, type FemPlacement } from "../Workspace/workspaceLayout";
import type { FemGizmoMode } from "../Main/FemPlacementGizmo";

const Grid = styled.div`
    display: grid;
    grid-template-columns: 64px repeat(3, minmax(0, 1fr));
    gap: 4px 6px;
    align-items: center;
    font-size: 0.75rem;
    color: ${panelColors.text};
    margin-bottom: 8px;

    span.axis {
        text-align: center;
        color: ${panelColors.textMuted};
    }

    input {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        background: ${panelColors.field};
        color: ${panelColors.text};
        border: 1px solid ${panelColors.border};
        border-radius: 4px;
        padding: 3px 4px;
        font-size: 0.75rem;
    }

    input[aria-invalid="true"] {
        border-color: ${panelColors.danger};
    }
`;

const Row = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    margin-bottom: 6px;
    font-size: 0.75rem;
    color: ${panelColors.textMuted};
`;

export interface FemPlacementProps {
    // the FEM models of the slide, and the one whose placement is shown (each has its own)
    models?: string[];
    model?: string;
    onModel?: (model: string) => void;
    // the placement shown (the one saved, or the one being changed)
    placement: FemPlacement;
    // the one saved in the slide
    saved: FemPlacement;
    onChange: (placement: FemPlacement) => void;
    // the handles over the model (null: hidden)
    gizmo: FemGizmoMode | null;
    onGizmo: (mode: FemGizmoMode | null) => void;
    // none: who sees it cannot save the layout
    onSave?: (placement: FemPlacement) => void;
    saving?: boolean;
}

type Field = "position" | "rotation";
const LIMIT: Record<Field, number> = { position: FEM_PLACEMENT_MAX_DISTANCE, rotation: 360 };
const same = (a: FemPlacement, b: FemPlacement) =>
    a.scale === b.scale && a.position.every((v, i) => v === b.position[i]) && a.rotation.every((v, i) => v === b.rotation[i]);

// a number typed: valid, within its limits
const numberOf = (text: string, min: number, max: number): number | null => {
    if (text.trim() === "") return null;
    const v = Number(text);
    return Number.isFinite(v) && v >= min && v <= max ? v : null;
};

const FemPlacementFields: FC<FemPlacementProps> = ({ placement, saved, onChange, gizmo, onGizmo, onSave, saving = false, models = [], model, onModel }) => {
    // the texts typed (a number being typed may not be valid yet)
    const texts = (p: FemPlacement) => ({
        position: p.position.map(String),
        rotation: p.rotation.map(String),
        scale: String(p.scale),
    });
    const [text, setText] = useState(() => texts(placement));
    useEffect(() => setText(texts(placement)), [placement]);

    const typed = (field: Field, axis: number, value: string) => {
        const next = { ...text, [field]: text[field].map((t, i) => (i === axis ? value : t)) };
        setText(next);
        const v = numberOf(value, -LIMIT[field], LIMIT[field]);
        if (v === null) return;
        const triple = [...placement[field]] as [number, number, number];
        triple[axis] = v;
        onChange({ ...placement, [field]: triple });
    };
    const typedScale = (value: string) => {
        setText({ ...text, scale: value });
        const v = numberOf(value, FEM_PLACEMENT_SCALE[0], FEM_PLACEMENT_SCALE[1]);
        if (v !== null) onChange({ ...placement, scale: v });
    };
    const invalid = (field: Field, axis: number) => numberOf(text[field][axis], -LIMIT[field], LIMIT[field]) === null;
    const row = (field: Field, label: string) => (
        <>
            <span>{label}</span>
            {[0, 1, 2].map((axis) => (
                <input
                    key={axis}
                    type="number"
                    step={field === "rotation" ? 1 : "any"}
                    aria-label={`FEM model ${field} ${"xyz"[axis]}`}
                    aria-invalid={invalid(field, axis)}
                    value={text[field][axis]}
                    onChange={(e) => typed(field, axis, e.target.value)}
                />
            ))}
        </>
    );
    const toggle = (mode: FemGizmoMode) => onGizmo(gizmo === mode ? null : mode);
    const identity = same(placement, { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 });

    return (
        <>
            {models.length > 1 && model !== undefined && onModel && (
                <SelectField id="fem-placement-model" label="FEM model" value={model} options={models} optionLabel={femSourceLabel} onChange={onModel} />
            )}
            <Grid role="group" aria-label="Placement of the FEM model in the scene">
                <span />
                <span className="axis">X</span>
                <span className="axis">Y</span>
                <span className="axis">Z</span>
                {row("position", "Position")}
                {row("rotation", "Rotation°")}
                <span>Scale</span>
                <input
                    type="number"
                    step="any"
                    aria-label="FEM model scale"
                    aria-invalid={numberOf(text.scale, FEM_PLACEMENT_SCALE[0], FEM_PLACEMENT_SCALE[1]) === null}
                    value={text.scale}
                    onChange={(e) => typedScale(e.target.value)}
                />
            </Grid>
            <Row>
                Drag:
                <IconToggle type="button" $active={gizmo === "translate"} aria-pressed={gizmo === "translate"} title="Move it with the handles" onClick={() => toggle("translate")}>
                    <Move3d aria-hidden="true" size={16} />
                </IconToggle>
                <IconToggle type="button" $active={gizmo === "rotate"} aria-pressed={gizmo === "rotate"} title="Turn it with the handles" onClick={() => toggle("rotate")}>
                    <RotateCw aria-hidden="true" size={16} />
                </IconToggle>
                <IconToggle type="button" $active={gizmo === "scale"} aria-pressed={gizmo === "scale"} title="Scale it with the handles" onClick={() => toggle("scale")}>
                    <Scaling aria-hidden="true" size={16} />
                </IconToggle>
            </Row>
            <Row>
                <SecondaryButton
                    type="button"
                    disabled={identity}
                    title="Where the FEM model has it: no move, no turn, scale 1"
                    onClick={() => onChange({ position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 })}
                >
                    Reset
                </SecondaryButton>
                {onSave && (
                    <SecondaryButton
                        type="button"
                        title="Everyone opening this slide sees the FEM model here"
                        disabled={saving || same(placement, saved)}
                        onClick={() => onSave(placement)}
                    >
                        {saving ? "Saving…" : "Save placement in the slide"}
                    </SecondaryButton>
                )}
            </Row>
        </>
    );
};

export default FemPlacementFields;

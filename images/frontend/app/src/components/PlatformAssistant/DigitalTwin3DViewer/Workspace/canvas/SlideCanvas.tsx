// The Canvas of a slide (canvasScene.ts): the whiteboard with its panels in it (canvasPanels.ts; CanvasBoard, loaded
// the first time one is shown), the steps of its presentation, its full screen and, while the layout is edited, its
// tools: Edit canvas (over the whole window: draw, and place the panels as shapes), Add frame (a 16:9 page), Insert
// panel (in the frame shown), its style, remove it. While drawing, ◀ ▶ go from frame to frame.
//
// The steps: its frames. ◀ ▶ (and the arrows, PageUp / PageDown of the keyboard or of a presenter's clicker) go through
// them; past the last one (or before the first) they go to the next slide (the previous one), as a presentation does.
// Coming back from the next slide it shows its last frame.
//
// Presenter mode (its button by the laser's; presenterMode.ts): the mouse and keys of a presenter's clicker.
import { FC, ReactNode, Suspense, lazy, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { Check, Frame, Pointer, ChevronLeft, ChevronRight, Maximize, Minimize, Paintbrush, Plus, Presentation, Sigma, Trash2 } from "lucide-react";
import { LiveValueStore } from "../liveValues";
import { CANVAS_STYLES, CanvasStyle, SlideCanvas as SlideCanvasSettings, WorkspacePage } from "../workspaceLayout";
import { CanvasBoardControl, SelectedFormula } from "./CanvasBoard";
import { CanvasFormula } from "./canvasFormula";
import { FormulaDialog } from "./FormulaDialog";
import { CANVAS_STYLE_LABELS, CanvasScene, nextCanvasStep } from "./canvasScene";
import { LaserPointer } from "./LaserPointer";
import { keyName, presenterKeyAction } from "./presenterMode";
import { resolveStep, StepItem, StepRef } from "../../Utils/viewerCommands";

const CanvasBoard = lazy(() => import("./CanvasBoard"));

// the board under the slide's panels (a stacking context of its own: the menus of Excalidraw stay under the panels)
const Board = styled.div`
    position: absolute;
    inset: 0;
    z-index: 0;
    background: #121417;

    .excalidraw {
        --color-primary: #3d82f0;
    }
    /* the dark theme of Excalidraw inverts its canvases: not those of the panels in it (charts, the 3D model) */
    .osi-canvas-panel canvas {
        filter: none !important;
    }
`;

// over the panels
const Controls = styled.div`
    position: absolute;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px;
    background: rgba(24, 27, 31, 0.92);
    border: 1px solid #2c3137;
    border-radius: 10px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    color: #d5d9de;
    font-size: 13px;

    button,
    select {
        height: 30px;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 10px;
        background: #1b1e22;
        border: 1px solid #2c3137;
        border-radius: 7px;
        color: inherit;
        font-size: 13px;
        cursor: pointer;
    }
    button[aria-pressed="true"] {
        background: rgba(61, 130, 240, 0.18);
        border-color: #3d82f0;
        color: #e6e8eb;
    }
    button.danger {
        color: #ef8a8a;
    }
    button:disabled {
        opacity: 0.4;
        cursor: default;
    }
    svg {
        width: 15px;
        height: 15px;
    }
`;

// a short notice of presenter mode (the right button's mode, a key not known), over the steps
const Notice = styled.div`
    position: absolute;
    z-index: 6;
    right: 12px;
    bottom: 58px;
    padding: 6px 12px;
    background: rgba(24, 27, 31, 0.92);
    border: 1px solid #2c3137;
    border-radius: 8px;
    color: #e6e8eb;
    font-size: 13px;
    pointer-events: none;
`;

// how long a notice is shown (ms)
const NOTICE_MS = 2000;

const Message = styled.p`
    position: absolute;
    inset: 0;
    margin: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #9aa1aa;
    font-size: 13px;
`;

// typing in a field: the keys are the field's
const isTyping = (target: EventTarget | null) =>
    target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || !!target.closest('[role="dialog"]'));

export interface SlideCanvasProps {
    slideId: string;
    canvas: SlideCanvasSettings;
    // undefined: being read
    scene: CanvasScene | null | undefined;
    // the board is drawn again when it changes (a scene read, discarded…), not while it is edited
    sceneKey: number;
    error?: string | null;
    // the layout is being edited: the tools of the canvas are shown
    layoutEditing: boolean;
    canvasEditing: boolean;
    store?: LiveValueStore;
    // shows its last step first (coming back from the next slide)
    startAtEnd?: boolean;
    // the viewer is shown (its keys are listened to)
    active?: boolean;
    onCanvasEditing: (editing: boolean) => void;
    onSceneChange: (scene: CanvasScene) => void;
    onStyleChange: (style: CanvasStyle) => void;
    onRemove: () => void;
    // past its last step (1) or before its first (-1)
    onLeave: (delta: 1 | -1) => void;
    // the slide (the canvas and its panels) in full screen
    fullscreen?: boolean;
    onFullscreen?: () => void;
    // the slide's panels: elements of the drawing (canvasPanels.ts)
    page?: WorkspacePage;
    renderPanel?: (panelId: string) => ReactNode;
    onPanelsRemoved?: (ids: string[]) => void;
    // Insert panel (the Add panel dialog): it goes to the area shown, in its frame (null: none)
    onInsertPanel?: (frame: string | null) => void;
    // the frame of the step shown (its id; null: none), whose 3D model and simulator are the ones in use
    onShownFrame?: (frame: string | null) => void;
    // the frames (the steps), with their names, for the AI agent
    onFrames?: (frames: StepItem[]) => void;
    // a frame the AI agent goes to (uiOpts.goTo.frame: viewerCommands resolveStep), once (a new key: again)
    frameRequest?: { ref: StepRef; key: number } | null;
    // editing: the frame each panel is in (canvasPanels panelFrames)
    onPanelFrames?: (frames: Record<string, string>) => void;
    // presenter mode (presenterMode.ts; its button is shown with onPresenterMode), and whether the right button
    // pans (or zooms) the 3D model in it
    presenterMode?: boolean;
    onPresenterMode?: (on: boolean) => void;
    presenterPan?: boolean;
    onPresenterPan?: (pans: boolean) => void;
}

export const SlideCanvas: FC<SlideCanvasProps> = ({
    slideId,
    canvas,
    scene,
    sceneKey,
    error,
    layoutEditing,
    canvasEditing,
    store,
    startAtEnd = false,
    active = true,
    onCanvasEditing,
    onSceneChange,
    onStyleChange,
    onRemove,
    onLeave,
    fullscreen = false,
    onFullscreen,
    page,
    renderPanel,
    onPanelsRemoved,
    onInsertPanel,
    onShownFrame,
    onFrames,
    frameRequest = null,
    onPanelFrames,
    presenterMode = false,
    onPresenterMode,
    presenterPan = false,
    onPresenterPan,
}) => {
    const control = useRef<CanvasBoardControl | null>(null);
    // the formula selected in the drawing (Edit formula), and the formula dialog (a new one, or one to edit)
    const [selectedFormula, setSelectedFormula] = useState<SelectedFormula | null>(null);
    const [formulaDialog, setFormulaDialog] = useState<{ id: string | null; formula: CanvasFormula } | null>(null);
    // the frames of the drawing (their ids), in the order of the steps
    const [frameIds, setFrameIds] = useState<string[]>([]);
    const [frameNames, setFrameNames] = useState<string[]>([]);
    // the board whose frames they are (those of the slide before, until the board of a new one draws them)
    const [framesOf, setFramesOf] = useState("");
    const frames = frameIds.length;
    const [step, setStep] = useState(0);
    const [removeArmed, setRemoveArmed] = useState(false);
    // the laser pointer while presenting (K, or its button)
    const [laser, setLaser] = useState(false);
    const toggleLaser = () => setLaser((on) => !on);
    const presentingRef = useRef(false);
    const laserRef = useRef(toggleLaser);
    laserRef.current = toggleLaser;
    // the notice of presenter mode
    const [notice, setNotice] = useState<string | null>(null);
    const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const notify = (text: string) => {
        setNotice(text);
        clearTimeout(noticeTimer.current);
        noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
    };
    useEffect(() => () => clearTimeout(noticeTimer.current), []);
    const togglePresenter = () => {
        const on = !presenterMode;
        onPresenterMode?.(on);
        notify(on ? `Presenter mode: left button rotates, right button ${presenterPan ? "pans" : "zooms"} (Tab switches)` : "Presenter mode off");
    };
    const presenterRef = useRef({ on: presenterMode, fullscreen: onFullscreen, togglePan: () => {}, notify });
    presenterRef.current = {
        on: presenterMode && !!onPresenterMode,
        fullscreen: onFullscreen,
        togglePan: () => {
            onPresenterPan?.(!presenterPan);
            notify(presenterPan ? "Right button: zoom" : "Right button: pan");
        },
        notify,
    };
    useEffect(() => setRemoveArmed(false), [slideId, layoutEditing]);
    const editing = layoutEditing && canvasEditing;
    useEffect(() => {
        if (!editing) {
            setSelectedFormula(null);
            setFormulaDialog(null);
        }
    }, [editing]);
    const presenting = !editing && frames > 0;
    const shownStep = Math.min(step, Math.max(0, frames - 1));
    // The step a new board starts at. A new slide or scene: the first one (or the last one: the board takes its last
    // frame). A new mode keeps the frame: Edit canvas draws the frame presented; Done presents the frame in view
    // while drawing.
    const start = startAtEnd ? Number.MAX_SAFE_INTEGER : 0;
    const boardKey = `${slideId}|${sceneKey}|${startAtEnd}`;
    const boardFrom = useRef({ key: boardKey, editing, step: start });
    if (boardFrom.current.key !== boardKey) boardFrom.current = { key: boardKey, editing, step: start };
    else if (boardFrom.current.editing !== editing) {
        const inView = editing ? -1 : frameIds.indexOf(control.current?.frameInView() ?? "");
        boardFrom.current = { key: boardKey, editing, step: inView >= 0 ? inView : shownStep };
    }
    const boardStart = boardFrom.current.step;
    useEffect(() => {
        setStep(boardFrom.current.step);
        // a new board: without the laser
        setLaser(false);
    }, [slideId, sceneKey, editing, startAtEnd]);
    const shownFrame = frames > 0 ? frameIds[shownStep] : null;
    const shownFrameRef = useRef(onShownFrame);
    shownFrameRef.current = onShownFrame;
    useEffect(() => {
        shownFrameRef.current?.(shownFrame);
    }, [shownFrame]);

    // the frames for the agent
    const onFramesRef = useRef(onFrames);
    onFramesRef.current = onFrames;
    const framesKey = JSON.stringify([frameIds, frameNames]);
    useEffect(() => {
        onFramesRef.current?.(frameIds.map((id, i) => ({ id, title: frameNames[i] ?? "" })));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [framesKey]);
    // the frame the agent asked for: when the frames are known (the board of a slide just gone to draws them later)
    const doneRequest = useRef<number | null>(null);
    useEffect(() => {
        if (!frameRequest || doneRequest.current === frameRequest.key || editing || frames === 0) return;
        if (framesOf !== `${slideId}|${sceneKey}`) return;
        doneRequest.current = frameRequest.key;
        const index = resolveStep(
            frameIds.map((id, i) => ({ id, title: frameNames[i] ?? "" })),
            shownStep,
            frameRequest.ref,
        );
        if (index === null || index === shownStep) return;
        setStep(index);
        control.current?.show(index);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [frameRequest, framesKey, framesOf, editing]);

    const go = (delta: 1 | -1) => {
        const next = nextCanvasStep(shownStep, frames, delta);
        if (next === "slide") {
            // drawing: from frame to frame only
            if (!editing) onLeave(delta);
            return;
        }
        setStep(next);
        control.current?.show(next);
    };

    // the keys of a presentation
    const goRef = useRef(go);
    goRef.current = go;
    presentingRef.current = presenting;
    useEffect(() => {
        if (editing || !active || layoutEditing) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || isTyping(e.target)) return;
            const presenter = presenterRef.current;
            if (e.altKey || e.ctrlKey || e.metaKey) {
                // presenter mode: named (what a key of a clicker sends), left to the browser
                if (presenter.on && presenterKeyAction(e.key) === "unknown") presenter.notify(`Key: ${keyName(e)}`);
                return;
            }
            if (e.key === "k" || e.key === "K") {
                e.preventDefault();
                laserRef.current();
                return;
            }
            if (presenter.on) {
                const action = presenterKeyAction(e.key);
                if (action === "unknown") {
                    presenter.notify(`Key: ${keyName(e)}`);
                    return;
                }
                if (action) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (action === "laser") laserRef.current();
                    else if (action === "fullscreen") presenter.fullscreen?.();
                    else presenter.togglePan();
                    return;
                }
            }
            const delta =
                e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown"
                    ? 1
                    : e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp"
                      ? -1
                      : 0;
            if (!delta || !presentingRef.current) return;
            // before the slide bar (PageUp / PageDown change the slide there) and Excalidraw (they scroll the drawing
            // a screen up or down there, away from the frame): this step is the canvas's
            e.preventDefault();
            e.stopPropagation();
            goRef.current(delta);
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [editing, active, layoutEditing]);

    return (
        <>
            <Board data-testid="slide-canvas">
                {scene === undefined ? (
                    <Message>{error ? error : "Loading the canvas…"}</Message>
                ) : (
                    <Suspense fallback={<Message>Loading the canvas…</Message>}>
                        <CanvasBoard
                            key={`${slideId}-${sceneKey}-${editing ? "edit" : "view"}`}
                            scene={scene ?? { elements: [] }}
                            style={canvas.style}
                            editing={editing}
                            store={store}
                            startAt={boardStart}
                            onChange={onSceneChange}
                            onFrames={(ids, names) => {
                                setFrameIds(ids);
                                setFrameNames(names);
                                setFramesOf(`${slideId}|${sceneKey}`);
                            }}
                            onPanelFrames={onPanelFrames}
                            onControl={(c) => (control.current = c)}
                            page={page}
                            renderPanel={renderPanel}
                            onPanelsRemoved={onPanelsRemoved}
                            step={shownStep}
                            fullscreen={fullscreen}
                            onFormulaSelected={setSelectedFormula}
                            onEditFormula={(selected) => setFormulaDialog({ id: selected.id, formula: selected.formula })}
                        />
                    </Suspense>
                )}
                {laser && !editing && <LaserPointer />}
            </Board>
            {notice && !editing && (
                <Notice role="status" aria-live="polite">
                    {notice}
                </Notice>
            )}
            {formulaDialog && (
                <FormulaDialog
                    formula={formulaDialog.formula}
                    editing={formulaDialog.id !== null}
                    onDiscard={() => setFormulaDialog(null)}
                    onApply={(formula) => {
                        if (formulaDialog.id) control.current?.updateFormula(formulaDialog.id, formula);
                        else control.current?.insertFormula(formula);
                        setFormulaDialog(null);
                    }}
                />
            )}

            {(!editing || frames > 0) && (
                <Controls style={{ right: 12, bottom: 12 }} role="group" aria-label="Steps of the canvas">
                    {((presenting && frames > 1) || (editing && frames > 0)) && (
                        <>
                            <button type="button" aria-label="Previous step" onClick={() => go(-1)}>
                                <ChevronLeft aria-hidden="true" />
                            </button>
                            <span aria-live="polite" style={{ minWidth: 42, textAlign: "center" }}>
                                {shownStep + 1} / {frames}
                            </span>
                            <button type="button" aria-label="Next step" onClick={() => go(1)}>
                                <ChevronRight aria-hidden="true" />
                            </button>
                        </>
                    )}
                    {!editing && (
                        <button
                            type="button"
                            aria-pressed={laser}
                            aria-label={laser ? "Laser pointer: turn it off (K)" : "Laser pointer (K)"}
                            title={laser ? "Laser pointer: turn it off (K)" : "Laser pointer (K)"}
                            onClick={toggleLaser}
                        >
                            <Pointer aria-hidden="true" />
                        </button>
                    )}
                    {!editing && !layoutEditing && onPresenterMode && (
                        <button
                            type="button"
                            aria-pressed={presenterMode}
                            aria-label={presenterMode ? "Presenter mode: turn it off" : "Presenter mode"}
                            title={
                                presenterMode
                                    ? "Presenter mode: turn it off"
                                    : "Presenter mode, for a clicker with an air mouse: the left button rotates the 3D model, the right one zooms (Tab: pans), a double click goes back to its first view; B or . the laser, F5 the full screen"
                            }
                            onClick={togglePresenter}
                        >
                            <Presentation aria-hidden="true" />
                        </button>
                    )}
                    {onFullscreen && !layoutEditing && !editing && (
                        <button
                            type="button"
                            aria-label={fullscreen ? "Leave the full screen" : "Full screen: the canvas and its panels"}
                            title={fullscreen ? "Leave the full screen (Esc)" : "Present in full screen: the canvas and its panels, in their proportions"}
                            onClick={onFullscreen}
                        >
                            {fullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
                        </button>
                    )}
                </Controls>
            )}

            {layoutEditing && (
                <Controls style={{ left: "50%", bottom: 12, transform: "translateX(-50%)" }} role="toolbar" aria-label="Canvas">
                    {canvasEditing ? (
                        <button
                            type="button"
                            aria-pressed="true"
                            onClick={() => onCanvasEditing(false)}
                            title="Back to the slide (save the layout to keep the changes)"
                        >
                            <Check aria-hidden="true" />
                            Done
                        </button>
                    ) : (
                        <button type="button" onClick={() => onCanvasEditing(true)} title="Draw the canvas and place its panels, over the whole window">
                            <Paintbrush aria-hidden="true" />
                            Edit canvas
                        </button>
                    )}
                    <button
                        type="button"
                        disabled={!editing}
                        onClick={() => {
                            control.current?.addFrame();
                            // the new frame is the last step
                            setStep(Number.MAX_SAFE_INTEGER);
                        }}
                        title="A new 16:9 frame (a page of the presentation) after the last one: draw and put the panels in it"
                    >
                        <Frame aria-hidden="true" />
                        Add frame
                    </button>
                    {onInsertPanel && (
                        <button
                            type="button"
                            disabled={!editing}
                            onClick={() => onInsertPanel(control.current?.frameInView() ?? null)}
                            title="A new panel in the area shown: then move and resize it as any shape"
                        >
                            <Plus aria-hidden="true" />
                            Insert panel
                        </button>
                    )}
                    <button
                        type="button"
                        disabled={!editing}
                        onClick={() =>
                            setFormulaDialog(
                                selectedFormula
                                    ? { id: selectedFormula.id, formula: selectedFormula.formula }
                                    : { id: null, formula: { ...(control.current?.formulaDefaults() ?? { color: "#1e1e1e", size: 28 }), tex: "" } },
                            )
                        }
                        title={
                            selectedFormula
                                ? "Edit the LaTeX of the formula selected (or double click it)"
                                : "A formula (LaTeX) in the middle of the frame shown: then move it as any shape; double click it to edit it"
                        }
                    >
                        <Sigma aria-hidden="true" />
                        {selectedFormula ? "Edit formula" : "Insert formula"}
                    </button>
                    <select aria-label="Style of the canvas" value={canvas.style} onChange={(e) => onStyleChange(e.target.value as CanvasStyle)}>
                        {CANVAS_STYLES.map((s) => (
                            <option key={s} value={s}>
                                {CANVAS_STYLE_LABELS[s]}
                            </option>
                        ))}
                    </select>
                    <button
                        type="button"
                        disabled={!editing}
                        title="Draw every element of the canvas in its style"
                        onClick={() => control.current?.restyleAll(canvas.style)}
                    >
                        Apply to all
                    </button>
                    <button
                        type="button"
                        className="danger"
                        aria-label={removeArmed ? "Click again to remove the canvas" : "Remove the canvas"}
                        title="Removed when the layout is saved"
                        onClick={() => (removeArmed ? onRemove() : setRemoveArmed(true))}
                    >
                        <Trash2 aria-hidden="true" />
                        {removeArmed ? "Sure?" : "Remove"}
                    </button>
                </Controls>
            )}
        </>
    );
};

export default SlideCanvas;

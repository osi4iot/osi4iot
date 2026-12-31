// The "Simulator" panel: the digital twin's simulator (what the Sim. tab of the assistant panel and its floating
// window were). Its sliders set the values of the simulation parameters (its format, digitalTwinSimulationFormat);
// while the simulation runs the reading of the sensors is locked and the values are sent to the digital twin.
// One per slide, in its place of the grid; it can float over a panel in full screen (ViewerWorkspace). The group's
// editors and administrators write (SimulatorFormatEditor), load and download its format with the icons of its bar
// (DigitalTwin3DViewer).
import { FC, ReactNode, useEffect, useRef, useState } from "react";
import styled, { keyframes } from "styled-components";
import { Check, MousePointerClick, Play, RefreshCw, RotateCcw, Square, User, Users } from "lucide-react";
import { scrollbarStyle } from "../../../Tools/FormTools";
import ActionButton from "./ActionButton";
import { SelectField, SliderField, focusRing, panelColors as c } from "../AssistantPanel/controls";

// A parameter of the simulator: a number (a slider), a list of texts (a drop-down) whose value is one of them, or a
// button, which is 0 and sends one message with 1 when it is pressed
export interface SimulationParameter {
    type?: "number" | "list" | "button";
    minValue?: number;
    maxValue?: number;
    defaultValue?: number | string;
    step?: number;
    options?: string[];
    label?: string;
    units?: string;
    // a button: the action of the pipeline that it launches, instead of sending the message
    action?: string;
}
export type SimulatorValue = number | string;

export const isListParameter = (p: SimulationParameter | null | undefined): p is SimulationParameter & { options: string[] } =>
    p?.type === "list" && Array.isArray(p.options) && p.options.length > 0;
export const isButtonParameter = (p: SimulationParameter | null | undefined): boolean => p?.type === "button";

// The value of a parameter: one of the texts of a list (its default, else the first), or a number (its default)
export const parameterValue = (p: SimulationParameter, raw: unknown): SimulatorValue => {
    // a button is 0 but in the message of its press
    if (isButtonParameter(p)) return 0;
    if (isListParameter(p)) {
        if (typeof raw === "string" && p.options.includes(raw)) return raw;
        return typeof p.defaultValue === "string" && p.options.includes(p.defaultValue) ? p.defaultValue : p.options[0];
    }
    const value = Number(raw);
    return raw !== undefined && raw !== null && raw !== "" && Number.isFinite(value) ? value : Number(p.defaultValue);
};

// fills the panel's body (absolutely: the list of parameters scrolls, the buttons stay)
const Wrap = styled.div`
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    color: ${c.text};
    font-family: Roboto, "Helvetica Neue", Arial, sans-serif;
`;

const pulse = keyframes`
    50% { opacity: 0.35; }
`;

const Status = styled.p<{ $live: boolean }>`
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 8px 14px;
    font-size: 12px;
    color: ${({ $live }) => ($live ? c.okText : c.textMuted)};
    border-bottom: 1px solid ${c.divider};

    &::before {
        content: "";
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background-color: ${({ $live }) => ($live ? c.ok : c.textDisabled)};
        animation: ${({ $live }) => ($live ? pulse : "none")} 1.4s ease-in-out infinite;
    }
`;

const Body = styled.div`
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 14px 8px;
    ${scrollbarStyle}

    & > div + div {
        border-top: 1px solid ${c.divider};
    }
`;

const Empty = styled.p`
    margin: 14px 0;
    font-size: 13px;
    color: ${c.textMuted};
`;

const Footer = styled.div`
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border-top: 1px solid ${c.divider};
`;

const Button = styled.button<{ $primary?: boolean; $danger?: boolean }>`
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 11px;
    border-radius: 8px;
    border: 1px solid ${({ $primary }) => ($primary ? "transparent" : "rgba(255, 255, 255, 0.14)")};
    background-color: ${({ $primary }) => ($primary ? c.accentStrong : "transparent")};
    color: ${({ $primary, $danger }) => ($primary ? "#ffffff" : $danger ? "#ffb3bb" : c.textSecondary)};
    font:
        500 12px Roboto,
        "Helvetica Neue",
        Arial,
        sans-serif;
    cursor: pointer;
    ${focusRing}

    &:hover:not(:disabled) {
        background-color: ${({ $primary }) => ($primary ? c.accentHover : c.hover)};
        color: #ffffff;
    }
    &:disabled {
        opacity: 0.45;
        cursor: default;
    }
    svg {
        width: 14px;
        height: 14px;
    }
`;

const Who = styled.div`
    display: inline-flex;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 8px;
    overflow: hidden;

    button {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 30px;
        padding: 0 9px;
        border: none;
        background-color: transparent;
        color: ${c.textMuted};
        font:
            500 12px Roboto,
            "Helvetica Neue",
            Arial,
            sans-serif;
        cursor: pointer;
        ${focusRing}
    }
    button[aria-pressed="true"] {
        background-color: ${c.hover};
        color: ${c.text};
    }
    svg {
        width: 13px;
        height: 13px;
    }
`;

const Blocked = styled.p`
    flex: none;
    margin: 0;
    padding: 8px 14px;
    font-size: 12px;
    color: ${c.textMuted};
    border-top: 1px solid ${c.divider};
`;

const IconOnly = styled(Button)`
    width: 32px;
    padding: 0;
    justify-content: center;
`;

// how long a button of the format is green after it is pressed
export const PRESSED_MS = 1200;

const PressButton = styled(Button)`
    transition: background-color 0.25s;

    &[data-pressed="true"],
    &[data-pressed="true"]:hover:not(:disabled) {
        background-color: #2b8a3e;
        border-color: ${c.okText};
        color: #ffffff;
    }
`;

// A button of the format: green for a moment after each press, so that it is seen that it was sent
const FormatButton: FC<{ id: string; disabled: boolean; title: string; onPress: () => void; children: ReactNode }> = ({
    id,
    disabled,
    title,
    onPress,
    children,
}) => {
    const [pressed, setPressed] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);
    const press = () => {
        onPress();
        setPressed(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setPressed(false), PRESSED_MS);
    };
    return (
        <PressButton type="button" id={id} disabled={disabled} title={title} data-pressed={pressed} onClick={press}>
            {pressed ? <Check aria-hidden="true" /> : <MousePointerClick aria-hidden="true" />}
            {children}
        </PressButton>
    );
};

// a button of the format: its own row, as the sliders
const ButtonRow = styled.div`
    display: flex;
    align-items: center;
    min-height: 52px;
    padding: 4px 0;
`;

const Spacer = styled.span`
    flex: 1;
`;

export interface SimulatorPanelProps {
    format: Record<string, SimulationParameter>;
    // the values being simulated (or the last measurements, while it does not simulate)
    values?: Record<string, SimulatorValue>;
    // the simulation runs: the reading of the sensors is locked and the values are sent
    simulating: boolean;
    onChange: (values: Record<string, SimulatorValue>) => void;
    // a button pressed: one message with it at 1 (only while the simulation runs)
    onPress?: (name: string) => void;
    // start or stop the simulation (locks or unlocks the reading of the sensors)
    onToggleSimulation: () => void;
    onGetLastMeasurements: () => void;
    // who sees the results: only who simulates ("Only me") or everybody. onSharedChange: the group's editors, who choose
    shared?: boolean;
    onSharedChange?: (shared: boolean) => void;
    // why this person cannot simulate
    blocked?: string;
    // the group's editors and administrators: the format is written or loaded with the icons of the panel's bar
    canEdit?: boolean;
}

export const defaultSimulatorValues = (format: Record<string, SimulationParameter>) => {
    const values: Record<string, SimulatorValue> = {};
    for (const name of Object.keys(format ?? {})) values[name] = parameterValue(format[name], format[name].defaultValue);
    return values;
};

const SimulatorPanel: FC<SimulatorPanelProps> = ({
    format,
    values,
    simulating,
    onChange,
    onPress,
    onToggleSimulation,
    onGetLastMeasurements,
    shared = false,
    onSharedChange,
    blocked,
    canEdit = false,
}) => {
    const names = Object.keys(format ?? {});
    const current = (name: string) => parameterValue(format[name], values?.[name]);
    // what a button that launches an action sends: the values of the others
    const sliders = () => Object.fromEntries(names.filter((name) => !isButtonParameter(format[name])).map((name) => [name, current(name)]));
    const all = () => Object.fromEntries(names.map((name) => [name, current(name)]));

    return (
        <Wrap data-testid="simulator-panel">
            {names.length > 0 && (
                <Status role="status" $live={simulating}>
                    {simulating
                        ? `Sending simulated values to the digital twin · ${shared ? "everyone sees" : "only you see"} the results`
                        : "Showing the sensors' measurements"}
                </Status>
            )}
            <Body>
                {names.length === 0 && (
                    <Empty>
                        This digital twin has no simulator format.
                        {canEdit ? " Write its parameters with the Edit icon of this panel, or load them (.json or .yaml) with its Upload icon." : ""}
                    </Empty>
                )}
                {names.map((name) => {
                    const p = format[name];
                    const id = `simulator-panel-${name.replace(/[^A-Za-z0-9_-]/g, "_")}`;
                    if (isButtonParameter(p) && p.action) {
                        return (
                            <ButtonRow key={name}>
                                <ActionButton id={id} action={p.action} label={p.label ?? name} values={sliders()} />
                            </ButtonRow>
                        );
                    }
                    if (isButtonParameter(p)) {
                        return (
                            <ButtonRow key={name}>
                                <FormatButton
                                    id={id}
                                    disabled={!simulating || !onPress}
                                    title={simulating ? `Send ${name} = 1 once` : "Start the simulation to send it"}
                                    onPress={() => onPress?.(name)}
                                >
                                    {p.label ?? name}
                                </FormatButton>
                            </ButtonRow>
                        );
                    }
                    if (isListParameter(p)) {
                        return (
                            <SelectField
                                key={name}
                                id={id}
                                label={p.units ? `${p.label ?? name} (${p.units})` : (p.label ?? name)}
                                value={String(current(name))}
                                options={p.options}
                                onChange={(value) => onChange({ ...all(), [name]: value })}
                            />
                        );
                    }
                    return (
                        <SliderField
                            key={name}
                            id={id}
                            label={p.label ?? name}
                            unit={p.units}
                            value={Number(current(name))}
                            min={Number(p.minValue)}
                            max={Number(p.maxValue)}
                            step={Number(p.step)}
                            inset={false}
                            stepButtons
                            showRange
                            onChange={(value) => onChange({ ...all(), [name]: value })}
                        />
                    );
                })}
            </Body>
            {names.length > 0 && blocked && !simulating && <Blocked>{blocked}</Blocked>}
            {names.length > 0 && (
                <Footer>
                    <Button
                        type="button"
                        $primary={!simulating}
                        $danger={simulating}
                        disabled={!!blocked && !simulating}
                        onClick={onToggleSimulation}
                        title={
                            simulating
                                ? "Stop sending simulated values and read the sensors again"
                                : "Lock the reading of the sensors and send these values"
                        }
                    >
                        {simulating ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
                        {simulating ? "Stop simulation" : "Start simulation"}
                    </Button>
                    {onSharedChange && (
                        <Who role="group" aria-label="Who sees the results of the simulation">
                            <button type="button" aria-pressed={!shared} title="Each person simulates by itself and sees its own results" onClick={() => onSharedChange(false)}>
                                <User aria-hidden="true" />
                                Only me
                            </button>
                            <button type="button" aria-pressed={shared} title="You move the simulator and everybody who looks at the slide sees it" onClick={() => onSharedChange(true)}>
                                <Users aria-hidden="true" />
                                Everyone
                            </button>
                        </Who>
                    )}
                    <Spacer />
                    <IconOnly
                        type="button"
                        aria-label="Reset to default values"
                        title="Reset to default values"
                        onClick={() => onChange(defaultSimulatorValues(format))}
                    >
                        <RotateCcw aria-hidden="true" />
                    </IconOnly>
                    <IconOnly
                        type="button"
                        aria-label="Get last measurements"
                        title="Get the last measurements of the sensors"
                        onClick={onGetLastMeasurements}
                    >
                        <RefreshCw aria-hidden="true" />
                    </IconOnly>
                </Footer>
            )}
        </Wrap>
    );
};

export default SimulatorPanel;

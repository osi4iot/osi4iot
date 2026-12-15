// The bar that plays an animation of FEM results over the 3D model (femAnimation.ts): play and pause, the instant,
// the speed and the loop. Each frame gives the coefficients of the modes, which onFrame applies to every mesh. The AI
// agent plays it too (uiOpts.femAnimation, Utils/viewerCommands.ts), and is told what it shows.
import { FC, useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { Pause, Play, Repeat } from "lucide-react";
import { FemAnimation, femAnimationAdvance, femAnimationFrame, femAnimationLabel, femAnimationRest } from "./femAnimation";
import { AnimationCommand, setAnimationStatus, subscribeAnimationCommands, takePendingAnimationCommand } from "../Utils/viewerCommands";

// the viewer redraws the meshes with each frame: at most this many a second
const FRAMES_PER_SECOND = 24;
export const SPEEDS = [0.25, 0.5, 1, 2, 4];
// the speed of the bar nearest to the one asked
export const nearestSpeed = (speed: number) => SPEEDS.reduce((best, s) => (Math.abs(Math.log(s / speed)) < Math.abs(Math.log(best / speed)) ? s : best), 1);

const Bar = styled.div`
    position: absolute;
    left: 50%;
    bottom: 58px;
    transform: translateX(-50%);
    width: min(560px, calc(100% - 24px));
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background-color: rgba(20, 22, 26, 0.88);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    color: #e6e8eb;
    font-size: 12px;
    z-index: 900;

    button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        flex: none;
        padding: 0;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 7px;
        background: transparent;
        color: #c7cbd1;
        cursor: pointer;

        &:hover {
            background-color: rgba(255, 255, 255, 0.06);
            color: #ffffff;
        }

        &[aria-pressed="true"] {
            color: #3d82f0;
            border-color: #3d82f0;
        }

        &:focus-visible {
            outline: 2px solid #3d82f0;
            outline-offset: 2px;
        }

        svg {
            width: 15px;
            height: 15px;
        }
    }

    input[type="range"] {
        flex: 1;
        min-width: 60px;
        accent-color: #3d82f0;
    }

    select {
        height: 28px;
        flex: none;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 7px;
        background: #1b1e23;
        color: #c7cbd1;
        font-size: 12px;
    }
`;

const Instant = styled.span`
    min-width: 92px;
    text-align: right;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
`;

const Detail = styled.span`
    flex: 1 0 100%;
    color: #aab0b8;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
`;
const Notice = styled(Detail)`
    color: #f0b429;
`;

interface Props {
    animation: FemAnimation;
    // why the last values of the variables that the pipeline sent are not shown
    notice?: string;
    // another variable, for the animations along one of several
    onVariable?: (name: string) => void;
    // the coefficients of the modes of the frame shown, and its instant
    onFrame: (coefs: number[], time: number) => void;
}

const FemAnimationBar: FC<Props> = ({ animation, notice, onFrame, onVariable }) => {
    const start = animation.times[0];
    const end = animation.times[animation.times.length - 1];
    // before playing, the last instant (what the file shows; in a mode, its largest)
    const [time, setTime] = useState(femAnimationRest(animation));
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState(1);
    const [loop, setLoop] = useState(animation.loop);
    const timeRef = useRef(time);
    const onFrameRef = useRef(onFrame);
    onFrameRef.current = onFrame;

    // another animation: from its start, stopped
    useEffect(() => {
        const first = animation.autoplay ? animation.times[0] : femAnimationRest(animation);
        timeRef.current = first;
        setTime(first);
        setPlaying(animation.autoplay === true);
        setLoop(animation.loop);
    }, [animation]);

    const show = (t: number) => {
        timeRef.current = t;
        setTime(t);
        onFrameRef.current(femAnimationFrame(animation, t), t);
    };

    useEffect(() => {
        if (!playing) return;
        let last = performance.now();
        let drawn = 0;
        let id = 0;
        const tick = (now: number) => {
            const seconds = (now - last) / 1000;
            if (now - drawn >= 1000 / FRAMES_PER_SECOND) {
                last = now;
                drawn = now;
                const next = femAnimationAdvance(animation, timeRef.current, seconds, speed, loop);
                show(next.time);
                if (next.ended) {
                    setPlaying(false);
                    return;
                }
            }
            id = requestAnimationFrame(tick);
        };
        id = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playing, speed, loop, animation]);

    const play = () => {
        // at the end of an animation without loop: again from the start
        if (!playing && !loop && timeRef.current >= end) show(start);
        setPlaying(!playing);
    };

    // the commands of the AI agent
    const command = (c: AnimationCommand) => {
        if (c.speed !== undefined) setSpeed(nearestSpeed(c.speed));
        if (c.loop !== undefined) setLoop(c.loop);
        if (c.time !== undefined) show(Math.min(end, Math.max(start, c.time)));
        if (c.action === "stop") {
            setPlaying(false);
            show(start);
        } else if (c.action === "pause") setPlaying(false);
        else if (c.action === "play") {
            const looping = c.loop ?? loop;
            if (c.time === undefined && !looping && timeRef.current >= end) show(start);
            setPlaying(true);
        }
    };
    const commandRef = useRef(command);
    commandRef.current = command;
    useEffect(() => subscribeAnimationCommands((c) => commandRef.current(c)), []);
    // one that came before this animation (the agent went to its slide)
    useEffect(() => {
        const c = takePendingAnimationCommand();
        if (c) commandRef.current(c);
    }, [animation]);
    const detail = useMemo(() => animation.detailAt?.(Math.min(end, Math.max(start, time))) ?? "", [animation, time, start, end]);
    // what it shows, for the agent
    useEffect(() => {
        setAnimationStatus({ kind: animation.kind, playing, instant: [femAnimationLabel(animation, time), detail && `with ${detail}`].filter(Boolean).join(", "), time, start, end, speed, loop });
    }, [animation, playing, time, start, end, speed, loop, detail]);
    useEffect(() => () => setAnimationStatus(null), []);

    // (a case is not mixed with the next)
    const step = animation.kind === "cases" ? 1 : (end - start) / Math.max(1, (animation.times.length - 1) * 10);
    return (
        <Bar role="group" aria-label="FEM animation">
            <button type="button" onClick={play} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"}>
                {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            </button>
            {animation.variables && animation.variables.length > 1 && (
                <select aria-label="Variable" title="Variable" value={animation.variable} onChange={(e) => onVariable?.(e.target.value)}>
                    {animation.variables.map((v) => (
                        <option key={v.name} value={v.name}>
                            {v.label}
                        </option>
                    ))}
                </select>
            )}
            <input
                type="range"
                aria-label={animation.variable ?? "Instant"}
                min={start}
                max={end}
                step={step}
                value={time}
                onChange={(e) => show(Number(e.target.value))}
            />
            <Instant aria-live="off">{femAnimationLabel(animation, time)}</Instant>
            <select aria-label="Speed" title="Speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                {SPEEDS.map((s) => (
                    <option key={s} value={s}>
                        {s}×
                    </option>
                ))}
            </select>
            <button type="button" aria-label="Loop" title="Loop" aria-pressed={loop} onClick={() => setLoop(!loop)}>
                <Repeat aria-hidden="true" />
            </button>
            {detail && <Detail>{animation.variables?.length === 1 && `${animation.variables[0].label} · `}{detail}</Detail>}
            {notice && <Notice role="status">{notice}</Notice>}
        </Bar>
    );
};

export default FemAnimationBar;

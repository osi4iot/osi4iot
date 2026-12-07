// What keeps the Viewer's renders from feeding themselves. The FEM objects (FemSimulationObjects.tsx) are memoised
// and draw again when their props change, and drawing sets the minimums and maximums of the legend in the Viewer's
// state: a prop that is a new object at each render, or a state that is new although nothing changed, would draw
// them and render the Viewer again without end (the page froze going back to a frame whose results were not read).
import type { SetStateAction } from "react";

// the general info of the FEM results when there are none: always the same object
export const NO_FEM_INFO: Record<string, any> = Object.freeze({}) as Record<string, any>;

export const resolveSetStateAction = <T,>(action: SetStateAction<T>, prevValue: T): T =>
    typeof action === "function" ? (action as (prev: T) => T)(prevValue) : action;

// the state with one field changed by `action`; the same state when that field does not change, so that React
// renders nothing
export const withField = <S extends object, K extends keyof S>(prev: S, key: K, action: SetStateAction<S[K]>): S => {
    const next = resolveSetStateAction(action, prev[key]);
    return Object.is(next, prev[key]) ? prev : { ...prev, [key]: next };
};

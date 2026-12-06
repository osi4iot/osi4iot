// The presenter mode of a slide's canvas (its button by the laser's; off by default, not saved): for a presenter's
// clicker with an air mouse (left and right buttons, no middle one) and a few keys. With it on:
//  - the left button rotates the 3D model and the 3D charts of the panels (surfaces, 3D points and lines), the right
//    one zooms (or pans: a key of the clicker switches it);
//  - a double click with the left button goes back to the model's first view;
//  - the "black screen" key of the clicker (B or .) turns the laser on and off, as K does;
//  - F5 (start the slideshow) puts the slide in full screen instead of reloading the page;
//  - Tab (the hyperlink key of some clickers) switches the right button between zoom and pan;
//  - any other key is named in a short notice, to know what each key of a clicker sends.
// With it off everything is as without it.
import * as THREE from "three";
import { create } from "zustand";
import { MOUSE_BUTTONS } from "../../Utils/constants";

// Presenter mode as the panels see it (the 3D charts): set by the viewer while a canvas is presented with it on
export const usePresenterMouse = create<{ on: boolean; pan: boolean }>(() => ({ on: false, pan: false }));

// The mouse buttons of a 3D chart (ECharts GL's viewControl): without presenter mode as the 3D model, the middle
// button turns it and the left one moves it; with it the left one turns it, and the right one moves it or (the
// chart's own handler) zooms
export const chartMouseButtons = (presenter: boolean, rightPans: boolean) =>
    !presenter
        ? { rotateMouseButton: "middle", panMouseButton: "left" }
        : { rotateMouseButton: "left", panMouseButton: rightPans ? "right" : "middle" };

// The distance of a 3D chart's camera after a drag of dy pixels down with the zoom button (down: nearer)
export const chartZoomDistance = (distance: number, dy: number) => Math.min(400, Math.max(40, distance * Math.exp(-dy / 200)));

export type PresenterKeyAction = "laser" | "fullscreen" | "rightButton";

// the keys the presentation already uses (its steps, leaving the full screen) and those that only modify others
const KNOWN_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Escape", "k", "K", "Shift", "Control", "Alt", "Meta", "AltGraph"]);

// What a key does in presenter mode: an action, "unknown" (named in a notice) or null (the presentation's own)
export const presenterKeyAction = (key: string): PresenterKeyAction | "unknown" | null => {
    if (key === "b" || key === "B" || key === ".") return "laser";
    if (key === "F5") return "fullscreen";
    if (key === "Tab") return "rightButton";
    return KNOWN_KEYS.has(key) ? null : "unknown";
};

// The name of a key in its notice, with its modifiers ("Ctrl+L", "Space")
export const keyName = (e: { key: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean }) => {
    const key = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.metaKey && "Meta", e.shiftKey && e.key.length > 1 && "Shift"].filter(Boolean);
    return [...mods, key].join("+");
};

const PRESENTER_ZOOM = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.DOLLY };
const PRESENTER_PAN = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };

// The buttons of the 3D model's orbit controls (the same objects each time: a new one would set them again)
export const orbitMouseButtons = (presenter: boolean, rightPans: boolean) => (!presenter ? MOUSE_BUTTONS : rightPans ? PRESENTER_PAN : PRESENTER_ZOOM);

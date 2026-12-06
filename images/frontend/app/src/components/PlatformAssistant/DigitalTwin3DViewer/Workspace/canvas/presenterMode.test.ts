import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { MOUSE_BUTTONS } from "../../Utils/constants";
import { chartMouseButtons, chartZoomDistance, keyName, orbitMouseButtons, presenterKeyAction } from "./presenterMode";

describe("Presenter mode", () => {
    it("turns the keys of a clicker into actions", () => {
        expect(presenterKeyAction("b")).toBe("laser");
        expect(presenterKeyAction("B")).toBe("laser");
        expect(presenterKeyAction(".")).toBe("laser");
        expect(presenterKeyAction("F5")).toBe("fullscreen");
        expect(presenterKeyAction("Tab")).toBe("rightButton");
        // the presentation's own keys
        for (const key of ["PageDown", "PageUp", "ArrowLeft", "ArrowRight", "Escape", "k", "Shift"]) expect(presenterKeyAction(key)).toBeNull();
        expect(presenterKeyAction("F11")).toBe("unknown");
        expect(presenterKeyAction(" ")).toBe("unknown");
    });

    it("names a key with its modifiers", () => {
        expect(keyName({ key: "l", ctrlKey: true })).toBe("Ctrl+L");
        expect(keyName({ key: " " })).toBe("Space");
        expect(keyName({ key: "F5", shiftKey: true })).toBe("Shift+F5");
        // a printable key already says its shift
        expect(keyName({ key: "?", shiftKey: true })).toBe("?");
    });

    it("gives the orbit controls their buttons", () => {
        expect(orbitMouseButtons(false, true)).toBe(MOUSE_BUTTONS);
        expect(orbitMouseButtons(true, false)).toMatchObject({ LEFT: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.DOLLY });
        expect(orbitMouseButtons(true, true)).toMatchObject({ LEFT: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN });
        // the same object each time
        expect(orbitMouseButtons(true, true)).toBe(orbitMouseButtons(true, true));
    });
});

describe("presenter mode on the 3D charts", () => {
    it("turns them with the left button, as a clicker has no middle one", () => {
        expect(chartMouseButtons(false, false)).toEqual({ rotateMouseButton: "middle", panMouseButton: "left" });
        expect(chartMouseButtons(true, false).rotateMouseButton).toBe("left");
        expect(chartMouseButtons(true, true)).toEqual({ rotateMouseButton: "left", panMouseButton: "right" });
    });

    it("zooms in dragging down, within the camera's limits", () => {
        expect(chartZoomDistance(210, 50)).toBeLessThan(210);
        expect(chartZoomDistance(210, -50)).toBeGreaterThan(210);
        expect(chartZoomDistance(50, 5000)).toBe(40);
        expect(chartZoomDistance(300, -5000)).toBe(400);
    });
});

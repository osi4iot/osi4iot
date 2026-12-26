import { describe, expect, it } from "vitest";
import { DEFAULT_ICON, libraryIcons } from "../components/PlatformAssistant/GroupAdminOptions/iconLibrary";
import { colouredPicture, iconName } from "../components/PlatformAssistant/DigitalTwin3DViewer/Workspace/map/fleetIcons";
import { PLATE, iconImage, iconLook, iconMarker, isMadeMarker } from "./iconColors";
import { generateAssetMarker } from "./generateAssetMarker";
import { cleanSvgString, generateAssetTypeMarker } from "./generateAssetTypeMarker";

const icon = (inside: string, root = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"${root}>${inside}</svg>`;
const text = (url: string) => decodeURIComponent(url);
const TWO = icon('<path style="fill:#4a6fa5;stroke:none" d="M0 0h9v9z"/><path fill="#c97b4a" d="M9 9h9v9z"/>');

describe("the colours of an icon", () => {
    it("knows which ones have colours of their own", () => {
        const own = (inside: string, root = "") => iconLook(icon(inside, root)).own;
        expect(iconLook(TWO).own).toBe(true);
        // written in any way
        expect(own('<style>.a{fill:#345;} .b{fill:rgb(200, 80, 10)}</style><path class="a" d="M0 0"/><path class="b" d="M0 0"/>')).toBe(true);
        expect(own('<defs><linearGradient id="g"><stop stop-color="#f00"/></linearGradient></defs><path fill="url(#g)" d="M0 0"/>')).toBe(true);
        expect(own('<g fill="#a33"><path d="M0 0"/></g>')).toBe(true);
        expect(own('<path d="M0 0"/><path fill="#fff" d="M0 0"/>')).toBe(true);
        expect(own('<path d="M0 0" stroke="teal"/>')).toBe(true);
        // of one: without any, black however it is said, a grey
        expect(own('<path d="M0 0"/>')).toBe(false);
        expect(own('<path fill="#000" d="M0 0"/><path style="fill:black" d="M0 0"/><path fill="rgb(0,0,0)" d="M0 0"/><path d="M0 0"/>')).toBe(false);
        expect(own('<path fill="#444446" d="M0 0"/>')).toBe(false);
        expect(own('<path stroke="currentColor" d="M0 0"/>', ' fill="none"')).toBe(false);
        // what is not drawn does not count
        expect(own('<defs><path fill="#f00" d="M0 0"/></defs><rect fill="none" width="24" height="24"/><path d="M0 0"/>')).toBe(false);
        // what the platform's icons cut out
        expect(own('<path d="M0 0"/><circle class="hollow" r="3" style="fill:#ffffff"/>')).toBe(false);
        expect(iconLook("nothing").own).toBe(false);
    });

    it("leaves those of the library as they were", () => {
        for (const { name, svg } of [...libraryIcons("asset"), DEFAULT_ICON.sensor]) expect(iconLook(svg), name).toEqual({ own: false, written: false, svg });
    });

    it("gives the colour of the page to an icon of one colour, also when it says which one", () => {
        const black = text(iconImage(icon('<path style="stroke:none;fill:#000000" d="M0 0"/>'), "#123456"));
        expect(black).not.toContain("#000000");
        expect(black).toContain("fill:currentColor");
        expect(black).toContain('color="#123456"');
        // drawn by its lines: it is not filled
        const lines = text(iconImage(icon('<path stroke="#000" d="M0 0"/>', ' fill="none"'), "#123456"));
        expect(lines).toContain('fill="none"');
        expect(lines).toContain('stroke="currentColor"');
    });

    it("keeps the colours of its own over a plate, or without it", () => {
        const over = text(iconImage(TWO, "#123456"));
        for (const color of ["#4a6fa5", "#c97b4a", PLATE]) expect(over).toContain(color);
        expect(over).not.toContain("#123456");
        expect(text(iconImage(TWO, "#123456", false))).not.toContain(PLATE);
    });

    it("makes the marker with the state in the pin", () => {
        const stored = generateAssetTypeMarker(TWO);
        expect(isMadeMarker(stored)).toBe(true);
        const alerting = text(generateAssetMarker("alerting", stored, TWO));
        for (const color of ["#FF4040", "#4a6fa5", "#c97b4a", PLATE]) expect(alerting).toContain(color);
        // an icon with the blue of the pin keeps it
        const blue = icon('<path fill="#2a81cb" d="M0 0"/>');
        expect(text(generateAssetMarker("alerting", iconMarker(blue, "#2a81cb"), blue))).toContain('fill="#2a81cb"');
        // a marker of its own, or that of an icon without colours, is the stored one
        expect(text(generateAssetMarker("alerting", icon('<path fill="#2a81cb"/>'), TWO))).toBe(`data:image/svg+xml,${icon('<path fill="#FF4040"/>')}`);
        const plain = generateAssetTypeMarker(DEFAULT_ICON.asset.svg);
        expect(text(generateAssetMarker("ok", plain, DEFAULT_ICON.asset.svg))).toBe(`data:image/svg+xml,${plain.replace(/#2a81cb/g, "#2A81CB")}`);
    });

    it("keeps the colours of the file of a template, and its frame", () => {
        const clean = cleanSvgString('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"><path style="fill:#4a6fa5" d="M0 0"/></svg>');
        expect(clean).toContain("fill:#4a6fa5");
        expect(clean).toContain('viewBox="0 0 48 32"');
        expect(clean).not.toContain("width=");
    });

    it("does not paint it with the colour of the folder on the Map panel", () => {
        class Picture {
            constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
        }
        const before = globalThis.ImageData;
        globalThis.ImageData = Picture as unknown as typeof ImageData;
        const picture = new ImageData(new Uint8ClampedArray([1, 2, 3, 255]), 1, 1);
        const [own, one] = [iconName(TWO), iconName(DEFAULT_ICON.asset.svg)];
        const shapes = new Map([own, one].map((name) => [name, picture]));
        expect([...colouredPicture(`${own}|#ff0000`, shapes)!.data]).toEqual([1, 2, 3, 255]);
        expect([...colouredPicture(`${one}|#ff0000`, shapes)!.data]).toEqual([255, 0, 0, 255]);
        globalThis.ImageData = before;
    });
});

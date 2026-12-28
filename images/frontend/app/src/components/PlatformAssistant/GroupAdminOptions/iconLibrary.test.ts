import { describe, expect, it } from "vitest";
import { iconOfSource, sensorSourcesOf } from "./sensorSources";
import { DEFAULT_ICON, iconFileProblem, iconImage, libraryIcons, ownIcons } from "./iconLibrary";

describe("the icon library", () => {
    it("gives icons drawn by their fill, with a name and without repeating them", () => {
        for (const use of ["asset", "sensor"] as const) {
            const icons = libraryIcons(use);
            expect(icons.length).toBeGreaterThan(150);
            expect(new Set(icons.map((i) => i.name)).size).toBe(icons.length);
            for (const { name, svg } of icons) {
                expect(iconFileProblem(svg), name).toBeNull();
                expect(svg, name).toMatch(/<(path|circle|rect|ellipse|polygon|g)[ >]/);
                expect(svg, name).not.toMatch(/undefined|\[object|currentColor/);
            }
            // each icon once, also those of the platform, which are in the same library
            expect(new Set(icons.map((i) => i.svg)).size).toBe(icons.length);
        }
        expect(libraryIcons("sensor")[0].svg).toBe(DEFAULT_ICON.sensor.svg);
        expect(libraryIcons("asset").map((i) => i.name)).toEqual(expect.arrayContaining(["Local shipping", "Truck", "Temperature"]));
        for (const source of [...sensorSourcesOf("dev2dtm"), ...sensorSourcesOf("dev2pdb_wt")]) expect(iconOfSource(source), source.type).toBeDefined();
        expect(sensorSourcesOf("dev2pdb").map((s) => s.type)).toEqual(["Geolocation", "Photo camera", "Video camera"]);
    });

    it("adds those of the organization, one of each", () => {
        const own = '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>';
        expect(ownIcons([{ name: "Taxi", svg: own }, { name: "Taxi 01", svg: own }, { name: "Box", svg: DEFAULT_ICON.asset.svg }, { name: "None", svg: "" }])).toEqual([
            { name: "Taxi", svg: own },
        ]);
    });

    it("refuses what is not an SVG and shows an icon as an image", () => {
        expect(iconFileProblem("hello")).toMatch(/not an SVG/);
        expect(iconFileProblem("<html></html>")).toMatch(/not an SVG/);
        const url = decodeURIComponent(iconImage('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"><path d="M0 0"/></svg>', "#123456"));
        expect(url).toContain('viewBox="0 0 48 32"');
        expect(url).toContain('fill="#123456"');
        expect(decodeURIComponent(iconImage('<svg viewBox="0 0 9 9"><path d="M0 0"/></svg>'))).toContain('xmlns="http://www.w3.org/2000/svg"');
        expect(iconImage("nothing")).toBe("");
    });
});

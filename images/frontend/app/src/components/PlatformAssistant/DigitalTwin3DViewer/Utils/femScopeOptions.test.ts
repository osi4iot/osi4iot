import { describe, expect, it } from "vitest";
import type { ViewerOptions } from "../Types/types";
import { DEFAULT_VIEWER_OPTIONS } from "./constants";
import { defaultFemOptions, type FemScopeOptions, switchFemScope } from "./femScopeOptions";

describe("the FEM settings of each 3D model", () => {
    it("are kept when another model is shown, and come back with it", () => {
        const kept = new Map<string, FemScopeOptions>();
        let opts: ViewerOptions = {
            ...(DEFAULT_VIEWER_OPTIONS as unknown as ViewerOptions),
            femSimulationResult: "Bending_Moment_Z",
            showFemLoads: true,
            femSimulationObjectsVisibilityState: { fem_mesh: { hide: true } } as any,
            cameraFov: 30,
        };
        // to the plate: its own (the defaults), and the rest of the options as they were
        opts = switchFemScope(opts, "beam", "plate", kept);
        expect(opts.femSimulationResult).toBe(defaultFemOptions().femSimulationResult);
        expect(opts.showFemLoads).toBeUndefined();
        expect(opts.femSimulationObjectsVisibilityState).toEqual({});
        expect(opts.cameraFov).toBe(30);
        opts = { ...opts, femSimulationResult: "Shell_Mx" };
        // back to the beam: its own, and the plate keeps its own
        opts = switchFemScope(opts, "plate", "beam", kept);
        expect(opts.femSimulationResult).toBe("Bending_Moment_Z");
        expect(opts.showFemLoads).toBe(true);
        expect(opts.femSimulationObjectsVisibilityState).toEqual({ fem_mesh: { hide: true } });
        expect(switchFemScope(opts, "beam", "plate", kept).femSimulationResult).toBe("Shell_Mx");
    });
});

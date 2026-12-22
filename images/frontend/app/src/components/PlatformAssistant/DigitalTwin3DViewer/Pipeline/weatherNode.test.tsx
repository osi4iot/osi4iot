import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { SignalNodeSettings } from "./SignalNodesSettings";
import { SIGNAL_DEFAULT_SETTINGS, isSignalNode, signalProblems, weatherProblems } from "./signalNodes";
import { NODE_HELP } from "./nodeHelp";

describe("Weather node", () => {
    it("is a signal node with valid defaults and help", () => {
        expect(isSignalNode("Weather")).toBe(true);
        expect(signalProblems("Weather", SIGNAL_DEFAULT_SETTINGS.Weather)).toEqual([]);
        expect(NODE_HELP.Weather.description).toMatch(/Open-Meteo/);
    });

    it("checks its settings like pipelines", () => {
        expect(weatherProblems({ variables: [] })[0]).toMatch(/at least one variable/);
        expect(weatherProblems({ variables: ["temperature_2m"], center: "point" })[0]).toMatch(/longitude and latitude/);
        expect(weatherProblems({ variables: ["temperature_2m"], cells: 30 })[0]).toMatch(/1 to 20/);
        expect(weatherProblems({ variables: ["temperature_2m"], everyMinutes: 5 })[0]).toMatch(/15 minutes/);
        // the stations do not give the clouds, but do the pressure at the station
        expect(weatherProblems({ source: "aemet-observation", variables: ["cloud_cover"] })[0]).toMatch(/source gives/);
        expect(weatherProblems({ source: "aemet-observation", variables: ["pressure", "wind_10m"] })).toEqual([]);
        expect(weatherProblems({ source: "open-meteo", variables: ["pressure"] })[0]).toMatch(/source gives/);
        // the warnings take no variables, but an area
        expect(weatherProblems({ source: "aemet-warnings", variables: [], area: "77" })).toEqual([]);
        expect(weatherProblems({ source: "aemet-warnings", area: "99" })[0]).toMatch(/area/);
        // the open data of ECMWF: not the probability of precipitation, and to 360 hours
        expect(weatherProblems({ source: "ecmwf-opendata", variables: ["temperature_2m", "wind_100m"] })).toEqual([]);
        expect(weatherProblems({ source: "ecmwf-opendata", variables: ["precipitation_probability"] })[0]).toMatch(/source gives/);
        expect(weatherProblems({ source: "ecmwf-opendata", variables: ["temperature_2m"], hours: 384 })[0]).toMatch(/360 hours/);
        // ERA5: both dates or none, at most 31 days
        expect(weatherProblems({ source: "era5", variables: ["temperature_2m"] })).toEqual([]);
        expect(weatherProblems({ source: "era5", variables: ["temperature_2m"], from: "2024-10-28", to: "2024-10-31", stepHours: 3 })).toEqual([]);
        expect(weatherProblems({ source: "era5", variables: ["temperature_2m"], from: "2024-10-28" })[0]).toMatch(/both/);
        expect(weatherProblems({ source: "era5", variables: ["temperature_2m"], from: "2024-01-01", to: "2024-03-01" })[0]).toMatch(/31 days/);
        expect(weatherProblems({ source: "era5", variables: ["temperature_2m"], stepHours: 5 })[0]).toMatch(/step/);
        expect(weatherProblems({ source: "era5", variables: ["apparent_temperature"] })[0]).toMatch(/source gives/);
    });

    it("shows the settings of each source and keeps the variables it gives", () => {
        const Harness = () => {
            const [s, setS] = useState<Record<string, any>>({ ...SIGNAL_DEFAULT_SETTINGS.Weather, variables: ["temperature_2m", "cloud_cover", "wind_10m"] });
            return (
                <>
                    <SignalNodeSettings type="Weather" formData={s} onChange={(k, v) => setS((p) => ({ ...p, [k]: v }))} topicRefs={[]} />
                    <span data-testid="variables">{(s.variables as string[]).join(",")}</span>
                </>
            );
        };
        render(<Harness />);
        expect(screen.getByLabelText("Model")).toBeTruthy();
        expect(screen.queryByLabelText("Area")).toBeNull();
        fireEvent.change(screen.getByLabelText("Source"), { target: { value: "aemet-observation" } });
        expect(screen.getByTestId("variables").textContent).toBe("temperature_2m,wind_10m");
        expect(screen.queryByLabelText("Model")).toBeNull();
        expect(screen.getByLabelText("Pressure at the station (hPa)")).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Source"), { target: { value: "aemet-warnings" } });
        expect(screen.getByLabelText("Area")).toBeTruthy();
        expect(screen.queryByLabelText("Slide")).toBeNull();
        expect(screen.getByText(/payload.levelNumber/)).toBeTruthy();
    });
});

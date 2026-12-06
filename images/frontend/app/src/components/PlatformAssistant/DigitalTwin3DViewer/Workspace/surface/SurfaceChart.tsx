// The 3D chart of a Data chart (a surface, 3D points or lines): ECharts with ECharts GL (WebGL). It is a module of
// its own, loaded only when one is shown (React.lazy): ECharts GL is large and the other twins do not need it.
//
// It keeps the view the user has turned and zoomed: only the first options say where the camera is. In presenter mode
// (presenterMode.ts) the left button turns it and the right one zooms or moves it: a clicker has no middle button.
import { FC, MouseEvent, useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { LegendComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
// only the surface, the 3D points and lines and their 3D grid (echarts-gl/charts would bring all the charts of
// ECharts GL)
import { install as SurfaceSeries } from "echarts-gl/lib/chart/surface/install";
import { install as Scatter3DSeries } from "echarts-gl/lib/chart/scatter3D/install";
import { install as Line3DSeries } from "echarts-gl/lib/chart/line3D/install";
import { install as Grid3DComponent } from "echarts-gl/lib/component/grid3D/install";

import { chartMouseButtons, chartZoomDistance, usePresenterMouse } from "../canvas/presenterMode";

echarts.use([SurfaceSeries, Scatter3DSeries, Line3DSeries, Grid3DComponent, VisualMapComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

export interface SurfaceChartProps {
    option: Record<string, unknown>;
    label: string;
}

const withoutCamera = (option: Record<string, unknown>) => {
    const grid3D = option.grid3D as Record<string, unknown> | undefined;
    if (!grid3D) return option;
    const { viewControl: _camera, ...rest } = grid3D;
    return { ...option, grid3D: rest };
};

const SurfaceChart: FC<SurfaceChartProps> = ({ option, label }) => {
    const ref = useRef<HTMLDivElement>(null);
    const chartRef = useRef<echarts.ECharts | null>(null);
    const firstRef = useRef(true);
    const [failed, setFailed] = useState(false);
    const presenter = usePresenterMouse((s) => s.on);
    const rightPans = usePresenterMouse((s) => s.pan);
    // the right button's drag that zooms: where it was
    const zoomFrom = useRef<number | null>(null);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        let chart: echarts.ECharts | null = null;
        try {
            chart = echarts.init(el, undefined, { renderer: "canvas" });
        } catch {
            setFailed(true);
            return;
        }
        chartRef.current = chart;
        firstRef.current = true;
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => chart?.resize()) : null;
        observer?.observe(el);
        return () => {
            observer?.disconnect();
            chart?.dispose();
            chartRef.current = null;
        };
    }, []);

    useEffect(() => {
        const chart = chartRef.current;
        if (!chart) return;
        try {
            chart.setOption(firstRef.current ? option : withoutCamera(option), { lazyUpdate: true });
            firstRef.current = false;
        } catch {
            // no WebGL in this browser
            setFailed(true);
        }
    }, [option]);

    // the buttons of presenter mode (only those: the camera stays where it is)
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart || !option.grid3D) return;
        try {
            chart.setOption({ grid3D: { viewControl: chartMouseButtons(presenter, rightPans) } }, { lazyUpdate: true });
        } catch {
            // no WebGL: already told
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the first options already have the buttons without it
    }, [presenter, rightPans]);

    const zooms = presenter && !rightPans;
    const onMouseDown = (e: MouseEvent) => {
        if (zooms && e.button === 2) zoomFrom.current = e.clientY;
    };
    const onMouseMove = (e: MouseEvent) => {
        const chart = chartRef.current;
        if (zoomFrom.current === null || !chart) return;
        if (!(e.buttons & 2)) {
            zoomFrom.current = null;
            return;
        }
        const dy = e.clientY - zoomFrom.current;
        zoomFrom.current = e.clientY;
        const grid = (chart.getOption().grid3D as { viewControl?: { distance?: number } }[] | undefined)?.[0];
        const distance = grid?.viewControl?.distance ?? 210;
        chart.setOption({ grid3D: { viewControl: { distance: chartZoomDistance(distance, dy), animation: false } } }, { lazyUpdate: true });
    };
    const onMouseUp = () => {
        zoomFrom.current = null;
    };

    return failed ? (
        <p role="alert" style={{ margin: 12, color: "#d6a35c", fontSize: 13 }}>
            This browser cannot draw 3D surfaces (WebGL is not available).
        </p>
    ) : (
        <div
            ref={ref}
            role="img"
            aria-label={label}
            style={{ position: "absolute", inset: 0 }}
            onMouseDown={onMouseDown}
            onMouseMove={onMouseMove}
            onMouseUp={onMouseUp}
            onContextMenu={presenter ? (e) => e.preventDefault() : undefined}
        />
    );
};

export default SurfaceChart;

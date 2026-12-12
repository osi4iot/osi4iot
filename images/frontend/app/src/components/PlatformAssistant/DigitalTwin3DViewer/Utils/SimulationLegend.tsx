import React, { FC, useEffect, useRef, useState } from 'react'
import styled from 'styled-components';
import { IResultRenderInfo } from '../Main/Model';

interface SimulationLegendProps {
    resultRenderInfo: IResultRenderInfo;
    canvasContainerRef: any;
    // the FEM model it is of, when the slide has several
    title?: string;
}

interface SimulationLegendContainerProps {
    containerHeight: number;
}

const SimulationLegendContainer = styled.div<SimulationLegendContainerProps>`
    background-color: #212121;
    overflow: hidden;
`;

const SimulationLegendDiv = styled.div`
  border-radius: 15px;
  background-color: #212121;
  border: 1px solid #141619;
  overflow: hidden;
  position: absolute;
  top: 50%;
  transform-origin: left center;
  left: 20px;
  z-index: 900;
`;

// The legend is drawn 360 px high: in a lower panel it is made smaller, so that it leaves room for the bar of the
// animation and the minimum and maximum, at the bottom of the panel
const LEGEND_HEIGHT = 360;
const ROOM_BELOW = 170;
const MIN_SCALE = 0.35;
export const legendScale = (panelHeight: number): number =>
    panelHeight > 0 ? Math.min(1, Math.max(MIN_SCALE, (panelHeight - ROOM_BELOW) / LEGEND_HEIGHT)) : 1;

const LegendTitle = styled.div`
    text-align: center;
    color: #e0e0e0;
    font-size: 0.75rem;
    font-weight: 600;
    padding-top: 6px;
`;

const SimulationLegend: FC<SimulationLegendProps> = ({
    resultRenderInfo,
    canvasContainerRef,
    title,
}) => {
    const mountRef = useRef(null);
    const [scale, setScale] = useState(1);

    // the panel it is drawn over (the element it is placed in)
    useEffect(() => {
        const element = (mountRef.current as HTMLElement | null)?.offsetParent as HTMLElement | null | undefined;
        if (!element) return;
        const measure = () => setScale(legendScale(element.getBoundingClientRect().height));
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    
    useEffect(() => {
        if (resultRenderInfo === undefined) return;
        
        const currentRef = mountRef.current as any;
        const legendRenderer = resultRenderInfo.legendRenderer;
        const legendCamera = resultRenderInfo.legendCamera;
        const legendScene = resultRenderInfo.legendScene;
        if (currentRef) {
            currentRef.appendChild(legendRenderer.domElement);
        }

        let frame = 0;
        const animate = function () {
            frame = requestAnimationFrame(animate);
            legendRenderer.render(legendScene, legendCamera);
        };

        animate();

        return () => {
            cancelAnimationFrame(frame);
            resultRenderInfo.dispose?.();
            currentRef.removeChild(legendRenderer.domElement);
        }

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [resultRenderInfo])

    return (
        <SimulationLegendContainer containerHeight={canvasContainerRef.current.getBoundingClientRect().height} >
            <SimulationLegendDiv ref={mountRef} style={{ transform: `translateY(-50%) scale(${scale})` }}>{title && <LegendTitle>{title}</LegendTitle>}</SimulationLegendDiv>
        </SimulationLegendContainer >
    )

};


export default SimulationLegend;
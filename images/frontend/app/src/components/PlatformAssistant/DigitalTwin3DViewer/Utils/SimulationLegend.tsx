import React, { FC, useEffect, useRef } from 'react'
import styled from 'styled-components';
import { IResultRenderInfo } from '../Main/Model';

interface SimulationLegendProps {
    resultRenderInfo: IResultRenderInfo;
    canvasContainerRef: any;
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
  transform: translateY(-50%);
  left: 20px;
  z-index: 900;
`;

const SimulationLegend: FC<SimulationLegendProps> = ({
    resultRenderInfo,
    canvasContainerRef,
}) => {
    const mountRef = useRef(null);
    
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
            <SimulationLegendDiv ref={mountRef} />
        </SimulationLegendContainer >
    )

};


export default SimulationLegend;
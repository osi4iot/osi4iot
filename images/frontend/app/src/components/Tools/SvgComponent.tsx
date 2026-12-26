import { FC, useEffect, useRef } from "react";
import styled from "styled-components";
import { iconImage, iconLook } from "../../tools/iconColors";

interface ImagetStyledProps {
    imgWidth: string;
    imgHeight: string;
    fillColor: string;
    backgroundColor: string;
}

const ImageStyled = styled.div<ImagetStyledProps>`
    & svg {
        width: ${(props) => `${props.imgWidth}px !important`};
        height: ${(props) => `${props.imgHeight}px !important`};
        fill: ${(props) => `${props.fillColor} !important`};

        .hollow {
            fill: ${(props) => `${props.backgroundColor} !important`};
        }

        .locationPin {
            fill: ${(props) => `${props.fillColor} !important`};
        }

        .icon {
            fill: ${(props) => `${props.backgroundColor} !important`};
        }
    }
`;

interface SvgComponentProps {
    svgString: string;
    imgWidth: string;
    imgHeight: string;
    backgroundColor: string;
    fillColor?: string;
    // a light plate under an icon with colours of its own
    plate?: boolean;
}

const SvgComponent: FC<SvgComponentProps> = ({
    svgString,
    imgWidth,
    imgHeight,
    backgroundColor,
    fillColor = "#62f700",
    plate = true,
}) => {
    const svgRef = useRef(null);
    const look = iconLook(svgString);
    const asImage = look.own || look.written;

    useEffect(() => {
        if (svgRef.current) {
            (svgRef.current as any).innerHTML = svgString;
        }
    }, [svgString, asImage]);

    if (asImage) {
        return <img src={iconImage(svgString, fillColor, plate)} alt="" style={{ width: `${imgWidth}px`, height: `${imgHeight}px`, flex: "none" }} />;
    }

    return (
        <ImageStyled
            ref={svgRef}
            imgWidth={imgWidth}
            imgHeight={imgHeight}
            backgroundColor={backgroundColor}
            fillColor={fillColor}
        />
    )

}

export default SvgComponent;
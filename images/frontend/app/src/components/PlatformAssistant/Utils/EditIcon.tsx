import { FC } from "react";
import { FaEdit } from "react-icons/fa";
import styled from "styled-components";
import { Pencil } from "lucide-react";
import { CardButton, useInCard } from "./cardActions";

const FaEditStyled = styled(FaEdit as any)`
    font-size: 18px;
    color: white;
`;

interface FaEditProps {
    rowIndex: number
}

const FaEditWrapper = styled.div<FaEditProps>`
    ${FaEditStyled} {
        background-color:${(props) => (props.rowIndex % 2 === 0 ? '#0c0d0f' : '#202226')};
    }
`;


const IconContainer = styled.div<FaEditProps>`
	display: flex;
	justify-content: center;
	align-items: center;
    background-color:${(props) => (props.rowIndex % 2 === 0 ? '#0c0d0f' : '#202226')};

    &:hover {
        cursor: pointer;

		& ${FaEditStyled} {
			color: #3274d9;
		}
    }
`;

interface EditIconProps {
    rowIndex: number;
}

const EditIcon: FC<EditIconProps> = ({ rowIndex }) => {
    if (useInCard())
        return (
            <CardButton type="button">
                <Pencil size={14} /> Edit
            </CardButton>
        );
    return (
        <IconContainer rowIndex={rowIndex}>
            <FaEditWrapper rowIndex={rowIndex} >
                <FaEditStyled />
            </FaEditWrapper>
        </IconContainer>
    );
};

export default EditIcon;
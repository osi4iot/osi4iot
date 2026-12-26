import { FC } from "react";
import { FaTrashAlt } from "react-icons/fa";
import styled from "styled-components";
import { Trash2 } from "lucide-react";
import { CardButton, useInCard } from "./cardActions";

const FaTrashAltStyled = styled(FaTrashAlt as any)`
    font-size: 17px;
    color: white;
 `;


interface FaTrashAltProps {
    rowIndex: number
}

const FaTrashAltWrapper = styled.div<FaTrashAltProps>`
    ${FaTrashAltStyled} {
        background-color:${(props) => (props.rowIndex % 2 === 0 ? '#0c0d0f' : '#202226')};
    }
`;


const IconContainer = styled.div<FaTrashAltProps>`
	display: flex;
	justify-content: center;
	align-items: center;
    background-color:${(props) => (props.rowIndex % 2 === 0 ? '#0c0d0f' : '#202226')};

    &:hover {
        cursor: pointer;

		& ${FaTrashAltStyled} {
			color: #e02f44;
		}
    }
`;

interface DeleteIconProps {
    action: any;
    rowIndex: number;
}

const DeleteIcon: FC<DeleteIconProps> = ({ action, rowIndex }) => {
    const inCard = useInCard();

    const handleClick = () => {
        action();
    };

    if (inCard)
        return (
            <CardButton type="button" $danger onClick={handleClick}>
                <Trash2 size={14} /> Delete
            </CardButton>
        );
    return (
        <IconContainer onClick={handleClick} rowIndex={rowIndex} >
            <FaTrashAltWrapper rowIndex={rowIndex}>
                <FaTrashAltStyled />
            </FaTrashAltWrapper>
        </IconContainer>
    );
};

export default DeleteIcon;
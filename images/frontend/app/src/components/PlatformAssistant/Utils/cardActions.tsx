// The actions of a row (EditIcon, DeleteIcon): icons in a table, buttons with their name in a card (CardList).
import { createContext, ReactNode, useContext } from "react";
import styled from "styled-components";
import { Download } from "lucide-react";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";

const InCard = createContext(false);
export const useInCard = (): boolean => useContext(InCard);
export const CardActions = ({ children }: { children: ReactNode }) => <InCard.Provider value={true}>{children}</InCard.Provider>;

export const CardButton = styled.button<{ $danger?: boolean }>`
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 12px;
    font-size: 13px;
    color: ${(p) => (p.$danger ? "#ff8a8a" : c.accentText)};
    background: ${(p) => (p.$danger ? "rgba(224, 47, 68, 0.12)" : c.accentSoft)};
    border: 1px solid transparent;
    border-radius: 7px;
    cursor: pointer;
    ${focusRing}

    &:hover:not(:disabled) {
        color: white;
        background: ${(p) => (p.$danger ? "#c9303f" : c.accentStrong)};
    }
    &:disabled {
        color: ${c.textDisabled};
        background: ${c.track};
        cursor: not-allowed;
    }
`;

export const DownloadButton = ({ title, onClick }: { title: string; onClick: () => void }) => (
    <CardButton type="button" title={title} onClick={onClick}>
        <Download size={14} /> Download
    </CardButton>
);

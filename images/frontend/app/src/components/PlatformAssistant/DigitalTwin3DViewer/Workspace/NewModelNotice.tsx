// The pipeline saved a new 3D model in the slide shown, which loads it by itself. The button is for when it does not:
// while the layout is edited, or if it could not be loaded.
import { FC } from "react";
import styled from "styled-components";
import { Loader2, RefreshCw } from "lucide-react";
import { focusRing, panelColors as c } from "../AssistantPanel/controls";

const Button = styled.button`
    position: absolute;
    top: 10px;
    left: 50%;
    z-index: 5;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    max-width: calc(100% - 20px);
    padding: 0 14px;
    border: 1px solid transparent;
    border-radius: 17px;
    background-color: ${c.accentStrong};
    color: #ffffff;
    font: 500 13px Roboto, "Helvetica Neue", Arial, sans-serif;
    white-space: nowrap;
    cursor: pointer;
    ${focusRing}

    &:hover:not(:disabled) {
        background-color: ${c.accentHover};
    }
    &:disabled {
        cursor: default;
    }
    svg {
        width: 15px;
        height: 15px;
        flex: none;
    }
`;

const NewModelNotice: FC<{ loading: boolean; onShow: () => void }> = ({ loading, onShow }) => (
    <Button type="button" onClick={onShow} disabled={loading} aria-live="polite">
        {loading ? <Loader2 aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
        {loading ? "Loading the new model…" : "There is a new model: show it"}
    </Button>
);

export default NewModelNotice;

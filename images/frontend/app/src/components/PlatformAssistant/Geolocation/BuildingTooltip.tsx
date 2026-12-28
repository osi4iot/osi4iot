import { FC } from "react";
import { StyledTooltip as Tooltip } from "./Tooltip";
import { StatusLed } from "./StatusLed";

const BuildingTooltip: FC<{ buildingName: string; status: string }> = ({ buildingName, status }) => (
    <Tooltip sticky opacity={1}>
        <span style={{ fontWeight: 600 }}>Site:</span> {buildingName} <StatusLed status={status} size="8px" />
    </Tooltip>
);

export default BuildingTooltip;

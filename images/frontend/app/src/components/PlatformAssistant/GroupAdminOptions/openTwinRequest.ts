// Opening a digital twin from another page (Assets management's Open, stage G4b): the request is left in the UI store
// and the home page of the platform assistant opens the twin when it has its asset and twin (PlatformAssistantHomeOptions).
import { useUiStore } from "../../../state/uiStore";

export const OPEN_TWIN_REQUEST_KEY = "home.openTwinRequest";

export const requestOpenTwin = (assetId: number, digitalTwinId: number): void =>
    useUiStore.getState().setValue(OPEN_TWIN_REQUEST_KEY, { assetId, digitalTwinId });

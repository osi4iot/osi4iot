import { FC } from "react";
import PlatformAssistantLayout from "../components/Layout/PlatformAssistantLayout";
import AccountAdminOptions from "../components/PlatformAssistant/AccountAdminOptions/AccountAdminOptions";
import { LayerScopeProvider } from "../state";

const PlatformAssistantPageAccount: FC = () => (
    <PlatformAssistantLayout layer="account">
        <LayerScopeProvider scope="account">
            <AccountAdminOptions />
        </LayerScopeProvider>
    </PlatformAssistantLayout>
);

export default PlatformAssistantPageAccount;

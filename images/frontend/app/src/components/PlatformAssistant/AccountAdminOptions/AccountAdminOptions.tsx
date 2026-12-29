// The layer of the administrators of an account, and of the platform (which administers them all): the accounts, their users,
// their sites, their maps, their providers and their organizations
import { FC, useCallback } from "react";
import { OrgsProvider } from "../../../contexts/orgsOptions";
import { reloadTable, usePersistentState, useTable, useTablesPending } from "../../../state";
import Loader from "../../Tools/Loader";
import OrgsContainer from "../PlatformAdminOptions/OrgContainer";
import SitesContainer from "../PlatformAdminOptions/SitesContainer";
import OptionsContainer from "../Utils/OptionsContainer";
import { ACCOUNT_ADMIN_OPTIONS } from "../Utils/platformAssistantOptions";
import AccountsContainer from "./AccountsContainer";
import AccountUsersContainer from "./AccountUsersContainer";
import MapsContainer from "./MapsContainer";
import ProvidersContainer from "./ProvidersContainer";

const AccountAdminOptions: FC = () => {
    const accounts = useTable("accounts");
    // in this layer (LayerScope "account") the sites and floors are all those of the accounts
    const organizations = useTable("organizations");
    const loading = useTablesPending(["accounts", "organizations", "buildings", "floors", "spaces"]);
    const [optionToShow] = usePersistentState("account.optionToShow", ACCOUNT_ADMIN_OPTIONS.ACCOUNTS_MANAGED);
    const refreshOrgs = useCallback(() => {
        reloadTable("organizations");
        reloadTable("accounts");
    }, []);
    return (
        <OptionsContainer>
            {loading ? (
                <Loader />
            ) : (
                <>
                    {optionToShow === ACCOUNT_ADMIN_OPTIONS.ACCOUNTS_MANAGED && <AccountsContainer accounts={accounts} />}
                    {optionToShow === ACCOUNT_ADMIN_OPTIONS.USERS && <AccountUsersContainer accounts={accounts} />}
                    {optionToShow === ACCOUNT_ADMIN_OPTIONS.SITES && <SitesContainer />}
                    {optionToShow === ACCOUNT_ADMIN_OPTIONS.MAPS && <MapsContainer accounts={accounts} />}
                    {optionToShow === ACCOUNT_ADMIN_OPTIONS.PROVIDERS && <ProvidersContainer accounts={accounts} />}
                    {optionToShow === ACCOUNT_ADMIN_OPTIONS.ORGS && (
                        <OrgsProvider>
                            <OrgsContainer organizations={organizations} refreshOrgs={refreshOrgs} />
                        </OrgsProvider>
                    )}
                </>
            )}
        </OptionsContainer>
    );
};

export default AccountAdminOptions;

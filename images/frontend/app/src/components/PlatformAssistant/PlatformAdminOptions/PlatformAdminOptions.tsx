// The layer of the administrator of the platform: what is of the whole platform, with its accounts. The sites and organizations are in the layer of
// the accounts (AccountAdminOptions)
import { FC, useCallback } from "react";
import { GlobalUsersProvider } from "../../../contexts/globalUsersOptions";
import { reloadTable, usePersistentState, useTable, useTablesPending } from "../../../state";
import Loader from "../../Tools/Loader";
import AccountsContainer from "../AccountAdminOptions/AccountsContainer";
import { Create_REFRESH_TOKENS_COLUMNS } from "../TableColumns/refreshTokensColumns";
import OptionsContainer from "../Utils/OptionsContainer";
import { PLATFORM_ADMIN_OPTIONS } from "../Utils/platformAssistantOptions";
import { Column } from "../Utils/platformTable";
import SkillsContainer from "../Utils/SkillsContainer";
import TableWithPagination from "../Utils/TableWithPagination";
import GlobalUsersContainer from "./GlobalUsersContainer";
import PlatformTools from "./PlatformToolsOptions";

const PlatformAdminOptions: FC = () => {
    const accounts = useTable("accounts");
    const globalUsersTable = useTable("globalUsers");
    const refreshTokensTable = useTable("refreshTokens");
    const loading = useTablesPending(["accounts", "globalUsers", "refreshTokens"]);
    // sección abierta: la elige el menú lateral y se conserva al cambiar de capa
    const [optionToShow] = usePersistentState("admin.optionToShow", PLATFORM_ADMIN_OPTIONS.ACCOUNTS);
    const refreshGlobalUsers = useCallback(() => reloadTable("globalUsers"), []);
    const refreshRefreshTokens = useCallback(() => reloadTable("refreshTokens"), []);

    return (
        <OptionsContainer>
            {loading ? (
                <Loader />
            ) : (
                <>
                    {optionToShow === PLATFORM_ADMIN_OPTIONS.ACCOUNTS && <AccountsContainer accounts={accounts} ofPlatform />}
                    {optionToShow === PLATFORM_ADMIN_OPTIONS.GLOBAL_USERS && (
                        <GlobalUsersProvider>
                            <GlobalUsersContainer globalUsers={globalUsersTable} refreshGlobalUsers={refreshGlobalUsers} />
                        </GlobalUsersProvider>
                    )}
                    {optionToShow === PLATFORM_ADMIN_OPTIONS.REFRESH_TOKENS && (
                        <TableWithPagination
                            dataTable={refreshTokensTable}
                            columnsTable={Create_REFRESH_TOKENS_COLUMNS(refreshRefreshTokens) as Column<any>[]}
                            reloadTable={refreshRefreshTokens}
                            componentName=""
                        />
                    )}
                </>
            )}
            {optionToShow === PLATFORM_ADMIN_OPTIONS.TOOLS && <PlatformTools />}
            {optionToShow === PLATFORM_ADMIN_OPTIONS.SKILLS && <SkillsContainer scope="platform" />}
        </OptionsContainer>
    );
};

export default PlatformAdminOptions;

import React, { FC, useState, useCallback, useMemo } from 'react'
import { Landmark, MapPin } from 'lucide-react';
import { DeleteOrgModal, EditOrg, IOrganization } from '../TableColumns/organizationsColumns';
import CardList, { CardSort, CardView } from '../Utils/CardList';
import { byText, CARD_COLORS, newestFirst, optionFilter, placeText, serviceTags } from '../Utils/cardModel';
import { useTable } from '../../../state';
import { accountNames } from '../AccountAdminOptions/accountModel';
import CreateOrganization from './CreateOrganization';
import EditOrganization from './EditOrganization';
import { ORGS_OPTIONS } from '../Utils/platformAssistantOptions';
import { useOrgsDispatch, setOrgsOptionToShow, useOrgsOptionToShow } from '../../../contexts/orgsOptions';


interface OrgsContainerProps {
    organizations: IOrganization[];
    refreshOrgs: () => void;
}

export interface IOrgAdminData {
    firstName: string;
    surname: string;
    email: string;
    login: string;
    password: string;
}

export interface IOrgInputData {
    name: string;
    acronym: string;
    // (that of its sites, if it has any)
    accountId?: number;
    // its main site and all of them (null: without sites)
    buildingId: number | null;
    buildingIds?: number[];
    // The form's LLM provider fields (see CreateOrganization).
    llmProviderType?: string;
    llmProviderUrl?: string;
    llmProviderApiKey?: string;
    llmAllowedModelsText?: string;
    orgAdminArray: IOrgAdminData[];
}


const initialOrgData = {
    name: "",
    acronym: "",
    // (the form takes the first one of the account)
    buildingId: null,
    natsAccessControl: "Pub & Sub",
    llmEnabled: false,
    llmProviderUrl: "https://api.openai.com/v1",
    llmProviderType: "openai",
    llmProviderApiKey: "",
    llmAllowedModelsText: "",
    telegramEnabled: false,
    telegramBotToken: "",
    gpuUsageEnabled: false,
    ragEnabled: false,
    orgAdminArray: [
        {
            firstName: "",
            surname: "",
            email: "",
            login: "",
            password: ""
        }
    ]
}

const SORTS: CardSort<IOrganization>[] = [{ label: "By name", compare: byText((o) => o.name) }, newestFirst()];
const searchText = (o: IOrganization) => [o.address, o.zipCode, o.state, o.orgHash];

const OrgsContainer: FC<OrgsContainerProps> = ({ organizations, refreshOrgs }) => {
    const orgsDispatch = useOrgsDispatch();
    const orgsOptionToShow = useOrgsOptionToShow();
    const [orgInputData, setOrgInputData] = useState<IOrgInputData>(initialOrgData)

    const accounts = useTable("accounts");
    const names = useMemo(() => accountNames(accounts), [accounts]);
    const filters = useMemo(
        () => optionFilter("Account", "All the accounts", names.size ? organizations : [], (o) => o.accountId, (o) => names.get(o.accountId) ?? ""),
        [names, organizations],
    );

    const showOrgsTableOption = useCallback(() => {
        setOrgsOptionToShow(orgsDispatch, { orgsOptionToShow: ORGS_OPTIONS.TABLE });
        setOrgInputData(initialOrgData);
    }, [orgsDispatch]);

    const card = useCallback(
        (o: IOrganization, index: number): CardView => ({
            title: o.name,
            subtitle: o.acronym,
            icon: <Landmark size={22} />,
            color: CARD_COLORS.blue,
            lines: [{ icon: <MapPin size={14} />, text: placeText(o) }],
            tags: [...(names.has(o.accountId) ? [{ label: names.get(o.accountId)!, color: CARD_COLORS.violet, title: "Account" }] : []), ...(o.role && o.role !== "Generic" ? [{ label: o.role, color: CARD_COLORS.teal, title: "Role" }] : []), ...serviceTags(o)],
            actions: (
                <>
                    <EditOrg orgId={o.id} rowIndex={index} />
                    <DeleteOrgModal orgId={o.id} rowIndex={index} refreshOrgs={refreshOrgs} />
                </>
            ),
        }),
        [refreshOrgs, names],
    );
    
    return (
        <>
            {orgsOptionToShow === ORGS_OPTIONS.CREATE_ORG &&
                <CreateOrganization
                    backToTable={showOrgsTableOption}
                    refreshOrgs={refreshOrgs}
                    orgInputData={orgInputData}
                    setOrgInputData={(orgInputData: IOrgInputData) => setOrgInputData(orgInputData)}
                />
            }
            {orgsOptionToShow === ORGS_OPTIONS.EDIT_ORG &&
                <EditOrganization
                    organizations={organizations}
                    refreshOrgs={refreshOrgs}
                    backToTable={showOrgsTableOption}
                />
            }
            {orgsOptionToShow === ORGS_OPTIONS.TABLE &&
                <CardList
                    title="Organizations"
                    items={organizations}
                    keyOf={(o) => o.id}
                    card={card}
                    searchText={searchText}
                    sorts={SORTS}
                    filters={filters}
                    itemName="organization"
                    reload={refreshOrgs}
                    onCreate={() => setOrgsOptionToShow(orgsDispatch, { orgsOptionToShow: ORGS_OPTIONS.CREATE_ORG })}
                />
            }
        </>
    )
}

export default OrgsContainer;
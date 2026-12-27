// The sites of an organization in its form (docs/lugares_y_espacios.md): those it can use, and the main one
import { FC } from "react";
import styled from "styled-components";
import { useTable } from "../../../state";
import { customerAccounts } from "../AccountAdminOptions/accountModel";
import { IBuilding } from "../TableColumns/buildingsColumns";

export interface OrgSitesValue {
    buildingIds: number[];
    mainBuildingId: number;
}

export const sameSites = (a: OrgSitesValue, b: OrgSitesValue): boolean =>
    a.mainBuildingId === b.mainBuildingId && a.buildingIds.length === b.buildingIds.length && a.buildingIds.every((id) => b.buildingIds.includes(id));

const Box = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    box-sizing: border-box;
    margin-bottom: 15px;
    font-size: 14px;
    color: white;

    ul {
        list-style: none;
        margin: 0;
        padding: 0;
        max-height: 240px;
        overflow: auto;
    }
    li {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        padding: 4px 0;
    }
    label {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
    }
    .error {
        color: #ff6b6b;
    }
    .main {
        color: #9aa3ad;
        white-space: nowrap;
    }
`;

const OrgSitesField: FC<{
    value: OrgSitesValue;
    onChange: (value: OrgSitesValue) => void;
    // only the sites of its account (null: it is not chosen yet)
    accountId?: number | null;
    // what is in use in the sites taken away: it is confirmed
    problem?: string | null;
    confirmed?: boolean;
    onConfirm?: (confirmed: boolean) => void;
}> = ({ value, onChange, accountId, problem, confirmed, onConfirm }) => {
    const sites = (useTable("buildings") as IBuilding[]).filter((s) => accountId === undefined || s.accountId === accountId).sort((a, b) => a.name.localeCompare(b.name));
    const accounts = customerAccounts(useTable("accounts"));
    const account = accounts.find((a) => a.id === accountId);
    const nothing = !accounts.length
        ? "There are no accounts of customers yet: the administrator of the platform makes them in Platform admin → Accounts."
        : accountId === null
          ? "Choose first the account of the organization."
          : `${account ? `The account ${account.name}` : "The account"} has no sites yet: make the first one in Account admin → Sites.`;
    const toggle = (id: number) =>
        onChange({ ...value, buildingIds: value.buildingIds.includes(id) ? value.buildingIds.filter((x) => x !== id) : [...value.buildingIds, id] });
    return (
        <Box role="group" aria-label="Sites">
            {sites.length === 0 && <p>{nothing}</p>}
            <ul>
                {sites.map((s) => {
                    const has = value.buildingIds.includes(s.id);
                    const main = value.mainBuildingId === s.id;
                    return (
                        <li key={s.id}>
                            <label>
                                <input type="checkbox" checked={has} disabled={main} onChange={() => toggle(s.id)} />
                                {s.name}
                                {s.kind === "land" ? " (land)" : ""}
                            </label>
                            {has && (
                                <label className="main">
                                    <input type="radio" name="mainSite" aria-label={`${s.name} is the main site`} checked={main} onChange={() => onChange({ ...value, mainBuildingId: s.id })} />
                                    Main
                                </label>
                            )}
                        </li>
                    );
                })}
            </ul>
            {problem && (
                <>
                    <p className="error" role="alert">
                        {problem}
                    </p>
                    <label>
                        <input type="checkbox" checked={!!confirmed} onChange={(e) => onConfirm?.(e.target.checked)} />
                        Take them away anyway: those groups lose them, and the assets keep only their position
                    </label>
                </>
            )}
        </Box>
    );
};

export default OrgSitesField;

import { FC, useEffect, useMemo, useState, SyntheticEvent } from 'react';
import { reloadTable, useTable } from "../../../state";
import styled from "styled-components";
import { Formik, Form } from 'formik';
import * as Yup from 'yup';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { toast } from "react-toastify";
import FormikControl from "../../Tools/FormikControl";
import FormButtonsProps from "../../Tools/FormButtons";
import DetailsSection from "../Utils/DetailsSection";
import FormTitle from "../../Tools/FormTitle";
import {
    useGroupMembersDispatch,
    setGroupMembersOptionToShow,
    useGroupMemberGroupIdToEdit,
    useGroupMemberUserIdToEdit,
    useGroupMembeRowIndexToEdit
} from '../../../contexts/groupMembersOptions';
import { GROUP_MEMBERS_OPTIONS } from '../Utils/platformAssistantOptions';
import { GroupRole, listGroupRoles } from './groupRolesApi';
import { IGroupMember } from '../TableColumns/groupMemberColumns';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { AxiosResponse, AxiosError } from 'axios';
import { FormCard as FormContainer, ControlsContainer } from "../../Tools/FormTools";


const FieldContainer = styled.div`
    margin: 20px 0;

    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: flex-start;
    width: 100%;

    & label {
        font-size: 12px;
        margin: 0 0 5px 3px;
        width: 100%;
    }

    & div {
        font-size: 14px;
        background-color: #0c0d0f;
        border: 2px solid #2c3235;
        padding: 5px;
        margin-left: 2px;
        color: white;
        width: 100%;
    }
`;

const roleInGroupOptions = [
    {
        label: "Viewer",
        value: "Viewer"
    },
    {
        label: "Editor",
        value: "Editor"
    },
    {
        label: "Admin",
        value: "Admin"
    }
];

// the value of the selector for a role of the group, with the role that it starts from: role:<base>:<id>
const ROLE_VALUE = /^role:(Viewer|Editor):(.+)$/;
const roleValue = (role: { id: Id; base: string }): string => `role:${role.base}:${role.id}`;
export const memberRoleBody = (value: string): { roleInGroup: string; roleId: string | null } => {
    const role = ROLE_VALUE.exec(value);
    return role ? { roleInGroup: role[1], roleId: role[2] } : { roleInGroup: value, roleId: null };
};

const domainName = getDomainName();
const protocol = getProtocol();

interface EditGroupMemberProps {
    groupMembers: IGroupMember[];
    refreshGroupMembers: () => void;
    backToTable: () => void;
}

const EditGroupMember: FC<EditGroupMemberProps> = ({ groupMembers, refreshGroupMembers, backToTable }) => {
    const [isSubmitting, setIsSubmitting] = useState(false);
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const groupMembersDispatch = useGroupMembersDispatch();
    const groupId = useGroupMemberGroupIdToEdit();
    const group = useTable("groupsManaged").find((g) => g.id === groupId);
    const userId = useGroupMemberUserIdToEdit();
    const groupMemberRowIndex = useGroupMembeRowIndexToEdit();

    // the roles that the group made go with the standard ones, by their id
    const member = groupMembers[groupMemberRowIndex];
    const [groupRoles, setGroupRoles] = useState<Pick<GroupRole, "id" | "name" | "base">[]>(
        member.roleId ? [{ id: member.roleId, name: member.roleName ?? "", base: member.roleInGroup as GroupRole["base"] }] : []
    );
    useEffect(() => {
        let gone = false;
        listGroupRoles(groupId, { accessToken, refreshToken, authDispatch })
            .then((roles) => !gone && setGroupRoles(roles))
            .catch(() => undefined);
        return () => {
            gone = true;
        };
    }, [groupId, accessToken, refreshToken, authDispatch]);
    const roleOptions = useMemo(
        () => [...roleInGroupOptions, ...groupRoles.map((role) => ({ label: role.name, value: roleValue(role) }))],
        [groupRoles]
    );

    const initialGroupMemberData = {
        roleInGroup: member.roleId ? roleValue({ id: member.roleId, base: member.roleInGroup }) : member.roleInGroup
    }

    const validationSchema = Yup.object().shape({
        roleInGroup: Yup.string().required('Required'),
    })

    const onSubmit = (values: any, actions: any) => {
        const url = `${protocol}://${domainName}/admin_api/group/${groupId}/member/id/${userId}`;
        const config = axiosAuth(accessToken);
        setIsSubmitting(true);
        getAxiosInstance(refreshToken, authDispatch)
            .patch(url, memberRoleBody(values.roleInGroup), config)
            .then((response: AxiosResponse<any, any>) => {
                const data = response.data;
                toast.success(data.message);
                if (data.warning) toast.warning(data.warning);
                setIsSubmitting(false);
                setGroupMembersOptionToShow(groupMembersDispatch, { groupMembersOptionToShow: GROUP_MEMBERS_OPTIONS.TABLE });
                reloadTable("groupsMembership");
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                backToTable();
            })
            .finally(() => {
                refreshGroupMembers();
            })
    }

    const onCancel = (e: SyntheticEvent) => {
        e.preventDefault();
        backToTable();
    };

    return (
        <>
            <FormTitle isSubmitting={isSubmitting} >Edit role for group member</FormTitle>
            <FormContainer>
                <Formik initialValues={initialGroupMemberData} validationSchema={validationSchema} onSubmit={onSubmit} >
                    {
                        formik => (
                            // @ts-ignore
                            <Form>
                                <ControlsContainer>
                                    <FieldContainer>
                                        <label>First Name</label>
                                        <div>{groupMembers[groupMemberRowIndex].firstName}</div>
                                    </FieldContainer>
                                    <FieldContainer>
                                        <label>Surname</label>
                                        <div>{groupMembers[groupMemberRowIndex].surname}</div>
                                    </FieldContainer>                                    
                                    <FieldContainer>
                                        <label>Email</label>
                                        <div>{groupMembers[groupMemberRowIndex].email}</div>
                                    </FieldContainer>  
                                    <FieldContainer>
                                        <label>Username</label>
                                        <div>{groupMembers[groupMemberRowIndex].login}</div>
                                    </FieldContainer> 
                                    <FormikControl
                                        control='select'
                                        label='Role in group'
                                        name="roleInGroup"
                                        options={roleOptions}
                                        type='text'
                                        autoFocus={true}
                                    />
                                    <DetailsSection
                                        details={[
                                            { label: "User id", value: userId, copy: true },
                                            { label: "Group", value: group?.name },
                                        ]}
                                    />
                                </ControlsContainer>
                                <FormButtonsProps onCancel={onCancel} isValid={formik.isValid} isSubmitting={formik.isSubmitting} />
                            </Form>
                        )
                    }
                </Formik>
            </FormContainer>
        </>
    )
}

export default EditGroupMember;
import { isId } from "../types/id";
import { NextFunction, Response } from "express";
import OrganizationNotFoundException from "../exceptions/OrganizationNotFoundException";
import IRequestWithOrganization from "../components/organization/interfaces/requestWithOrganization.interface";
import { getOrganizationByProp } from "../components/organization/organizationDAL";


const organizationExists = async (
	request: IRequestWithOrganization,
	response: Response,
	next: NextFunction
): Promise<void> => {
	const { orgId } = request.params;
	try {
		const existingOrganization = isId(orgId) ? await getOrganizationByProp("id", orgId) : undefined;
		if (!existingOrganization) {
			next(new OrganizationNotFoundException(request, response, "id", orgId));
		} else {
			request.organization = { ...existingOrganization };
			next();
		}
	} catch (error) {
		next(error);
	}
}

export default organizationExists;

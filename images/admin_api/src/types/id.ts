import { Router } from "express";

// The id of a row of the platform: a uuid v7 that the database gives (uuidv7()), so that no two platforms give the same one
// and an account can be taken to another database. It is a text: never Number() it, and sort by it only for the order of
// creation.
export type Id = string;

// (only in lower case, as the database writes it: the same id is always the same text, in a comparison and in a path of
// the bucket)
export const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isId = ((value: unknown): boolean => typeof value === "string" && ID.test(value)) as {
	(value: string): boolean;
	(value: unknown): value is Id;
};

const ID_PARAMS = [
	"accountId",
	"assetId",
	"buildingId",
	"digitalTwinId",
	"femModelId",
	"floorId",
	"groupId",
	"mlModelId",
	"orgId",
	"providerId",
	"refreshTokenId",
	"spaceId",
	"topicId",
	"userId",
];

// The router of a controller: an id of its paths that is not one is refused before anything uses it (some go into paths of
// the bucket)
export const newRouter = (): Router => {
	const router = Router();
	ID_PARAMS.forEach((name) =>
		router.param(name, (_req, res, next, value) => {
			if (isId(value)) next();
			else res.status(400).json({ status: 400, message: `${name} is not an id` });
		})
	);
	return router;
};

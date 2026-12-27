import { logger } from "../../config/winston";

// A mail that tells somebody of what has already been done: the request does not wait for it, nor fails with it
const notify = (what: string, mail: Promise<unknown>): void => {
	mail.catch((error) => logger.log("error", `${what}: %s`, error instanceof Error ? error.message : String(error)));
};

export default notify;

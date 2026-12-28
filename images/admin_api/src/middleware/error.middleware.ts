import { NextFunction, Request, Response } from "express";
import HttpException from "../exceptions/HttpException";
import errorLogger from "../utils/logger/errorLogger";

// a read stopped by its longest time (config/dbconfig.ts)
const READ_TIMEOUT = "57014";

const errorMiddleware = (error: HttpException, req: Request, res: Response, next: NextFunction) => {
	if (res.headersSent) {
		next(error);
	} else {
		// (what the database refuses: a name already taken, or something of another account, or an id
		// that is not a number)
		const { code } = error as { code?: unknown };
		const refused = code === "23505" ? 409 : typeof code === "string" && /^(23|22P02|22003)/.test(code) ? 400 : code === READ_TIMEOUT ? 504 : 500;
		const status = error.status || refused;
		let errorMessage = code === READ_TIMEOUT ? "The query took too long and was stopped: ask for less data or a shorter period" : error.message;
		if (error.detail) {
			errorMessage = `${errorMessage} - ${error.detail}`;
		}
		const message = errorMessage || "Something went wrong";
		errorLogger(req, res, status, message);
		res.status(status).send({
			message,
			status
		});
	}
}

export default errorMiddleware;

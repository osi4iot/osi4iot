import { NextFunction, Request, Response } from "express";
import HttpException from "../exceptions/HttpException";
import errorLogger from "../utils/logger/errorLogger";

const errorMiddleware = (error: HttpException, req: Request, res: Response, next: NextFunction) => {
	if (res.headersSent) {
		next(error);
	} else {
		// (what the database refuses: a name already taken, or something of another account, or an id
		// that is not a number)
		const { code } = error as { code?: unknown };
		const refused = code === "23505" ? 409 : typeof code === "string" && /^(23|22P02|22003)/.test(code) ? 400 : 500;
		const status = error.status || refused;
		let errorMessage = error.message;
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

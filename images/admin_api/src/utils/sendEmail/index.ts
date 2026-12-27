/* eslint-disable @typescript-eslint/no-unused-vars */
import process_env from "../../config/api_config";
import transporter from "../../config/mailer";
import IMessage from "../../interfaces/message.interface";

// One at a time: without the Internet, each one keeps a thread of Node (there are four) looking for the address of the mail
// server, and the connections to the databases, which need them too, would wait behind them
let last: Promise<unknown> = Promise.resolve();

const sendEmail = (subject: string, mailTo: string[], bodyType: string, mailBody = "html"): Promise<IMessage> => {
	const sent = last.then(() => send(subject, mailTo, bodyType, mailBody));
	last = sent.catch((): void => undefined);
	return sent;
};

const send = (subject: string, mailTo: string[], bodyType: string, mailBody: string): Promise<IMessage> => {
	return new Promise((resolve, reject) => {
		let mailOptions;
		if (bodyType === "text") {
			mailOptions = {
				from: process_env.NOTIFICATIONS_EMAIL_USER,
				to: mailTo,
				subject,
				text: mailBody
			};
		} else if (bodyType === "html") {
			mailOptions = {
				from: process_env.NOTIFICATIONS_EMAIL_USER,
				to: mailTo,
				subject,
				html: mailBody
			};
		}

		transporter.sendMail(mailOptions, (error, info) => {
			if (error) {
				reject(new Error(`Mail not sended.  ${error.message}`));
			}
			else {
				const message = "Email sended successfully";
				resolve({ message });
			}
		});
	});
};

export default sendEmail;
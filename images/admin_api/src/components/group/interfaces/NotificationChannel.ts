import type { Id } from "../../../types/id";
export interface IEmailChannelSettings {
	addresses: string; // separated by ;
}

export interface ITelegramChannelSettings {
	bottoken: string;
	chatid: string;
}

export default interface INotificationChannel {
	id: Id;
	orgId: Id;
	uid: string;
	name: string;
	type: "email" | "telegram";
	settings: string; // JSON: IEmailChannelSettings or ITelegramChannelSettings
	created: string;
	updated: string;
}

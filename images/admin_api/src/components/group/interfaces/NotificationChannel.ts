export interface IEmailChannelSettings {
	addresses: string; // separated by ;
}

export interface ITelegramChannelSettings {
	bottoken: string;
	chatid: string;
}

export default interface INotificationChannel {
	id: number;
	orgId: number;
	uid: string;
	name: string;
	type: "email" | "telegram";
	settings: string; // JSON: IEmailChannelSettings or ITelegramChannelSettings
	created: string;
	updated: string;
}

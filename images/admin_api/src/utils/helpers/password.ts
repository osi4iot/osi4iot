import { Algorithm, hash, verify } from "@node-rs/argon2";

// The passwords of the users: argon2id, stored as a PHC text ($argon2id$v=19$m=…,t=…,p=…$salt$hash), which says its own
// parameters. auth_callout (password.go) verifies the same text for the NATS and MQTT clients.
const OPTIONS = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

// what a login with an unknown user is compared with: it takes as long as one with a known user
let unknownUserHash: Promise<string> | null = null;

export const hashPassword = (password: string): Promise<string> => hash(password, OPTIONS);

// false also for a user without password (service accounts, users not registered yet)
export const verifyPassword = async (password: string, passwordHash: string | null | undefined): Promise<boolean> => {
	if (!passwordHash) {
		unknownUserHash = unknownUserHash ?? hashPassword("nobody has this password");
		await verify(await unknownUserHash, password);
		return false;
	}
	return verify(passwordHash, password);
};

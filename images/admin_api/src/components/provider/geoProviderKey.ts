// The keys of the data providers of the maps (docs/mapas.md §10.3; docs/arquitectura_cuentas.md §15): one per account and
// provider, encrypted (AES-256-GCM) with the account and the provider as its context, so that a key copied to another row
// does not decrypt. The administrator of the account sets and removes them, and says in each organization which ones it may
// use (org.geo_providers); pipelines reads the encrypted value with its service account and decrypts it with the secret of
// the platform.
import type { Id } from "../../types/id";
import pool from "../../config/dbconfig";
import { encrypt } from "../../utils/encryptAndDecrypt/encryptAndDecrypt";

export const GEO_PROVIDERS = ["aemet", "openmeteo", "meteofrance", "cds"] as const;
export type GeoProvider = (typeof GEO_PROVIDERS)[number];

export const GEO_PROVIDER_LABELS: Record<GeoProvider, string> = {
	aemet: "AEMET OpenData",
	openmeteo: "Open-Meteo (commercial use)",
	meteofrance: "Météo-France",
	cds: "Copernicus Climate Data Store",
};

export const GEO_KEY_MAX_LENGTH = 4000;

export const isGeoProvider = (value: string): value is GeoProvider =>
	(GEO_PROVIDERS as readonly string[]).includes(value);

// the associated data of a key: admin_api and pipelines must use the same one
export const geoKeyContext = (accountId: Id, provider: GeoProvider): string => `account:${accountId}:geo:${provider}`;

export interface IGeoProviderKeyInfo {
	provider: GeoProvider;
	label: string;
	set: boolean;
	keyEnd?: string;
	updatedBy?: string;
	updatedAt?: string;
	organizations: string[]; // the names of those that may use it
}

// what the administrator of the account sees: every provider, whether it has a key and who may use it
export const listGeoProviderKeys = async (accountId: Id): Promise<IGeoProviderKeyInfo[]> => {
	const keys = await pool.query<{ provider: string; keyEnd: string; updatedBy: string; updatedAt: Date }>(
		`SELECT provider, key_end AS "keyEnd", updated_by AS "updatedBy", updated_at AS "updatedAt"
		FROM platform.geo_provider_key WHERE account_id = $1`,
		[accountId]
	);
	const orgs = await pool.query<{ name: string; geoProviders: string[] }>(
		`SELECT name, geo_providers AS "geoProviders" FROM platform.org WHERE account_id = $1 ORDER BY name`,
		[accountId]
	);
	return GEO_PROVIDERS.map((provider) => {
		const row = keys.rows.find((r) => r.provider === provider);
		const info = {
			provider,
			label: GEO_PROVIDER_LABELS[provider],
			set: row !== undefined,
			organizations: orgs.rows.filter((org) => org.geoProviders.includes(provider)).map((org) => org.name),
		};
		if (!row) return info;
		return { ...info, keyEnd: row.keyEnd, updatedBy: row.updatedBy, updatedAt: new Date(row.updatedAt).toISOString() };
	});
};

// what the administrator of an organization sees: those it may use, and whether the account has their key
export const geoProvidersOfOrg = async (orgId: Id): Promise<{ provider: GeoProvider; label: string; granted: boolean; set: boolean }[]> => {
	const result = await pool.query<{ granted: string[]; set: string[] }>(
		`SELECT o.geo_providers AS granted,
			ARRAY(SELECT k.provider::text FROM platform.geo_provider_key k WHERE k.account_id = o.account_id) AS set
		FROM platform.org o WHERE o.id = $1`,
		[orgId]
	);
	const { granted = [], set = [] } = result.rows[0] ?? {};
	return GEO_PROVIDERS.map((provider) => ({
		provider,
		label: GEO_PROVIDER_LABELS[provider],
		granted: granted.includes(provider),
		set: set.includes(provider),
	}));
};

// a key as it is written: printable ASCII without spaces at its ends, as the providers give them
export const geoKeyProblem = (key: unknown): string | null => {
	if (typeof key !== "string" || key.trim() === "") return "The key is empty";
	if (key.length > GEO_KEY_MAX_LENGTH) return `The key has more than ${GEO_KEY_MAX_LENGTH} characters`;
	// eslint-disable-next-line no-control-regex
	if (!/^[\x21-\x7e]+$/.test(key.trim())) return "The key has characters that are not printable ASCII";
	return null;
};

export const saveGeoProviderKey = async (accountId: Id, provider: GeoProvider, key: string, updatedBy: string): Promise<void> => {
	const clean = key.trim();
	await pool.query(
		`INSERT INTO platform.geo_provider_key (account_id, provider, encrypted_key, key_end, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, NOW())
		ON CONFLICT (account_id, provider) DO UPDATE
		SET encrypted_key = EXCLUDED.encrypted_key, key_end = EXCLUDED.key_end, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
		[accountId, provider, encrypt(clean, geoKeyContext(accountId, provider)), clean.slice(-4), updatedBy.slice(0, 255)]
	);
};

export const removeGeoProviderKey = async (accountId: Id, provider: GeoProvider): Promise<void> => {
	await pool.query(`DELETE FROM platform.geo_provider_key WHERE account_id = $1 AND provider = $2`, [accountId, provider]);
};

// the encrypted key that an organization may use, for pipelines, with its account, which is the context it is encrypted with
// (the write pool: a key just saved must be read)
export const getEncryptedGeoProviderKey = async (
	orgId: Id,
	provider: GeoProvider
): Promise<{ accountId: Id; encryptedKey: string } | null> => {
	const result = await pool.query<{ accountId: Id; encryptedKey: string }>(
		`SELECT k.account_id AS "accountId", k.encrypted_key AS "encryptedKey"
		FROM platform.org o JOIN platform.geo_provider_key k ON k.account_id = o.account_id AND k.provider = $2
		WHERE o.id = $1 AND $2 = ANY(o.geo_providers)`,
		[orgId, provider]
	);
	return result.rows[0] ?? null;
};

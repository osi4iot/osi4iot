// The keys of the data providers of the maps (docs/mapas.md §10.3): one per organization and provider, encrypted as the
// LLM key (AES-256-GCM) with the organization and the provider as its context, so that a key copied to another row
// does not decrypt. The organization's administrator sets and removes them and sees only whether they are set and
// their last 4 characters; pipelines reads the encrypted value with its service account and decrypts it with the
// platform's secret.
import pool, { readQuery } from "../../config/dbconfig";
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
export const geoKeyContext = (orgId: number, provider: GeoProvider): string => `org:${orgId}:geo:${provider}`;

const GEO_PROVIDER_KEY_DDL = `
CREATE TABLE IF NOT EXISTS grafanadb.geo_provider_key (
	org_id INTEGER NOT NULL REFERENCES grafanadb.org(id) ON DELETE CASCADE,
	provider VARCHAR(40) NOT NULL,
	encrypted_key TEXT NOT NULL,
	key_end VARCHAR(4) NOT NULL DEFAULT '',
	updated_by VARCHAR(255) NOT NULL DEFAULT '',
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	PRIMARY KEY (org_id, provider)
);`;

export const ensureGeoProviderKeyTable = async (): Promise<void> => {
	await pool.query(GEO_PROVIDER_KEY_DDL);
};

export interface IGeoProviderKeyInfo {
	provider: GeoProvider;
	label: string;
	set: boolean;
	keyEnd?: string;
	updatedBy?: string;
	updatedAt?: string;
}

// what the administrator sees: every provider, and whether it has a key
export const listGeoProviderKeys = async (orgId: number): Promise<IGeoProviderKeyInfo[]> => {
	const result = await readQuery<{ provider: string; keyEnd: string; updatedBy: string; updatedAt: Date }>(
		`SELECT provider, key_end AS "keyEnd", updated_by AS "updatedBy", updated_at AS "updatedAt"
		FROM grafanadb.geo_provider_key WHERE org_id = $1`,
		[orgId]
	);
	return GEO_PROVIDERS.map((provider) => {
		const row = result.rows.find((r) => r.provider === provider);
		if (!row) return { provider, label: GEO_PROVIDER_LABELS[provider], set: false };
		return {
			provider,
			label: GEO_PROVIDER_LABELS[provider],
			set: true,
			keyEnd: row.keyEnd,
			updatedBy: row.updatedBy,
			updatedAt: new Date(row.updatedAt).toISOString(),
		};
	});
};

// a key as it is written: printable ASCII without spaces at its ends, as the providers give them
export const geoKeyProblem = (key: unknown): string | null => {
	if (typeof key !== "string" || key.trim() === "") return "The key is empty";
	if (key.length > GEO_KEY_MAX_LENGTH) return `The key has more than ${GEO_KEY_MAX_LENGTH} characters`;
	// eslint-disable-next-line no-control-regex
	if (!/^[\x21-\x7e]+$/.test(key.trim())) return "The key has characters that are not printable ASCII";
	return null;
};

export const saveGeoProviderKey = async (
	orgId: number,
	provider: GeoProvider,
	key: string,
	updatedBy: string
): Promise<void> => {
	const clean = key.trim();
	await pool.query(
		`INSERT INTO grafanadb.geo_provider_key (org_id, provider, encrypted_key, key_end, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, NOW())
		ON CONFLICT (org_id, provider) DO UPDATE
		SET encrypted_key = EXCLUDED.encrypted_key, key_end = EXCLUDED.key_end, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
		[orgId, provider, encrypt(clean, geoKeyContext(orgId, provider)), clean.slice(-4), updatedBy.slice(0, 255)]
	);
};

export const removeGeoProviderKey = async (orgId: number, provider: GeoProvider): Promise<boolean> => {
	const result = await pool.query(`DELETE FROM grafanadb.geo_provider_key WHERE org_id = $1 AND provider = $2`, [
		orgId,
		provider,
	]);
	return (result.rowCount ?? 0) > 0;
};

// the encrypted key, for pipelines (the write pool: a key just saved must be read)
export const getEncryptedGeoProviderKey = async (orgId: number, provider: GeoProvider): Promise<string | null> => {
	const result = await pool.query<{ encryptedKey: string }>(
		`SELECT encrypted_key AS "encryptedKey" FROM grafanadb.geo_provider_key WHERE org_id = $1 AND provider = $2`,
		[orgId, provider]
	);
	return result.rows[0]?.encryptedKey ?? null;
};

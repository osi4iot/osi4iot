// The LLM providers of an account and what its organizations may use of them (docs/arquitectura_cuentas.md §15). The account
// pays: its administrator sets the providers with their keys and grants models of them to each organization. A node keeps
// only the id of its model, and the first granted provider that has it is the one asked. Without models granted, an
// organization uses none.
import type { Id } from "../../types/id";
import pool from "../../config/dbconfig";
import natsClient from "../../config/natsConfig";
import { decrypt, encrypt } from "../../utils/encryptAndDecrypt/encryptAndDecrypt";
import { getProviderLlmModels, ILlmModelInfo, ILlmModelList, LLM_PROVIDER_TYPES, llmModelUse, LlmModelUse, LlmProviderType } from "./llmModels";

export interface ILlmProviderInfo {
	id: Id;
	name: string;
	type: LlmProviderType;
	url: string;
	keyEnd: string; // "": it has no key
	updatedBy: string;
	updated: string;
	organizations: string[]; // the names of those with some model of it
}

export interface ILlmGrant {
	providerId: Id;
	model: string;
}

// What pipelines receives of an organization
export interface ILlmProviderOfOrg {
	id: Id;
	name: string;
	type: LlmProviderType;
	url: string;
	encryptedKey: string;
	models: string[];
}

export interface ILlmProviderInput {
	name: string;
	type: LlmProviderType;
	url: string;
	key?: string; // (none: the one it has)
}

type StoredProvider = { id: Id; type: LlmProviderType; url: string; encryptedKey: string };

// the associated data of a key: admin_api and pipelines (admin/admin.go) must use the same one
export const llmKeyContext = (accountId: Id, providerId: Id): string => `account:${accountId}:llm:${providerId}`;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

// Its address, as it is kept. That of Bedrock may be only its region
const addressProblem = (type: string, url: string): string | null => {
	if (url.length > 255) return "The URL has more than 255 characters";
	if (type === "bedrock" && /^[a-z]{2}(-[a-z]+)+-\d$/.test(url)) return null;
	try {
		if (["http:", "https:"].includes(new URL(url).protocol)) return null;
	} catch {
		// (it is said below)
	}
	return "The URL of the provider is not valid";
};

// Those that work without a key: servers of one's own
const withoutKey = (type: string): boolean => type === "ollama";

const keyProblem = (type: string, key: string): string | null => {
	if (key === "") return withoutKey(type) ? null : "The API key of the provider is missing";
	return key.length > 4000 || !/^[\x21-\x7e]+$/.test(key) ? "The API key is not valid" : null;
};

// The input of a request, or what is wrong with it. saved: the provider being changed. Its key was given for its address: it
// is not sent to another one, which whoever changes it could be listening at
export const llmProviderInput = (body: unknown, saved?: StoredProvider): { input: ILlmProviderInput } | { problem: string } => {
	const raw = (body ?? {}) as Record<string, unknown>;
	const [name, type, url, key] = [text(raw.name), text(raw.type) as LlmProviderType, text(raw.url).replace(/\/+$/, ""), text(raw.key)];
	if (name === "" || name.length > 80) return { problem: "The name of the provider has from 1 to 80 characters" };
	if (!LLM_PROVIDER_TYPES.includes(type)) return { problem: `The type is one of: ${LLM_PROVIDER_TYPES.join(", ")}` };
	const wrongAddress = addressProblem(type, url);
	if (wrongAddress) return { problem: wrongAddress };
	if (saved && key === "" && saved.encryptedKey !== "" && (saved.type !== type || saved.url !== url)) {
		return { problem: "Write the API key again: the one saved is only sent to the address it was given for" };
	}
	if (!saved || key !== "" || saved.encryptedKey === "") {
		const wrongKey = keyProblem(type, key);
		if (wrongKey) return { problem: wrongKey };
	}
	return { input: { name, type, url, key: key || undefined } };
};

export const listLlmProviders = async (accountId: Id): Promise<ILlmProviderInfo[]> =>
	(
		await pool.query<ILlmProviderInfo>(
			`SELECT p.id, p.name, p.type, p.url, p.key_end AS "keyEnd", p.updated_by AS "updatedBy", p.updated,
				ARRAY(SELECT o.name::text FROM platform.org o WHERE EXISTS
					(SELECT 1 FROM platform.org_llm_model m WHERE m.org_id = o.id AND m.provider_id = p.id) ORDER BY o.name) AS organizations
			FROM platform.llm_provider p WHERE p.account_id = $1 ORDER BY p.id`,
			[accountId]
		)
	).rows;

export const getLlmProvider = async (accountId: Id, providerId: Id): Promise<StoredProvider | undefined> =>
	(
		await pool.query<StoredProvider>(
			`SELECT id, type, url, encrypted_key AS "encryptedKey" FROM platform.llm_provider WHERE account_id = $1 AND id = $2`,
			[accountId, providerId]
		)
	).rows[0];

export const llmProviderNameTaken = async (accountId: Id, name: string, except?: Id): Promise<boolean> =>
	(
		await pool.query("SELECT 1 FROM platform.llm_provider WHERE account_id = $1 AND name = $2 AND id IS DISTINCT FROM $3::uuid", [
			accountId,
			name,
			except ?? null,
		])
	).rows.length > 0;

// The organizations that use a provider are told to pipelines, which asks for them again
const orgsOfProvider = async (providerId: Id): Promise<Id[]> =>
	(await pool.query<{ id: Id }>("SELECT DISTINCT org_id AS id FROM platform.org_llm_model WHERE provider_id = $1", [providerId])).rows.map(
		(row) => row.id
	);
const tellPipelines = async (orgIds: Id[]): Promise<void> => {
	for (const orgId of orgIds) await natsClient.jsPublish("org", "update", orgId);
};

export const insertLlmProvider = async (accountId: Id, input: ILlmProviderInput, updatedBy: string): Promise<Id> => {
	const { id } = (await pool.query<{ id: Id }>("SELECT uuidv7() AS id")).rows[0];
	const key = input.key ?? "";
	await pool.query(
		`INSERT INTO platform.llm_provider (id, account_id, name, type, url, encrypted_key, key_end, updated_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		[id, accountId, input.name, input.type, input.url, key && encrypt(key, llmKeyContext(accountId, id)), key.slice(-4), updatedBy.slice(0, 255)]
	);
	return id;
};

export const updateLlmProvider = async (accountId: Id, providerId: Id, input: ILlmProviderInput, updatedBy: string): Promise<void> => {
	const { key } = input;
	await pool.query(
		`UPDATE platform.llm_provider SET name = $3, type = $4, url = $5, encrypted_key = COALESCE($6, encrypted_key),
			key_end = COALESCE($7, key_end), updated_by = $8, updated = NOW()
		WHERE account_id = $1 AND id = $2`,
		[
			accountId,
			providerId,
			input.name,
			input.type,
			input.url,
			key ? encrypt(key, llmKeyContext(accountId, providerId)) : null,
			key ? key.slice(-4) : null,
			updatedBy.slice(0, 255),
		]
	);
	await tellPipelines(await orgsOfProvider(providerId));
};

// (what was granted of it goes with it)
export const deleteLlmProvider = async (accountId: Id, providerId: Id): Promise<void> => {
	const orgIds = await orgsOfProvider(providerId);
	await pool.query("DELETE FROM platform.llm_provider WHERE account_id = $1 AND id = $2", [accountId, providerId]);
	await tellPipelines(orgIds);
};

// The models that a saved provider offers
export const modelsOfLlmProvider = (accountId: Id, provider: StoredProvider, refresh = false): Promise<ILlmModelList> =>
	getProviderLlmModels(
		{
			type: provider.type,
			url: provider.url,
			apiKey: () => (provider.encryptedKey ? decrypt(provider.encryptedKey, llmKeyContext(accountId, provider.id)) : ""),
		},
		[provider.id, provider.type, provider.url, provider.encryptedKey].join("|"),
		refresh
	);

// ── what each organization may use ───────────────────────────

// By organization, the providers with some model granted, the oldest first
export const llmProvidersOfOrgs = async (orgIds: Id[]): Promise<Map<Id, ILlmProviderOfOrg[]>> => {
	const result = await pool.query<ILlmProviderOfOrg & { orgId: Id }>(
		`SELECT m.org_id AS "orgId", p.id, p.name, p.type, p.url, p.encrypted_key AS "encryptedKey",
			array_agg(m.model::text ORDER BY m.position) AS models
		FROM platform.org_llm_model m JOIN platform.llm_provider p ON p.id = m.provider_id
		WHERE m.org_id = ANY($1::uuid[]) GROUP BY m.org_id, p.id ORDER BY p.id`,
		[orgIds]
	);
	const byOrg = new Map<Id, ILlmProviderOfOrg[]>(orgIds.map((id): [Id, ILlmProviderOfOrg[]] => [id, []]));
	for (const { orgId, ...provider } of result.rows) byOrg.get(orgId).push(provider);
	return byOrg;
};

const uniqueGrants = (grants: ILlmGrant[]): ILlmGrant[] =>
	Array.from(
		new Map(
			grants
				.map(({ providerId, model }) => ({ providerId, model: model.trim() }))
				.filter(({ model }) => model !== "")
				.map((grant) => [`${grant.providerId} ${grant.model}`, grant])
		).values()
	);

// Whether some grant is of a provider that is not of the account
export const foreignGrant = async (accountId: Id, grants: ILlmGrant[] = []): Promise<boolean> => {
	const ids = Array.from(new Set(grants.map((grant) => grant.providerId)));
	const known = await pool.query("SELECT 1 FROM platform.llm_provider WHERE account_id = $1 AND id = ANY($2::uuid[])", [accountId, ids]);
	return known.rows.length !== ids.length;
};

export const setOrgLlmModels = async (orgId: Id, grants: ILlmGrant[]): Promise<void> => {
	const unique = uniqueGrants(grants);
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("DELETE FROM platform.org_llm_model WHERE org_id = $1", [orgId]);
		await client.query(
			`INSERT INTO platform.org_llm_model (org_id, provider_id, model, position)
			SELECT $1, g.provider_id, g.model, g.position
			FROM unnest($2::uuid[], $3::text[]) WITH ORDINALITY AS g(provider_id, model, position)`,
			[orgId, unique.map((g) => g.providerId), unique.map((g) => g.model)]
		);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK").catch((): undefined => undefined);
		throw error;
	} finally {
		client.release();
	}
};

// The models of an organization, without anything of the keys
export const modelsOfOrg = async (orgId: Id): Promise<{ provider: string; type: LlmProviderType; model: string; use: LlmModelUse }[]> =>
	(await llmProvidersOfOrgs([orgId])).get(orgId).flatMap(({ name, type, models }) => models.map((model) => ({ provider: name, type, model, use: llmModelUse(model) })));

// The models an editor chooses from in the nodes of AI: those granted, with what their providers say of them. One that its
// provider does not list (or that could not be asked) is there all the same
export const chatModelsOfOrg = async (accountId: Id, orgId: Id, refresh = false): Promise<ILlmModelInfo[]> => {
	const providers = (await llmProvidersOfOrgs([orgId])).get(orgId);
	const lists = await Promise.all(
		providers.map(async (provider) => {
			const offered = new Map((await modelsOfLlmProvider(accountId, provider, refresh)).models.map((m) => [m.id, m]));
			return provider.models.filter((id) => llmModelUse(id) === "chat").map((id) => offered.get(id) ?? { id, name: id, supportsTools: null });
		})
	);
	// (the same id in two providers is the model of the first one)
	const byId = new Map<string, ILlmModelInfo>();
	for (const model of lists.flat()) if (!byId.has(model.id)) byId.set(model.id, model);
	return Array.from(byId.values());
};

// ── the models of a pipeline ─────────────────────────────────

const NAMES_OPENAI_WITH_PREFIX = /openrouter\.ai|api\.groq\.com/i;

// Whether an organization has the model of a node, which may be written as before, "<type>:<id>" (pipelines, common/llm.go:
// the same rule)
export const hasLlmModel = (providers: ILlmProviderOfOrg[], model: string): boolean => {
	const [, prefix, id] = /^(openai|anthropic|google|gemini|ollama|azure|deepseek|bedrock):(.+)$/i.exec(model) ?? [];
	const type = prefix?.toLowerCase() === "gemini" ? "google" : prefix?.toLowerCase();
	return providers.some(
		(p) =>
			p.models.includes(model) ||
			(type === p.type && p.models.includes(id)) ||
			(type === "openai" && NAMES_OPENAI_WITH_PREFIX.test(p.url) && p.models.includes(`openai/${id}`))
	);
};

interface INodeWithModel {
	type?: string;
	name?: string;
	settings?: unknown;
}

const settingsOf = (node: INodeWithModel): Record<string, unknown> => {
	if (typeof node.settings !== "string") return (node.settings ?? {}) as Record<string, unknown>;
	try {
		return (JSON.parse(node.settings) ?? {}) as Record<string, unknown>;
	} catch {
		return {};
	}
};

// Why the nodes of a pipeline cannot have their models, or null
export const pipelineModelsProblem = async (orgId: Id, nodes: INodeWithModel[]): Promise<string | null> => {
	const asking = nodes.filter((node) => node.type === "AiAgent" || node.type === "Translator");
	if (asking.length === 0) return null;
	const providers = (await llmProvidersOfOrgs([orgId])).get(orgId);
	const none = !providers.some((p) => p.models.some((model) => llmModelUse(model) === "chat"));
	for (const node of asking) {
		if (none) return `The organization has no LLM model for the node "${node.name}": the administrator of its account grants them.`;
		const settings = settingsOf(node);
		for (const model of [text(settings.llmModel), node.type === "AiAgent" ? text(settings.imageModel) : ""]) {
			if (model !== "" && !hasLlmModel(providers, model)) {
				return `The model ${model} of the node "${node.name}" is not among those of the organization: choose another one, or ask the administrator of its account for it.`;
			}
		}
	}
	return null;
};

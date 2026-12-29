// The LLM and data providers of the accounts (admin_api: components/provider).
//
// "openai" is any OpenAI-compatible API: OpenAI itself, OpenRouter (one
// key for the models of OpenAI, Anthropic, Google, Meta, Mistral,
// DeepSeek...), Groq, vLLM, LM Studio...

export const LLM_PROVIDER_TYPE_OPTIONS = [
    { label: "OpenAI-compatible (OpenAI, OpenRouter, Groq, vLLM...)", value: "openai" },
    { label: "Anthropic", value: "anthropic" },
    { label: "Google Gemini", value: "google" },
    { label: "Ollama", value: "ollama" },
    { label: "Azure OpenAI", value: "azure" },
    { label: "DeepSeek", value: "deepseek" },
    { label: "AWS Bedrock", value: "bedrock" },
];

// The URL a provider type usually has, offered when the type changes.
export const LLM_PROVIDER_DEFAULT_URLS: Record<string, string> = {
    openai: "https://api.openai.com/v1",
    anthropic: "https://api.anthropic.com",
    google: "https://generativelanguage.googleapis.com",
    ollama: "http://ollama:11434",
    azure: "https://YOUR-RESOURCE.openai.azure.com",
    deepseek: "https://api.deepseek.com",
    // its region is in the URL (or the URL is just the region); the key is a Bedrock API key
    bedrock: "https://bedrock-runtime.us-east-1.amazonaws.com",
};

export const isDefaultLlmProviderUrl = (url: string): boolean =>
    url === "" ||
    Object.values(LLM_PROVIDER_DEFAULT_URLS).includes(url);

export interface ILlmModelInfo {
    id: string;
    name: string;
    contextLength?: number;
    inputPricePerMTokens?: number;
    outputPricePerMTokens?: number;
    supportsTools: boolean | null;
}

export interface ILlmModelList {
    providerType: string;
    listed: boolean;
    error?: string;
    models: ILlmModelInfo[];
}

// A LLM provider of an account
export interface ILlmProvider {
    id: Id;
    name: string;
    type: string;
    url: string;
    keyEnd: string; // the last characters of its key ("": it has none)
    updatedBy: string;
    updated: string;
    organizations: string[]; // the names of those with some model of it
}

// A model that an organization may use
export interface ILlmGrant {
    providerId: Id;
    model: string;
}

// It transcribes or speaks: it is not to talk to (admin_api, llmModelUse; pipelines, common/llm.go)
export const isVoiceModel = (id: string): boolean => /transcribe|whisper|(^|[-/])tts(-|$)/i.test(id);

export interface IGeoProviderKey {
    provider: string;
    label: string;
    set: boolean;
    keyEnd?: string;
    updatedBy?: string;
    updatedAt?: string;
    organizations: string[]; // the names of those that may use it
}

// what each key of a data provider is for, and where it is asked for
export const GEO_PROVIDER_HELP: Record<string, { use: string; url: string }> = {
    aemet: { use: "Observation of the stations and warnings of Spain (Weather node)", url: "https://opendata.aemet.es/centrodedescargas/altaUsuario" },
    openmeteo: { use: "Open-Meteo for commercial use (without a key, only non-commercial use)", url: "https://open-meteo.com/en/pricing" },
    meteofrance: { use: "AROME of Météo-France", url: "https://portail-api.meteofrance.fr" },
    cds: { use: "ERA5 reanalysis of the Copernicus Climate Data Store", url: "https://cds.climate.copernicus.eu" },
};

export const formatLlmModelLabel = (m: ILlmModelInfo): string => {
    const details: string[] = [];
    if (m.name && m.name !== m.id) details.push(m.name);
    if (m.contextLength) details.push(`${Math.round(m.contextLength / 1000)}k ctx`);
    if (m.inputPricePerMTokens !== undefined && m.outputPricePerMTokens !== undefined) {
        details.push(`$${m.inputPricePerMTokens}/$${m.outputPricePerMTokens} per M tokens`);
    }
    return details.length ? `${m.id} — ${details.join(", ")}` : m.id;
};

import { loadConnection } from "../config";
import { listModels } from "../model/model-list";
import { PROVIDER_NAMES, type ProviderName } from "../model/providers";
import { readVariable, type Environment } from "../settings";
import type { Choice } from "./commands";
import { findTarget } from "./key-targets";

type Service = {
  provider: ProviderName;
  apiKey?: string;
  baseUrl?: string;
  /** What comes before a model's name in AI_MODEL. */
  prefix: string;
  description: string;
};

/** The services that the settings have a key for, or that a known model uses. */
function services(env: Environment, known: string[]): Service[] {
  const connect = (model: string) => {
    try {
      return loadConnection({ ...env, AI_MODEL: model });
    } catch {
      return undefined; // Its key or its address is missing.
    }
  };
  const hasGateway = readVariable(env, "BASE_URL") !== undefined;
  const gateway = hasGateway ? connect("any") : undefined;
  const others = PROVIDER_NAMES.flatMap((provider): Service[] => {
    // With a gateway, Anthropic's models are reached through that.
    if (provider === "anthropic" && hasGateway) return [];
    const prefix = `${provider}:`;
    const connection = connect(`${prefix}any`);
    const isUsed =
      connection?.apiKey ||
      connection?.baseUrl ||
      known.some((model) => model.startsWith(prefix));
    if (!connection || !isUsed) return [];
    const { apiKey, baseUrl } = connection;
    const description = findTarget(provider).label;
    return [{ provider, apiKey, baseUrl, prefix, description }];
  });
  if (!gateway) return others;
  const { provider, apiKey, baseUrl } = gateway;
  return [
    { provider, apiKey, baseUrl, prefix: "", description: "your gateway" },
    ...others,
  ];
}

async function modelsOf(service: Service): Promise<Choice[] | undefined> {
  const { provider, prefix, description } = service;
  const models = await listModels(provider, service).catch(() => undefined);
  // A gateway mixes the models of many makers, so their names keep them together.
  const ordered = prefix ? models : models?.toSorted();
  return ordered?.map((model) => ({ value: prefix + model, description }));
}

/** The models that the user's services offer, for the menu of /model. */
export class ListedModels {
  choices: Choice[] = [];
  /** The lists that were loaded, by service, so that each is asked for once. */
  private readonly loaded = new Map<string, Choice[]>();

  /** A service that does not answer is left out, and asked again the next time. */
  async load(env: Environment, known: string[]): Promise<void> {
    const lists = await Promise.all(
      services(env, known).map(async (service) => {
        const id = JSON.stringify(service);
        const list = this.loaded.get(id) ?? (await modelsOf(service));
        if (list) this.loaded.set(id, list);
        return list ?? [];
      }),
    );
    this.choices = lists.flat();
  }
}

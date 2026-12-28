import {
  checkedUrl,
  connectionProblem,
  DEFAULT_MODEL,
  loadConfig,
} from "../config";
import { readSettings, saveSettings, type SettingChanges } from "../env-file";
import { errorMessage } from "../errors";
import { COMMAND, environmentFile } from "../installed";
import { configureLogger } from "../logger";
import { requestModel } from "../model/client";
import { freeModels, rankedFreeModels } from "../model/free-models";
import { KeyRefused, listModels } from "../model/model-list";
import { isProviderName } from "../model/providers";
import { readVariable, type Environment } from "../settings";
import {
  findTarget,
  FREE_RANKING,
  masked,
  TARGETS,
  type Target,
} from "./key-targets";
import { terminalQuestions, type Questions } from "./questions";

const MAX_SHOWN = 15;
const TEST_TIMEOUT_MS = 60_000;

const FREE_NOTICE = `They cost nothing, but have limits:
- OpenRouter allows 20 requests a minute and 50 a day, or 1000 a day once you have bought
  credits for $10. One message often takes several requests.
- Some of the services behind them may keep what you send and train on it. So do not use
  them for private files, or forbid it first at https://openrouter.ai/settings/privacy
`;

export type SetupOptions = {
  /** Read for what is there already, and updated with what is saved. */
  env: Environment;
  /** Where it is saved. */
  file: string;
  questions: Questions;
  /** The provider, if the user has named it already. */
  provider?: string;
};

const isYes = (answer: string, fallback: boolean): boolean =>
  answer ? /^y(es)?$/i.test(answer) : fallback;

async function chooseTarget({ env, questions }: SetupOptions): Promise<Target> {
  const lines = TARGETS.map(({ label, keyName }, index) => {
    const isSet = keyName !== undefined && readVariable(env, keyName);
    return `${String(index + 1).padStart(4)}  ${label}${isSet ? "  [key is set]" : ""}`;
  });
  questions.say(`Whose models do you want to use?\n\n${lines.join("\n")}\n`);
  for (;;) {
    const answer = (await questions.ask("Number or name: ")).toLowerCase();
    const target =
      TARGETS[Number(answer) - 1] ?? TARGETS.find(({ id }) => id === answer);
    if (target) return target;
    questions.say(`Please type a number from 1 to ${TARGETS.length}.`);
  }
}

/**
 * While BASE_URL is set, `anthropic:` models go to the gateway, so a key for
 * Anthropic itself would never be used.
 */
async function leaveGateway(
  { env, file, questions }: SetupOptions,
  changes: SettingChanges,
): Promise<void> {
  const address = readVariable(env, "BASE_URL");
  if (!address) return;
  if ((await readSettings(file)).BASE_URL !== env.BASE_URL)
    throw new Error(
      "BASE_URL is set in your shell, which sends Anthropic's models to that gateway. Unset it there first.",
    );
  try {
    // Would the other models that are named in the settings still work?
    loadConfig({
      ...env,
      BASE_URL: undefined,
      AI_MODEL: "anthropic:any",
      ANTHROPIC_API_KEY: "any",
    });
  } catch (error) {
    throw new Error(
      `BASE_URL is set to ${address}, so Anthropic's models go to that gateway. It is still needed by AI_FALLBACK_MODELS or JUDGE_MODEL: ${errorMessage(error)}`,
    );
  }
  questions.say(
    `BASE_URL is set to ${address}, so Anthropic's models go to that gateway.\nTo use a key from Anthropic, BASE_URL has to be taken out of ${file}.\nModels without a provider in their name then stop working.`,
  );
  if (!isYes(await questions.ask("Take it out? [y/N] "), false))
    throw new Error("Nothing was changed.");
  changes.BASE_URL = undefined;
}

async function askDetails(
  target: Target,
  { env, questions }: SetupOptions,
  changes: SettingChanges,
): Promise<void> {
  for (const { name, question, optional, isUrl, ...detail } of target.details)
    for (;;) {
      const fallback = readVariable(env, name) ?? detail.fallback;
      const hint = fallback ? ` [${fallback}]` : "";
      const answer = await questions.ask(`${question}${hint}: `);
      const value = answer || fallback;
      if (!value && optional) break;
      try {
        if (!value) throw new Error("This is needed.");
        if (isUrl) checkedUrl(name, value);
      } catch (error) {
        questions.say(errorMessage(error));
        continue;
      }
      if (value !== env[name]) changes[name] = value;
      break;
    }
}

async function askKey(
  target: Target,
  { env, questions }: SetupOptions,
  changes: SettingChanges,
): Promise<void> {
  const { keyName, keyOptional, hint } = target;
  if (!keyName) return;
  if (hint)
    questions.say(hint.startsWith("https:") ? `Get a key at ${hint}` : hint);
  const current = changes[keyName] ?? readVariable(env, keyName);
  const keep = current ? `, or Enter to keep ${masked(current)}` : "";
  for (;;) {
    const key = await questions.ask(`Key (not shown${keep}): `, {
      hidden: true,
    });
    if (/[^\x21-\x7e]/.test(key))
      questions.say("A key has no spaces or special characters. Try again.");
    else if (key) {
      questions.say(`Got a key with ${key.length} characters.`);
      changes[keyName] = key;
      return;
    } else if (current || keyOptional) return;
    else questions.say("A key is needed. Ctrl-C stops.");
  }
}

/** Undefined if the provider does not list its models. Asks again for a wrong key. */
async function findModels(
  target: Target,
  options: SetupOptions,
  changes: SettingChanges,
): Promise<string[] | undefined> {
  const { env, questions } = options;
  const { id, keyName } = target;
  const isGateway = id === "gateway";
  const urlName = isGateway
    ? "BASE_URL"
    : `${id.toUpperCase().replaceAll("-", "_")}_BASE_URL`;
  for (;;) {
    const now = { ...env, ...changes };
    const baseUrl = readVariable(now, urlName);
    try {
      return await listModels(isProviderName(id) ? id : "anthropic", {
        apiKey: keyName && readVariable(now, keyName),
        baseUrl: baseUrl && checkedUrl(urlName, baseUrl),
        signal: questions.signal,
      });
    } catch (error) {
      if (questions.signal.aborted) throw questions.signal.reason;
      // Its list may need other rights. The request that follows tests the key.
      if (isGateway) return undefined;
      questions.say(
        error instanceof KeyRefused
          ? error.message
          : `The list of models could not be loaded: ${errorMessage(error)}`,
      );
      if (!(error instanceof KeyRefused) || !keyName) return undefined;
      await askKey(target, options, changes);
    }
  }
}

/** Without a key for the ranking, or if it fails, in the order of OpenRouter. */
async function findFreeModels(
  models: string[] = [],
  { env, questions }: SetupOptions,
  changes: SettingChanges,
): Promise<string[]> {
  const keyName = FREE_RANKING.keyName!;
  const now = { ...env, ...changes };
  const apiKey = readVariable(now, keyName);
  if (!apiKey) return freeModels(models);
  const baseUrl = readVariable(now, "FREE_LLM_ROUTER_BASE_URL");
  try {
    const ranked = await rankedFreeModels({
      apiKey,
      baseUrl: baseUrl && checkedUrl("FREE_LLM_ROUTER_BASE_URL", baseUrl),
      signal: questions.signal,
    });
    return freeModels(models, ranked);
  } catch (error) {
    if (questions.signal.aborted) throw questions.signal.reason;
    if (error instanceof KeyRefused) delete changes[keyName];
    questions.say(
      `The free models are shown without a ranking: ${errorMessage(error)}`,
    );
    return freeModels(models);
  }
}

async function chooseModel(
  models: string[] | undefined,
  { say, ask }: Questions,
): Promise<string> {
  if (!models?.length) {
    for (;;) {
      const model = await ask("Name of the model: ");
      if (model) return model;
    }
  }
  let shown: string[] = [];
  const show = (found: string[]): void => {
    shown = found.slice(0, MAX_SHOWN);
    const lines = shown.map(
      (model, index) => `${String(index + 1).padStart(4)}  ${model}`,
    );
    const more = found.length - shown.length;
    if (more > 0) lines.push(`      and ${more} more`);
    say(`\n${lines.join("\n")}\n`);
  };
  show(models);
  for (;;) {
    const answer = await ask("Number, name, or a word to search for: ");
    if (!answer) continue;
    const chosen = shown[Number(answer) - 1];
    if (chosen) return chosen;
    if (models.includes(answer)) return answer;
    const found = models.filter((model) =>
      model.toLowerCase().includes(answer.toLowerCase()),
    );
    if (found.length > 0) show(found);
    else if (isYes(await ask("Not in the list. Use it anyway? [y/N] "), false))
      return answer;
  }
}

/** A real request: only that shows that the key, the model and the account work. */
async function testModel(env: Environment, signal: AbortSignal): Promise<void> {
  const config = loadConfig({
    ...env,
    AI_FALLBACK_MODELS: undefined,
    JUDGE_MODEL: undefined,
  });
  await requestModel(
    {
      ...config,
      maxRetries: Math.min(config.maxRetries, 1),
      requestTimeoutMs: Math.min(config.requestTimeoutMs, TEST_TIMEOUT_MS),
    },
    {
      system: "Answer as briefly as you can.",
      messages: [
        { role: "user", content: [{ type: "text", text: "Reply with OK." }] },
      ],
      tools: [],
      signal,
      requestId: crypto.randomUUID(),
    },
  );
}

const listOf = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** Which model is used from now on, and which ones /model offers. */
async function chooseUse(
  id: string,
  { env, questions }: SetupOptions,
  changes: SettingChanges,
): Promise<void> {
  const next = { ...env, ...changes };
  const current = readVariable(env, "AI_MODEL") ?? DEFAULT_MODEL;
  if (current === id) return;
  const others = listOf(env.AI_MODELS);
  const currentWorks = !connectionProblem(env) && !connectionProblem(next);
  const isUsed =
    !currentWorks ||
    isYes(
      await questions.ask(
        `Use ${id} from now on, instead of ${current}? [Y/n] `,
      ),
      true,
    );
  const offered = isUsed ? (currentWorks ? current : undefined) : id;
  if (offered && !others.includes(offered))
    changes.AI_MODELS = [...others, offered].join(",");
  if (!isUsed) return;
  changes.AI_MODEL = id;
  for (const name of ["CONTEXT_TOKENS", "TOOL_CALLS"])
    if (readVariable(env, name))
      questions.say(
        `${name} was set for ${current}. Check whether it fits ${id}.`,
      );
}

/** Saves, and tells what the user's shell sets to something else. */
async function save(
  { env, file, questions }: SetupOptions,
  changes: SettingChanges,
): Promise<void> {
  const before = await readSettings(file);
  await saveSettings(file, changes);
  for (const [name, value] of Object.entries(changes)) {
    const isFromShell = env[name] !== undefined && env[name] !== before[name];
    if (isFromShell)
      questions.say(
        `${name} is also set in your shell. That one counts until you unset it.`,
      );
    else if (value === undefined) delete env[name];
    else env[name] = value;
  }
}

/** Asks for a key and a model, tries them, and saves them. */
export async function setUp(options: SetupOptions): Promise<void> {
  const { env, file, questions, provider } = options;
  const chosen = provider
    ? findTarget(provider.toLowerCase())
    : await chooseTarget(options);
  const isFree = chosen.id === "free";
  const target = isFree ? findTarget("openrouter") : chosen;
  const changes: SettingChanges = {};
  questions.say(`\n${chosen.label}`);
  if (isFree) questions.say(FREE_NOTICE);
  if (target.id === "anthropic") await leaveGateway(options, changes);
  await askDetails(target, options, changes);
  await askKey(target, options, changes);

  if (isFree) await askKey(FREE_RANKING, options, changes);

  const load = async (): Promise<string[] | undefined> => {
    const found = await findModels(target, options, changes);
    return isFree ? findFreeModels(found, options, changes) : found;
  };
  let models = await load();
  let id = "";
  for (let isReady = false; !isReady;) {
    if (!id) {
      const model = await chooseModel(models, questions);
      id = target.id === "gateway" ? model : `${target.id}:${model}`;
    }
    questions.say(`Trying ${id} with a short request…`);
    try {
      await testModel({ ...env, ...changes, AI_MODEL: id }, questions.signal);
      questions.say("It works.");
      break;
    } catch (error) {
      if (questions.signal.aborted) throw questions.signal.reason;
      questions.say(`That did not work: ${errorMessage(error)}`);
    }
    questions.say(
      "\n   1  type the key again\n   2  choose another model\n   3  save it anyway\n   4  stop, and change nothing\n",
    );
    switch (await questions.ask("Number: ")) {
      case "1":
        await askKey(target, options, changes);
        models = await load();
        break;
      case "2":
        id = "";
        break;
      case "3":
        isReady = true;
        break;
      case "4":
        throw new Error("Nothing was changed.");
    }
  }

  await chooseUse(id, options, changes);
  await save(options, changes);
  questions.say(
    `Saved in ${file}, which only you can read.\nAdd more keys with \`${COMMAND} setup\`; \`${COMMAND} keys\` lists them. /model switches between models.\n`,
  );
}

/** `raharness setup [provider]`, and the first start. */
export async function runSetup(provider?: string): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(
      `Setup asks questions, so it needs a terminal. Without one, set the variables in ${environmentFile()} or the environment.`,
    );
  configureLogger(Bun.env.LOG_FILE);
  using questions = terminalQuestions();
  await setUp({
    env: Bun.env,
    file: environmentFile(),
    questions,
    provider,
  });
}

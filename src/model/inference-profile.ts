/**
 * Amazon Bedrock lists some models under a name that it does not accept in a
 * request: they need an inference profile, whose name has a prefix. Only its
 * answer tells which ones, so such a request is sent again with that name.
 */
const NEEDS_PROFILE = /on-demand throughput isn.t supported/i;
const PREFIX = "global.";

/** Models that worked with the prefix, so that the next request starts with it. */
const withPrefix = new Set<string>();

function parseBody(init?: RequestInit): { model?: unknown } {
  try {
    return JSON.parse(String(init?.body)) ?? {};
  } catch {
    return {};
  }
}

/** For requests with the model's name in the body, as in Anthropic's protocol. */
export function withInferenceProfiles(send: typeof fetch): typeof fetch {
  const sendWithProfile = async (
    ...[input, init]: Parameters<typeof fetch>
  ): Promise<Response> => {
    const body = parseBody(init);
    const { model } = body;
    if (typeof model !== "string" || model.startsWith(PREFIX))
      return send(input, init);
    const known = `${input instanceof Request ? input.url : input} ${model}`;
    const retry = (): Promise<Response> =>
      send(input, {
        ...init,
        body: JSON.stringify({ ...body, model: PREFIX + model }),
      });
    if (withPrefix.has(known)) return retry();

    const response = await send(input, init);
    if (response.status !== 400) return response;
    if (!NEEDS_PROFILE.test(await response.clone().text())) return response;
    const second = await retry();
    // Not every model has such a profile. Then the first answer says more.
    if (second.status === 400 || second.status === 404) return response;
    if (second.ok) withPrefix.add(known);
    return second;
  };
  return Object.assign(sendWithProfile, { preconnect: send.preconnect });
}

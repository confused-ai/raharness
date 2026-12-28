import type { GatePassword } from "../gate/password";
import { listen } from "./events";
import { SIGN_IN_URL } from "./gate";

type Paused = { requestId: string };

/**
 * Gives the browser the password of its gate, which it then remembers until it
 * closes. An option of Chrome cannot do this, and others could read it there.
 */
export async function signIn(
  view: Bun.WebView,
  { user, password }: GatePassword,
): Promise<void> {
  const failed = Promise.withResolvers<never>();
  // Bun allows only one command at a time.
  let last: Promise<unknown> = Promise.resolve();
  const send = (method: string, params: Record<string, unknown>): void => {
    last = last.then(() => view.cdp(method, params)).catch(failed.reject);
  };
  listen<Paused>(view, "Fetch.requestPaused", ({ requestId }) =>
    send("Fetch.continueRequest", { requestId }),
  );
  listen<Paused>(view, "Fetch.authRequired", ({ requestId }) =>
    send("Fetch.continueWithAuth", {
      requestId,
      authChallengeResponse: {
        response: "ProvideCredentials",
        username: user,
        password,
      },
    }),
  );
  await view.cdp("Fetch.enable", {
    handleAuthRequests: true,
    patterns: [{ urlPattern: SIGN_IN_URL }],
  });
  await Promise.race([view.navigate(SIGN_IN_URL), failed.promise]);
  await last;
  await view.cdp("Fetch.disable");
  // Otherwise "back" on the first page would lead here.
  await view.cdp("Page.resetNavigationHistory");
}

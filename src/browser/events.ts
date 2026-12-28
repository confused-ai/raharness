/** Hears an event of Chrome. The types of Bun do not know what is in these. */
export const listen = <T>(
  view: Bun.WebView,
  name: `${string}.${string}`,
  hear: (data: T) => void,
): void =>
  view.addEventListener(name, (event) =>
    hear((event as unknown as { data: T }).data),
  );

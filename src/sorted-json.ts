/** Same for the same values, in whatever order their fields were written. */
export const sortedJson = (
  value: unknown,
  isLeftOut: (field: string) => boolean = () => false,
): string =>
  JSON.stringify(value, (field, part) => {
    if (isLeftOut(field)) return undefined;
    return typeof part === "object" && part !== null && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort())
      : part;
  });

/** The sites that a command wants to reach, as the model wrote them. */
export function sitesOf(input: unknown): string[] {
  const { sites } = (input ?? {}) as { sites?: unknown };
  return Array.isArray(sites) ? sites.map(String) : [];
}

export const hasSites = (input: unknown): boolean => sitesOf(input).length > 0;

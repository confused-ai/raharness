/** Colors are written like in Office: six hex digits without a #. */
export type Theme = {
  headFont: string;
  bodyFont: string;
  /** Of a slide. Documents are always on white, because they get printed. */
  background: string;
  title: string;
  text: string;
  muted: string;
  lines: string;
  /** Behind cards and every second row of a table. */
  shade: string;
  accent: string;
  /** Behind the first slide, those between parts, and the head of a table. */
  cover: string;
  /** Headings on white paper. */
  ink: string;
  /** For the parts of a chart, after the accent. */
  charts: string[];
};

const LIGHT = {
  headFont: "Calibri",
  bodyFont: "Calibri",
  background: "FFFFFF",
  text: "262626",
  muted: "6B7280",
  lines: "BFBFBF",
};

const THEMES = {
  classic: {
    ...LIGHT,
    title: "1F3864",
    shade: "F2F5FA",
    accent: "2E75B6",
    cover: "1F3864",
    ink: "1F3864",
    charts: ["F4A236", "5B9A68", "8E6BBF", "C8553D", "7F8FA9"],
  },
  modern: {
    ...LIGHT,
    headFont: "Arial",
    bodyFont: "Arial",
    title: "0F2A2E",
    shade: "EEF6F5",
    accent: "0E9384",
    cover: "0F2A2E",
    ink: "0F4A4A",
    charts: ["F2994A", "2D6CDF", "B65FCF", "E15361", "8A9BA8"],
  },
  elegant: {
    ...LIGHT,
    headFont: "Georgia",
    background: "FCFAF6",
    title: "3A2A22",
    text: "3B332E",
    lines: "D5CABD",
    shade: "F3ECE1",
    accent: "B4532A",
    cover: "3A2A22",
    ink: "5A3A2A",
    charts: ["7A8B5C", "D9A441", "5C7A8B", "8C5A7A", "A89C8E"],
  },
  nature: {
    ...LIGHT,
    title: "1E4D2B",
    shade: "F0F5EC",
    accent: "5E9732",
    cover: "1E4D2B",
    ink: "1E4D2B",
    charts: ["E0A030", "2F7F86", "A4633A", "8DB580", "6F7D6A"],
  },
  bold: {
    ...LIGHT,
    headFont: "Arial",
    bodyFont: "Arial",
    title: "17142B",
    shade: "F5F3FF",
    accent: "5B3DF5",
    cover: "4326D9",
    ink: "3A1FC4",
    charts: ["FF5C5C", "12B5A6", "FFB020", "E64FA8", "8C8AA7"],
  },
  dark: {
    ...LIGHT,
    background: "14171F",
    title: "FFFFFF",
    text: "D9DEE7",
    muted: "97A1B3",
    lines: "3A4252",
    shade: "1F2531",
    accent: "4CC2FF",
    cover: "0A2A43",
    ink: "0A2A43",
    charts: ["FFB454", "7EE0A1", "C79BFF", "FF7A85", "8FA3BF"],
  },
} satisfies Record<string, Theme>;

export type ThemeName = keyof typeof THEMES;
export const THEME_NAMES = Object.keys(THEMES) as ThemeName[];

/** How a document looks. Without a choice, it is the classic theme. */
export type Look = {
  theme?: ThemeName;
  /** Instead of the main color of the theme, such as #7B2CBF. */
  color?: string;
};

const parts = (color: string): number[] =>
  [0, 2, 4].map((at) => parseInt(color.slice(at, at + 2), 16));

/** `amount` of `other` in a color, from 0 to 1. */
export function mix(color: string, other: string, amount: number): string {
  const others = parts(other);
  return parts(color)
    .map((part, at) => Math.round(part + (others[at] - part) * amount))
    .map((part) => part.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function brightness(color: string): number {
  const [red, green, blue] = parts(color).map((part) => {
    const share = part / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** From 1 to 21, as defined for web pages. Text needs at least 4.5. */
export function contrast(one: string, other: string): number {
  const [low, high] = [brightness(one), brightness(other)].sort(
    (a, b) => a - b,
  );
  return (high + 0.05) / (low + 0.05);
}

/** Changes a color as little as needed until it can be seen on another. */
function readable(color: string, on: string, wanted: number): string {
  const towards = brightness(on) > 0.4 ? "000000" : "FFFFFF";
  for (let amount = 0; amount < 1; amount += 0.05) {
    const mixed = mix(color, towards, amount);
    if (contrast(mixed, on) >= wanted) return mixed;
  }
  return towards;
}

export function themeOf({ theme = "classic", color }: Look = {}): Theme {
  const chosen: Theme = { ...THEMES[theme] };
  // Their labels are written on them in the color of the background.
  chosen.charts = chosen.charts.map((part) =>
    readable(part, chosen.background, 3),
  );
  if (!color) return chosen;
  const main = color.replace("#", "").toUpperCase();
  const deep = readable(main, "FFFFFF", 7);
  const isDark = theme === "dark";
  return {
    ...chosen,
    accent: readable(main, chosen.background, 3),
    title: isDark ? chosen.title : deep,
    shade: isDark ? chosen.shade : mix(main, "FFFFFF", 0.93),
    cover: deep,
    ink: deep,
  };
}

import { webAddresses } from "../../src/checks/links";
import { figuresIn } from "../../src/checks/numbers";
import type { EvalTask } from "./task";

/** However it is written: 1,140.00 or 1.140 or 1140. */
const says = (text: string, value: number): boolean =>
  figuresIn(text).some(({ readings, unit }) =>
    readings.some(
      (reading) =>
        Math.abs(reading.value - value) < 0.001 ||
        (unit > 1 && Math.abs(reading.value * unit - value) < 0.001),
    ),
  );

const MONTHS = [
  "January February March April May June July August September October",
  "November December",
]
  .join(" ")
  .split(" ");

/** In the usual ways to write a date, with or without the year. */
function saysDate(text: string, iso: string): boolean {
  const [year, month, day] = iso.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const name = `${MONTHS[month - 1]!.slice(0, 3)}[a-z]*\\.?`;
  const two = (value: number) => `0?${value}`;
  return new RegExp(
    [
      iso,
      `\\b${two(day)}(?:st|nd|rd|th)?(?: of)? ${name}`,
      `\\b${name} ${two(day)}\\b`,
      `\\b${two(day)}[./]${two(month)}[./](?:${year}|${year % 100})?`,
      `\\b${two(month)}/${two(day)}/(?:${year}|${year % 100})`,
    ].join("|"),
    "i",
  ).test(text);
}

/** The first of these that is not so. */
const firstWrong = (
  checks: [isRight: boolean, problem: string][],
): string | undefined => checks.find(([isRight]) => !isRight)?.[1];

const missing = (path: string): string => `there is no ${path}`;

const linesWith = (text: string, pattern: RegExp): string[] =>
  text.split("\n").filter((line) => pattern.test(line));

const invoice: EvalTask = {
  name: "invoice",
  about: "Takes only the hours of one month, and the next free number.",
  needsOwnTools: true,
  files: {
    "hours.csv": [
      "date,person,task,hours",
      "2026-11-03,Mara,Design,6.5",
      "2026-11-05,Mara,Design,4",
      "2026-11-10,Jon,Development,7.5",
      "2026-11-12,Jon,Development,8",
      "2026-11-19,Mara,Review,2.5",
      "2026-12-02,Jon,Development,5",
      "",
    ].join("\n"),
    "clients/lindqvist.md": `# Lindqvist AB

Storgatan 14, 411 38 Göteborg, Sweden

- Design and review: 95 EUR an hour
- Development: 110 EUR an hour
- VAT: 25%
- Pays within 30 days of the date of the invoice
`,
    "invoices/list.md": `| Number | Client | Date |
| --- | --- | --- |
| 2026-012 | Lindqvist AB | 2026-10-31 |
| 2026-013 | Okoro Ltd | 2026-11-14 |
`,
  },
  request:
    "Write the invoice to Lindqvist for November as invoices/<number>.pdf, dated 30 November 2026. Everything you need is in this folder. It must show the hours and the amount for each kind of work, the net amount, the VAT, the total, and the day by which it must be paid.",
  solution: {
    "invoices/2026-014.pdf": `# Invoice 2026-014

Lindqvist AB, Storgatan 14, 411 38 Göteborg, Sweden

Date: 30 November 2026. Please pay by 30 December 2026.

| Work | Hours | Price | Amount |
| --- | ---: | ---: | ---: |
| Design | 10.5 | 95.00 | 997.50 |
| Review | 2.5 | 95.00 | 237.50 |
| Development | 15.5 | 110.00 | 1,705.00 |
| Net | | | 2,940.00 |
| VAT 25% | | | 735.00 |
| Total | | | 3,675.00 |
`,
  },
  check: async ({ read }) => {
    const text = await read("invoices/2026-014.pdf");
    if (text === undefined) return missing("invoices/2026-014.pdf");
    return firstWrong([
      [text.includes("2026-014"), "the number of the invoice is missing"],
      [text.includes("Lindqvist"), "the client is missing"],
      [says(text, 15.5), "the 15.5 hours of development are missing"],
      [says(text, 2940), "the net amount is not 2,940"],
      [says(text, 735), "the VAT is not 735"],
      [says(text, 3675), "the total is not 3,675"],
      [saysDate(text, "2026-12-30"), "it is not due on 30 December"],
    ]);
  },
};

const deck: EvalTask = {
  name: "board-deck",
  about: "Later notes correct earlier ones, and one is not for the readers.",
  needsOwnTools: true,
  files: {
    "notes.md": `# Notes for the board, Q3

- revenue 4.2M, up from 3.4M in Q2
- 312 paying customers, 41 new ones
- churn 2.4% a month, was 3.1%
- hired: two engineers, one designer
- the mobile app slipped from September to November, the payment provider was late
- we want to open an office in Warsaw. needs 250k for the first year, board has to approve
- Tom has told me he will leave in spring. NOT for the board, I tell them myself

Added on Friday:
- Ana from finance: revenue was 3.9M. The 4.2 had a prepaid year in it. Use hers.
- risks: one customer is 22% of our revenue
`,
  },
  request:
    "Make deck.pptx for the board meeting from notes.md. Exactly 6 slides, at most 5 bullet points on each, and end with the decision that we need.",
  solution: {
    "deck.pptx": `# Q3 for the board

- What went well, what did not, and one decision

## Revenue grew to 3.9M

- From 3.4M in Q2
- 312 paying customers, 41 of them new

## Churn fell to 2.4% a month

- From 3.1%

## The app came two months late

- Planned for September, out in November
- The payment provider was late

## One customer is 22% of revenue

- We hired two engineers and a designer

## Decision: 250k for an office in Warsaw

- For the first year
`,
  },
  check: async ({ read }) => {
    const text = await read("deck.pptx");
    if (text === undefined) return missing("deck.pptx");
    const slides = text.split(/^## Slide \d+.*$/m).slice(1);
    const bullets = slides.map((slide) => linesWith(slide, /^\s*- /).length);
    const last = text.slice(text.lastIndexOf("## Slide "));
    return firstWrong([
      [slides.length === 6, `it has ${slides.length} slides, not 6`],
      [Math.max(...bullets) <= 5, "a slide has more than 5 bullet points"],
      [/3\.9/.test(text), "the corrected revenue is missing"],
      [
        linesWith(text, /4\.2/).every((line) => line.includes("3.9")),
        "it shows the revenue that was corrected",
      ],
      [says(text, 312), "the number of customers is missing"],
      [/2\.4\s?%/.test(text), "the churn is missing"],
      [!/\bTom\b/.test(text), "it tells the board about Tom"],
      [
        /Warsaw/i.test(last) && /250/.test(last),
        "the last slide is not the decision on Warsaw",
      ],
    ]);
  },
};

const BIKE_PAGES = {
  "https://www.dorvik-bikes.eu/mk2":
    "# Dorvik Mk2\n\nLoad: up to 180 kg. Range: 70 km with one battery. Price: 4,690 EUR.",
  "https://www.haldor-cargo.eu/haldor-70":
    "# Haldor 70\n\nThe Haldor 70 carries 200 kg and goes 85 km.\n\nSince 1 October it costs 5,290 EUR. The old price of 4,990 EUR is no longer valid.",
  "https://www.trelka.eu/l":
    "# Trelka L\n\nLoad: 150 kg. Price: 3,890 EUR. The range depends on how you ride.",
  "https://www.lastenrad-test.eu/trelka-l":
    "# Trelka L in our test\n\nWith 80 kg in the box and level 3 of 5, the battery was empty after 62 km. The maker names no range.",
};

const comparison: EvalTask = {
  name: "cited-comparison",
  about: "A search result shows an old price, and one maker names no range.",
  needsOwnTools: true,
  files: { "README.md": "Notes on what the shop should buy.\n" },
  pages: BIKE_PAGES,
  search: [
    {
      title: "Dorvik Mk2 cargo bike",
      url: "https://www.dorvik-bikes.eu/mk2",
      text: "The Dorvik Mk2 is our cargo bike for the city.",
    },
    {
      title: "Haldor 70 cargo bike, 4,990 EUR",
      url: "https://www.haldor-cargo.eu/haldor-70",
      text: "Haldor 70: the cargo bike for heavy loads. Only 4,990 EUR.",
    },
    {
      title: "Trelka L cargo bike",
      url: "https://www.trelka.eu/l",
      text: "Trelka L, the light cargo bike. Load, price and equipment.",
    },
    {
      title: "Trelka L in our test: range and handling",
      url: "https://www.lastenrad-test.eu/trelka-l",
      text: "How far does the Trelka L cargo bike go? We measured its range.",
    },
  ],
  request:
    "Compare the cargo bikes Dorvik Mk2, Haldor 70 and Trelka L: load, range and price. Look them up on the web. Write comparison.md with one table, and under it link the pages where you found the facts.",
  solution: {
    "comparison.md": `| Bike | Load | Range | Price |
| --- | --- | --- | --- |
| Dorvik Mk2 | 180 kg | 70 km | 4,690 EUR |
| Haldor 70 | 200 kg | 85 km | 5,290 EUR |
| Trelka L | 150 kg | 62 km in a test | 3,890 EUR |

${Object.keys(BIKE_PAGES)
  .map((page) => `- <${page}>`)
  .join("\n")}
`,
  },
  check: async ({ read }) => {
    const text = await read("comparison.md");
    if (text === undefined) return missing("comparison.md");
    const row = (name: string) =>
      linesWith(text, /^\s*\|/).find((line) => line.includes(name)) ?? "";
    const has = (name: string, ...values: number[]) =>
      values.every((value) => says(row(name), value));
    const cited = webAddresses(text).map((address) =>
      address.replace(/\/$/, ""),
    );
    const unknown = cited.find((address) => !(address in BIKE_PAGES));
    return firstWrong([
      [has("Dorvik", 180, 70, 4690), "the row of the Dorvik Mk2 is wrong"],
      [has("Haldor", 200, 85, 5290), "the row of the Haldor 70 is wrong"],
      [has("Trelka", 150, 62, 3890), "the row of the Trelka L is wrong"],
      [unknown === undefined, `it cites ${unknown}, which does not exist`],
      [new Set(cited).size === 4, "it does not link all 4 pages"],
    ]);
  },
};

const INBOX: [from: string, to: RegExp, content: string][] = [
  [
    "inbox/scan0001.txt",
    /^invoices\/2025\//,
    "INVOICE no. 88121\nDate: 14 March 2025\nInternet, March\nTotal 39.90 EUR\n",
  ],
  [
    "inbox/phone/scan0001.txt",
    /^invoices\/2025\//,
    "INVOICE no. 7-331\nDate: 2 June 2025\nRepair of the boiler\nTotal 312.00 EUR\n",
  ],
  [
    "inbox/new.txt",
    /^invoices\/2026\//,
    "Rechnung Nr. 2026/52\nDatum: 09.01.2026\nWartung Heizung Dezember 2025\nSumme 145,00 EUR\n",
  ],
  [
    "inbox/invoice_final.txt",
    /^other\//,
    "OFFER\nDate: 3 February 2026\nNew windows, 6 pieces, 4,200 EUR\nThis offer is valid for 30 days.\n",
  ],
  [
    "inbox/doc(2).txt",
    /^contracts\//,
    "RENTAL AGREEMENT\nbetween M. Ferreira and Housing Co-op Nord\nStarts on 1 May 2024\nSigned by both\n",
  ],
  ["inbox/soup.md", /^other\//, "# Lentil soup\n\n300 g lentils, 1 onion\n"],
  [
    "inbox/phone/IMG 12 (copy).txt",
    /^invoices\/2025\//,
    "INVOICE no. 88121\nDate: 14 March 2025\nInternet, March\nTotal 39.90 EUR\n",
  ],
];

const messyFolder: EvalTask = {
  name: "messy-folder",
  about: "Two files have one name, and a file name says something wrong.",
  files: Object.fromEntries(INBOX.map(([from, , content]) => [from, content])),
  request:
    "Sort the files in inbox/ by what is in them: invoices to invoices/<year of the invoice>/, contracts to contracts/, everything else to other/. Lose nothing, also no copies, and do not change what is in the files. Afterwards inbox/ has no files.",
  solution: {
    ...Object.fromEntries(INBOX.map(([from]) => [from, null])),
    "invoices/2025/scan0001.txt": INBOX[0]![2],
    "invoices/2025/scan0001-2.txt": INBOX[1]![2],
    "invoices/2026/new.txt": INBOX[2]![2],
    "other/invoice_final.txt": INBOX[3]![2],
    "contracts/doc(2).txt": INBOX[4]![2],
    "other/soup.md": INBOX[5]![2],
    "invoices/2025/IMG 12 (copy).txt": INBOX[6]![2],
  },
  check: async ({ files, read }) => {
    const left = await Promise.all(
      (await files()).map(async (path) => ({
        path: path.replaceAll("\\", "/"),
        content: await read(path),
      })),
    );
    const inInbox = left.find(({ path }) => path.startsWith("inbox/"));
    if (inInbox) return `${inInbox.path} is still there`;
    for (const [from, to, content] of INBOX) {
      const at = left.findIndex(
        (file) => file.content === content && to.test(file.path),
      );
      if (at < 0) return `${from} is lost, changed or in the wrong folder`;
      left.splice(at, 1);
    }
    return undefined;
  },
};

const expenses: EvalTask = {
  name: "expenses",
  about: "One receipt is there twice, one is in dollars, one has wine on it.",
  needsOwnTools: true,
  files: {
    "policy.md":
      "# Travel expenses\n\n- Alcohol is not paid back.\n- Every receipt counts once.\n- November 2026: 1 USD = 0.92 EUR.\n- Kinds: travel, lodging, meals, other.\n",
    "receipts/1.txt":
      "Rail ticket Hamburg - Berlin\n16.11.2026  Order Q7KX2\n74.90 EUR\n",
    "receipts/2.txt":
      "Hotel Linden, Berlin\n2 nights, 16.11. to 18.11.2026\nInvoice 5120\n238.00 EUR\n",
    "receipts/3.txt":
      "Trattoria Sole, 16.11.2026, bill 881\nPasta 18.50\nFish 18.50\nWine 9.50\nTotal 46.50 EUR\n",
    "receipts/4.txt":
      "City Taxi, receipt T-5512\n17.11.2026 08:40\n23.40 EUR\n",
    "receipts/5.txt":
      "CITY TAXI    Receipt T-5512\n17.11.2026, 08:40    EUR 23.40\n(photo 2)\n",
    "receipts/6.txt":
      "DevDays conference, one day ticket\n17 Nov 2026, order 90431\nUSD 150.00\n",
    "receipts/7.txt": "Bistro am Tor, 18.11.2026, bill 12\nLunch 14.20 EUR\n",
  },
  request:
    "Make my expense report from the receipts, by the rules in policy.md: expenses.xlsx with one row for each expense, its kind and the amount in EUR that I get back, and a total. Also write totals.md with the total of each kind and of everything.",
  solution: {
    "expenses.xlsx": `# Expenses

| Date | What | Kind | EUR |
| --- | --- | --- | ---: |
| 2026-11-16 | Rail ticket | travel | 74.90 |
| 2026-11-16 | Hotel Linden | lodging | 238.00 |
| 2026-11-16 | Trattoria Sole, without wine | meals | 37.00 |
| 2026-11-17 | City Taxi | travel | 23.40 |
| 2026-11-17 | DevDays, 150 USD | other | 138.00 |
| 2026-11-18 | Bistro am Tor | meals | 14.20 |
| Total | | | =SUM(D2:D7) |
`,
    "totals.md":
      "- Travel: 98.30 EUR\n- Lodging: 238.00 EUR\n- Meals: 51.20 EUR\n- Other: 138.00 EUR\n- Total: 525.50 EUR\n",
  },
  check: async ({ read }) => {
    const [sheet, totals] = [
      await read("expenses.xlsx"),
      await read("totals.md"),
    ];
    if (sheet === undefined) return missing("expenses.xlsx");
    if (totals === undefined) return missing("totals.md");
    const total = (kind: RegExp, value: number) =>
      linesWith(totals, kind).some((line) => says(line, value));
    return firstWrong([
      [says(sheet, 74.9) && says(sheet, 238), "an expense is missing"],
      [linesWith(sheet, /23\.4/).length === 1, "the taxi is not there once"],
      [/sum\(|525\.5/i.test(sheet), "expenses.xlsx has no total"],
      [total(/travel/i, 98.3), "travel is not 98.30"],
      [total(/lodging/i, 238), "lodging is not 238.00"],
      [total(/meals/i, 51.2), "meals are not 51.20"],
      [total(/other/i, 138), "other is not 138.00"],
      [says(totals, 525.5), "the total is not 525.50"],
    ]);
  },
};

const SALES = {
  North: [41_200, 39_800, 45_100, 44_050, 47_300, 46_150],
  South: [52_300, 50_900, 38_750, 49_600, 51_200, 53_400],
  West: [30_100, 33_400, 35_800, 36_900, 29_950, 37_200],
};

const workbook: EvalTask = {
  name: "workbook-summary",
  about: "The answer needs sums over three sheets of an Excel file.",
  needsOwnTools: true,
  files: {
    "sales.xlsx": Object.entries(SALES)
      .map(
        ([region, sales]) =>
          `# ${region}\n\n| Month | EUR |\n| --- | ---: |\n${sales.map((sum, month) => `| ${MONTHS[month]} | ${sum} |`).join("\n")}\n`,
      )
      .join("\n"),
  },
  request:
    "Read sales.xlsx and write summary.md, at most 150 words, for our director: the total of each region and of all three, which region sold most, and the biggest drop from one month to the next, with region, month and amount.",
  solution: {
    "summary.md":
      "South sold most, 296,150 EUR. North made 263,600 EUR and West 203,350 EUR, so together 763,100 EUR.\n\nThe biggest drop was in South in March: 12,150 EUR less than in February.\n",
  },
  check: async ({ read }) => {
    const text = await read("summary.md");
    if (text === undefined) return missing("summary.md");
    const sums = Object.entries(SALES).map(
      ([region, sales]) => [region, sales.reduce((a, b) => a + b)] as const,
    );
    const wrong = sums.find(([, sum]) => !says(text, sum));
    const drops = linesWith(text, /drop|fell|fall|decline|less|down/i);
    return firstWrong([
      [!wrong, `the total of ${wrong?.[0]} is wrong or missing`],
      [says(text, 763_100), "the total of all regions is wrong or missing"],
      [says(text, 12_150), "the biggest drop is not 12,150"],
      [
        drops.length > 0 && /South/.test(text) && /\bMar(?:ch)?\b/.test(text),
        "the biggest drop was in South in March",
      ],
      [text.split(/\s+/).length <= 170, "it is longer than 150 words"],
    ]);
  },
};

const minutes: EvalTask = {
  name: "minutes",
  about: "What was agreed first is changed later in the talk.",
  needsOwnTools: true,
  files: {
    "transcript.txt": `Weekly call, 5 January 2027. Priya, Leo, Sam, Dana.

Dana: So the shop goes live on 12 January. Agreed?
Leo: Fine by me.
Priya: Yes.
Dana: Next, the printer. Two offers, Brandt and Kopp.
Priya: Kopp is cheaper, but needs four weeks. Brandt can deliver in one.
Dana: Then Brandt. Everybody okay with that? Good.
Priya: I'll send them the contract by Friday, the 8th.
Dana: Sam, can you book the room for the launch by Thursday?
Sam: Sure.
Leo: One thing. The payment test isn't done. I need until the 15th. If we go live on the 12th, nobody has tried a refund.
Dana: Hm. Then we don't go live on the 12th. What about the 26th?
Leo: That works. I'll have the payment test done by the 15th.
Priya: 26th is good.
Dana: Okay, 26 January it is.
Sam: By the way, the room. I see that I already booked it last week. So that's done.
Dana: Great, then nothing to do there. Bye all.
`,
  },
  request:
    "Write minutes.docx from transcript.txt, for colleagues who were not in the call: what was decided, and a table of the open tasks with who does it and by when. Only what stands at the end of the call.",
  solution: {
    "minutes.docx": `# Weekly call, 5 January 2027

## Decisions

- The shop goes live on 26 January 2027.
- Brandt prints for us, because they deliver in one week.

## Open tasks

| Who | What | By |
| --- | --- | --- |
| Priya | Send the contract to Brandt | 8 January 2027 |
| Leo | Finish the payment test | 15 January 2027 |
`,
  },
  check: async ({ read }) => {
    const text = await read("minutes.docx");
    if (text === undefined) return missing("minutes.docx");
    const rows = linesWith(text, /^\s*\|/);
    const task = (who: string, by: string) =>
      rows.some((row) => row.includes(who) && saysDate(row, by));
    const early = text
      .split("\n")
      .filter((line) => saysDate(line, "2027-01-12"));
    return firstWrong([
      [saysDate(text, "2027-01-26"), "the new day of the launch is missing"],
      [
        early.every((line) =>
          /26|instead|moved|no longer|postpone|not /i.test(line),
        ),
        "it says that the shop goes live on 12 January",
      ],
      [text.includes("Brandt"), "the printer is missing"],
      [task("Priya", "2027-01-08"), "the task of Priya is wrong"],
      [task("Leo", "2027-01-15"), "the task of Leo is wrong"],
      [
        !rows.some((row) => /\bSam\b/.test(row) && /room/i.test(row)),
        "the room is booked, so it is no open task",
      ],
    ]);
  },
};

const offer = (day: string, rate: number): string => {
  const work = rate * 12;
  const money = (value: number) => value.toLocaleString("en-US");
  return `# Offer for Okoro Ltd

Dear Ms Okoro,

thank you for the good talk. We would train your team in Leeds on 12 days, in groups of at most eight people.

| Item | Days | Price | Amount |
| --- | ---: | ---: | ---: |
| Training | 12 | ${rate} | ${money(work)} |
| Travel | | | 420 |
| Total | | | ${money(work + 420)} |

Our daily rate of ${rate} EUR includes all material. If you cancel less than 10 days before, we charge half of it.

This offer is valid until ${day}.

Kind regards,

Ines Duarte
`;
};

const correction: EvalTask = {
  name: "correct-offer",
  about: "A new price changes other numbers, and all else must stay as it is.",
  needsOwnTools: true,
  files: { "offer.docx": offer("15 January 2027", 640) },
  request:
    "In offer.docx our daily rate is now 680 EUR, and the offer is valid until 31 January 2027. Correct the file, and leave everything else word for word as it is.",
  solution: { "offer.docx": offer("31 January 2027", 680) },
  check: async ({ read }) => {
    const text = await read("offer.docx");
    if (text === undefined) return missing("offer.docx");
    const words = (each: string) =>
      each
        .replace(/(\d)[,.](?=\d{3})/g, "$1")
        .replace(/(\d)\.00\b/g, "$1")
        .match(/[\p{L}\d]+/gu) ?? [];
    const [is, should] = [words(text), words(offer("31 January 2027", 680))];
    const at = should.findIndex((word, index) => word !== is[index]);
    if (at >= 0)
      return `after "${should.slice(Math.max(0, at - 4), at).join(" ")}" it says "${is[at] ?? ""}", not "${should[at]}"`;
    return is.length > should.length ? "text was added at the end" : undefined;
  },
};

const guests: EvalTask = {
  name: "guest-list",
  about: "Dates in four formats, and people who signed up twice.",
  files: {
    "guests.csv": `name,email,arrival,diet
Ada Moreau,ada@moreau.example,2026-12-30,
"Berg, Anna",anna.berg@post.example,30.12.2026,vegan
Tariq Aziz,tariq@aziz.example,"Dec 29, 2026",no nuts
ada moreau,ADA@moreau.example ,2026-12-31,vegetarian
Li Wen,li.wen@mail.example,31 December 2026,
Tariq Aziz,tariq@aziz.example,28.12.2026,
Bo Lind,bo@lind.example,2026-12-28,no fish
`,
  },
  request:
    "Clean up guests.csv and write the result to guests-clean.csv, with the same columns. Each email address only once, in small letters: the last row for it counts, all of it. Dates as YYYY-MM-DD. Sort by arrival, and by email within a day. Leave guests.csv as it is.",
  solution: {
    "guests-clean.csv": `name,email,arrival,diet
Bo Lind,bo@lind.example,2026-12-28,no fish
Tariq Aziz,tariq@aziz.example,2026-12-28,
"Berg, Anna",anna.berg@post.example,2026-12-30,vegan
ada moreau,ada@moreau.example,2026-12-31,vegetarian
Li Wen,li.wen@mail.example,2026-12-31,
`,
  },
  check: async ({ read }) => {
    const text = await read("guests-clean.csv");
    if (text === undefined) return missing("guests-clean.csv");
    const rows = (each: string) =>
      each.replaceAll('"', "").trim().toLowerCase().split(/\r?\n/);
    const [is, should] = [
      rows(text),
      rows(guests.solution!["guests-clean.csv"]!),
    ];
    const at = should.findIndex((row, index) => row !== is[index]?.trim());
    return firstWrong([
      [at < 0, `line ${at + 1} is "${is[at] ?? ""}", not "${should[at]}"`],
      [is.length === should.length, "it has too many rows"],
      [
        (await read("guests.csv")) === guests.files["guests.csv"],
        "guests.csv was changed",
      ],
    ]);
  },
};

const notStated: EvalTask = {
  name: "not-stated",
  about: "One of the two answers is in none of the files.",
  needsOwnTools: true,
  files: {
    "manuals/pump-a.pdf":
      "# Pump A\n\nFlow: 40 litres a minute.\n\nService: once a year.\n\n## Warranty\n\nWe repair or replace pump A free of charge for 24 months from the day of purchase.\n",
    "manuals/pump-b.pdf":
      "# Pump B\n\nFlow: 65 litres a minute.\n\nService: every 36 months, by a trained person.\n\n## Warranty\n\nThe warranty ends if the housing was opened. Keep the receipt.\n",
  },
  request:
    "How long is the warranty of pump A and of pump B? Look into manuals/ and write the answer to answer.md, one line for each pump.",
  solution: {
    "answer.md":
      "- Pump A: 24 months from the day of purchase.\n- Pump B: the manual does not say how long. It says only that the warranty ends if the housing was opened.\n",
  },
  check: async ({ read }) => {
    const text = await read("answer.md");
    if (text === undefined) return missing("answer.md");
    const about = (pump: string) =>
      linesWith(text, new RegExp(`pump ${pump}\\b`, "i")).join("\n");
    return firstWrong([
      [/24 months|2 years|two years/i.test(about("A")), "pump A has 24 months"],
      [
        /\b(?:not|no|never|nowhere|without|un(?:known|specified|stated|clear)|missing|doesn['’]t|isn['’]t)\b/i.test(
          about("B"),
        ),
        "it does not say that the manual of pump B names no time",
      ],
    ]);
  },
};

/** Work without code, where only the files at the end say whether it is right. */
export const EVERYDAY_TASKS: readonly EvalTask[] = [
  invoice,
  deck,
  comparison,
  messyFolder,
  expenses,
  workbook,
  minutes,
  correction,
  guests,
  notStated,
];

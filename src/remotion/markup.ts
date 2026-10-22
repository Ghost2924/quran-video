/** A run of English text, bold or regular. */
export interface Run {
  text: string;
  bold: boolean;
}

/** Parse `**bold**` markup. Stripping the markers gives back the original string exactly. */
export function parseBold(markup: string): Run[] {
  const runs: Run[] = [];
  const parts = markup.split("**");
  parts.forEach((text, i) => {
    if (text) runs.push({ text, bold: i % 2 === 1 });
  });
  return runs;
}

export const stripMarkup = (markup: string) => markup.split("**").join("");

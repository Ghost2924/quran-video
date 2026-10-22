import { measureText } from "@remotion/layout-utils";
import React from "react";
import type { LayoutSpec, Theme } from "../theme";
import { parseBold, type Run } from "./markup";

/** Greedy line count for the uppercase runs at a given font size. */
function countLines(runs: Run[], fontSize: number, width: number, theme: Theme) {
  const measure = (s: string, bold: boolean) =>
    measureText({
      text: s.toUpperCase(),
      fontFamily: theme.englishFamily,
      fontSize,
      fontWeight: String(bold ? theme.englishWeights.bold : theme.englishWeights.regular),
      letterSpacing: theme.englishLetterSpacing,
    }).width;
  const space = measure(" ", false);
  let lines = 1;
  let x = 0;
  for (const run of runs) {
    for (const word of run.text.split(" ").filter(Boolean)) {
      const w = measure(word, run.bold);
      if (x > 0 && x + space + w > width) {
        lines++;
        x = w;
      } else x += (x > 0 ? space : 0) + w;
    }
  }
  return lines;
}

export const EnglishLine: React.FC<{ markup: string; theme: Theme; layout: LayoutSpec }> = ({ markup, theme, layout }) => {
  const runs = parseBold(markup);
  const width = layout.width * layout.english.maxWidth;
  // Shrink (down to 75%) until the phrase fits in maxLines.
  let fontSize = layout.english.fontSize;
  while (fontSize > layout.english.fontSize * 0.75 && countLines(runs, fontSize, width * 0.97, theme) > layout.english.maxLines) fontSize -= 2;
  return (
    <div
      lang="en"
      style={{
        fontFamily: theme.englishFamily,
        fontSize,
        lineHeight: theme.englishLineHeight,
        letterSpacing: theme.englishLetterSpacing,
        color: theme.colors.text,
        textShadow: theme.textShadow,
        textAlign: "center",
        textWrap: "balance",
        // Uppercase is presentation only; the stored translation string is untouched.
        textTransform: "uppercase",
        fontWeight: theme.englishWeights.regular,
      }}
    >
      {runs.map((run, i) => (
        <span key={i} style={{ fontWeight: run.bold ? theme.englishWeights.bold : theme.englishWeights.regular }}>
          {run.text}
        </span>
      ))}
    </div>
  );
};

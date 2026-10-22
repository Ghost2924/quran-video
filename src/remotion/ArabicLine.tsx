import { fitText } from "@remotion/layout-utils";
import React from "react";
import type { LayoutSpec, Theme } from "../theme";

/** One line of Uthmani text. Shrinks (never wraps) if the phrase is wider than maxWidth. */
export const ArabicLine: React.FC<{
  text: string;
  /** Ayah-number marker drawn after the words (the font turns the digits into the end-of-ayah sign). */
  ayahEnd?: string;
  theme: Theme;
  layout: LayoutSpec;
  /** Sync preview: absolute time and per-token timings; the current word is drawn in gold. */
  highlight?: { t: number; words: Array<{ start: number; end: number }> };
}> = ({ text, ayahEnd, theme, layout, highlight }) => {
  const width = layout.width * layout.arabic.maxWidth;
  const marker = theme.showAyahMarker && ayahEnd ? `\u00A0${ayahEnd}` : "";
  const fit = fitText({ text: text + marker, withinWidth: width * 0.96, fontFamily: theme.arabicFamily }).fontSize;
  const fontSize = Math.min(layout.arabic.fontSize, fit);
  const tokens = text.split(" ");
  return (
    <div
      lang="ar"
      dir="rtl"
      style={{
        fontFamily: theme.arabicFamily,
        fontSize,
        lineHeight: theme.arabicLineHeight,
        color: theme.colors.text,
        textShadow: theme.textShadow,
        textAlign: "center",
        whiteSpace: "nowrap",
        // Vertical breathing room so stacked tashkeel is never clipped.
        padding: "0.15em 0",
        fontFeatureSettings: '"liga" 1, "calt" 1',
        fontPalette: theme.arabicMonochrome ? "--quran-mono" : undefined,
      }}
    >
      {highlight && highlight.words.length === tokens.length
        ? tokens.map((w, i) => {
            const on = highlight.t >= highlight.words[i].start && highlight.t < Math.max(highlight.words[i].end, highlight.words[i].start + 0.05);
            return (
              <React.Fragment key={i}>
                {i > 0 && " "}
                <span style={{ color: on ? theme.colors.gold : undefined }}>{w}</span>
              </React.Fragment>
            );
          })
        : text}
      {marker && <span style={{ fontSize: "0.92em" }}>{marker}</span>}
    </div>
  );
};

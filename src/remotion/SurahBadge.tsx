import React, { useEffect, useRef, useState } from "react";
import { continueRender, delayRender } from "remotion";
import type { LayoutSpec, Theme } from "../theme";
import { loadThemeFonts } from "./fonts";

/**
 * Horizontal shift (px) that centres a glyph's ink rather than its advance box. The surah-name
 * font's glyphs carry uneven side bearings, so CSS centring leaves the calligraphy off-centre.
 */
function useInkOffset(theme: Theme, text: string, size: number, ref: React.RefObject<HTMLDivElement | null>) {
  const family = theme.surahGlyphFamily;
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const handle = delayRender(`measure surah glyph ${text}`);
    const font = `${size}px ${family}`;
    let cancelled = false;
    // Draw the glyph and scan its pixels (the font's reported ink bounds are not reliable).
    const measure = () => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.font = font;
      const advance = ctx.measureText(text).width;
      // Canvas can lag behind the page in picking up a freshly loaded font: wait until it agrees.
      const dom = ref.current?.getBoundingClientRect().width;
      if (dom && Math.abs(advance - dom) > 1) return null;
      const pad = size;
      canvas.width = Math.ceil(advance) + pad * 2;
      canvas.height = size * 2;
      ctx.font = font;
      ctx.textBaseline = "middle";
      ctx.fillText(text, pad, size);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let left = Infinity;
      let right = -Infinity;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3] > 40) {
            left = Math.min(left, x);
            right = Math.max(right, x);
          }
        }
      }
      return right >= left ? pad + advance / 2 - (left + right) / 2 : 0;
    };
    const attempt = (n: number) => {
      if (cancelled) return;
      const value = measure();
      if (value !== null || n >= 40) {
        setOffset(value ?? 0);
        requestAnimationFrame(() => continueRender(handle));
      } else setTimeout(() => attempt(n + 1), 25);
    };
    loadThemeFonts(theme)
      .catch(() => {})
      .then(() => attempt(0));
    return () => {
      cancelled = true;
      continueRender(handle);
    };
  }, [theme, text, family, size, ref]);
  return offset;
}

/** Calligraphic surah name (Quran.com surah-name font: "002" renders Al-Baqarah) + English label. */
export const SurahBadge: React.FC<{
  surah: number;
  transliteration: string;
  theme: Theme;
  layout: LayoutSpec;
  style?: React.CSSProperties;
}> = ({ surah, transliteration, theme, layout, style }) => {
  const glyph = String(surah).padStart(3, "0");
  const glyphRef = useRef<HTMLDivElement>(null);
  const inkOffset = useInkOffset(theme, glyph, layout.surah.glyphSize, glyphRef);
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        color: theme.colors.text,
        textShadow: theme.textShadow,
        ...style,
      }}
    >
      <div ref={glyphRef} style={{ fontFamily: theme.surahGlyphFamily, fontSize: layout.surah.glyphSize, lineHeight: 1, transform: `translateX(${inkOffset}px)` }}>
        {glyph}
      </div>
      <div
        style={{
          fontFamily: theme.englishFamily,
          fontWeight: theme.englishWeights.bold,
          fontSize: layout.surah.labelSize,
          letterSpacing: "0.12em",
          // Letter-spacing trails the last letter; pad the left to stay optically centred.
          paddingLeft: "0.12em",
          marginTop: 6,
          whiteSpace: "nowrap",
          textTransform: "uppercase",
        }}
      >
        {theme.surahLabelPrefix}
        {transliteration}
      </div>
    </div>
  );
};

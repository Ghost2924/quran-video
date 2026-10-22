import React from "react";
import { Img, staticFile } from "remotion";
import type { LayoutSpec, Theme } from "../theme";

/** The client logo, top-left. Without a logo nothing is drawn (no placeholder or watermark). */
export const Logo: React.FC<{ src?: string; theme: Theme; layout: LayoutSpec }> = ({ src, layout }) => {
  if (!src) return null;
  return <Img src={staticFile(src)} style={{ position: "absolute", top: layout.logo.margin, left: layout.logo.margin, height: layout.logo.height, width: "auto" }} />;
};

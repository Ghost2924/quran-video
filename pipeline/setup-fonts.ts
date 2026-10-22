// Copies/downloads every font the renderer needs into public/fonts/ so that
// rendering never touches a CDN. Run once after `npm install`.
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const OUT = path.resolve("public/fonts");

const fontsource: Array<[pkg: string, file: string, out: string]> = [
  ["@fontsource/amiri-quran", "amiri-quran-arabic-400-normal.woff2", "AmiriQuran-Regular.woff2"],
  ["@fontsource/open-sans", "open-sans-latin-400-normal.woff2", "OpenSans-Regular.woff2"],
  ["@fontsource/open-sans", "open-sans-latin-700-normal.woff2", "OpenSans-Bold.woff2"],
  ["@fontsource/great-vibes", "great-vibes-latin-400-normal.woff2", "GreatVibes-Regular.woff2"],
  ["@fontsource/cormorant-garamond", "cormorant-garamond-latin-300-normal.woff2", "CormorantGaramond-Light.woff2"],
  ["@fontsource/montserrat", "montserrat-latin-500-normal.woff2", "Montserrat-Medium.woff2"],
];

// Fonts not on npm. Sourced from the Quran.com frontend repository.
const QURAN_COM = "https://raw.githubusercontent.com/quran/quran.com-frontend-next/production/public/fonts/quran";
const remote: Array<[url: string, out: string]> = [
  [`${QURAN_COM}/hafs/uthmanic_hafs/UthmanicHafs1Ver18.woff2`, "UthmanicHafs.woff2"],
  [`${QURAN_COM}/surah-names/v1/sura_names.woff2`, "SurahNames.woff2"],
];

const exists = async (p: string) => stat(p).then(() => true, () => false);

async function main() {
  await mkdir(OUT, { recursive: true });

  for (const [pkg, file, out] of fontsource) {
    const src = path.join(path.dirname(require.resolve(`${pkg}/package.json`)), "files", file);
    await copyFile(src, path.join(OUT, out));
    console.log(`copied  ${out}`);
  }

  for (const [url, out] of remote) {
    const dest = path.join(OUT, out);
    if (await exists(dest)) {
      console.log(`cached  ${out}`);
      continue;
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
    await writeFile(dest, Buffer.from(await res.arrayBuffer()));
    console.log(`fetched ${out}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

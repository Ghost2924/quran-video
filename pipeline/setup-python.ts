// Creates .venv and installs the voice-sync dependencies (torch, ctc-forced-aligner, silero-vad).
//
//   npm run setup:python
import { existsSync } from "node:fs";
import { pythonBin } from "./align.ts";
import { run } from "./lib/proc.ts";

async function findPython() {
  for (const cmd of ["python3.12", "python3.11", "python3.10", "python3", "python"]) {
    try {
      const v = (await run(cmd, ["-c", "import sys; print('%d.%d' % sys.version_info[:2])"], { quiet: true })).trim();
      const [major, minor] = v.split(".").map(Number);
      if (major === 3 && minor >= 10) return { cmd, v };
    } catch {
      /* try next */
    }
  }
  throw new Error("Python 3.10+ not found. macOS: brew install python@3.12 · Windows: winget install Python.Python.3.12");
}

async function main() {
  if (!existsSync(".venv")) {
    const py = await findPython();
    console.log(`Creating .venv with ${py.cmd} (Python ${py.v})`);
    await run(py.cmd, ["-m", "venv", ".venv"]);
  }
  const py = pythonBin();
  await run(py, ["-m", "pip", "install", "--upgrade", "pip", "wheel", "setuptools", "pybind11"]);
  await run(py, ["-m", "pip", "install", "-r", "requirements.txt"]);
  await run(py, ["-c", "import torch, transformers, ctc_forced_aligner, silero_vad; print('voice sync + detection ready, torch', torch.__version__)"]);
  console.log("\nThe alignment model (~1.2 GB) and speech recognition model (~300 MB) download automatically the first time you make a video.");
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  if (process.platform === "darwin") console.error("If the build failed on macOS, install Apple's compiler tools first: xcode-select --install");
  process.exit(1);
});

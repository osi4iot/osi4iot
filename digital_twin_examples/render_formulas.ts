// The formulas of the presentations drawn as the platform draws them (Insert formula of a Canvas): the same pictures,
// the same files. Reads [{id, tex, color, size}] (argv[2]), writes {id: {fileId, dataURL, width, height, error}} (argv[3]).
// Run with the frontend's tsx, from images/frontend/app (the build scripts of the classes do it).
import { readFileSync, writeFileSync } from "fs";
import { formulaPicture } from "../images/frontend/app/src/components/PlatformAssistant/DigitalTwin3DViewer/Workspace/canvas/canvasFormula";

const items = JSON.parse(readFileSync(process.argv[2], "utf8")) as { id: string; tex: string; color: string; size: number }[];
const out: Record<string, unknown> = {};
for (const { id, tex, color, size } of items) {
    const p = formulaPicture({ tex, color, size });
    if (p.error) throw new Error(`LaTeX that MathJax cannot read: ${tex}`);
    out[id] = p;
}
writeFileSync(process.argv[3], JSON.stringify(out));

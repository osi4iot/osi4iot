// The results of GiD: two text files, <project>.post.msh and <project>.post.res, and the <project>.states.json that says
// what their analyses are, when there is one (docs/formato_resultados_fem.md, 14.8). They are uploaded as one .zip, so
// that they arrive together and are one version of the results (pipelines converts them with results/zip.go of
// fem_go_lib).
import type { DataFile } from "./viewerData";
import { listZipEntries, writeZip } from "./zipStream";

const GID_FILE = /^(.*)\.(post\.msh|post\.res|states\.json)$/i;
const GID_PART = { "post.msh": "msh", "post.res": "res", "states.json": "states" } as const;
export const isGidFile = (name: string): boolean => GID_FILE.test(name);

export interface GidFiles {
    // a .zip of each project, named as it
    projects: DataFile[];
    // the files that are not of GiD
    others: DataFile[];
    // those without the other one
    problems: string[];
}

export const joinGidFiles = async (files: DataFile[], onProgress?: (fraction: number) => void): Promise<GidFiles> => {
    const pairs = new Map<string, Partial<Record<"msh" | "res" | "states", DataFile>>>();
    const out: GidFiles = { projects: [], others: [], problems: [] };
    for (const file of files) {
        const found = GID_FILE.exec(file.name);
        if (!found) out.others.push(file);
        else pairs.set(found[1], { ...pairs.get(found[1]), [GID_PART[found[2].toLowerCase() as keyof typeof GID_PART]]: file });
    }
    for (const [project, { msh, res, states }] of pairs) {
        if (!msh || !res) {
            const missing = [msh ? "" : `${project}.post.msh`, res ? "" : `${project}.post.res`].filter(Boolean).join(" and ");
            out.problems.push(`${(msh ?? res ?? states)!.name}: choose it together with ${missing}`);
            continue;
        }
        const chosen = states ? [msh, res, states] : [msh, res];
        const data = await writeZip(chosen.map((f) => ({ path: f.name, data: f.data, deflate: true })), onProgress);
        // (names of at most 200 characters)
        out.projects.push({ name: `${(project || "gid").slice(0, 190)}.zip`, data });
    }
    return out;
};

// What FEM results a .zip has: the two files of GiD, or a set of Parquet files with its manifest.json
// (docs/formato_resultados_fem.md), and whether it brings their 3D model. null: it is another thing
export const femZipOf = async (file: DataFile): Promise<{ kind: "gid" | "set"; model: boolean; states?: boolean } | null> => {
    if (!/\.zip$/i.test(file.name)) return null;
    const entries = await listZipEntries(file.data);
    if (!Array.isArray(entries)) return null;
    const names = entries.map((e) => e.path.toLowerCase()).filter((path) => !path.startsWith("__macosx/"));
    const has = (end: string) => names.some((name) => name.endsWith(end));
    if (has(".post.msh") && has(".post.res")) return { kind: "gid", model: true, ...(has(".states.json") ? { states: true } : {}) };
    if (names.some((name) => name.split("/").pop() === "manifest.json") && has(".parquet")) return { kind: "set", model: has(".glb") };
    return null;
};

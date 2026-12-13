// The results of GiD: two text files, <project>.post.msh and <project>.post.res. They are uploaded as one .zip, so that
// they arrive together and are one version of the results (pipelines utils/femResultsZip.go converts them).
import type { DataFile } from "./viewerData";
import { listZipEntries, writeZip } from "./zipStream";

const GID_FILE = /^(.*)\.post\.(msh|res)$/i;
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
    const pairs = new Map<string, Partial<Record<"msh" | "res", DataFile>>>();
    const out: GidFiles = { projects: [], others: [], problems: [] };
    for (const file of files) {
        const found = GID_FILE.exec(file.name);
        if (!found) out.others.push(file);
        else pairs.set(found[1], { ...pairs.get(found[1]), [found[2].toLowerCase()]: file });
    }
    for (const [project, { msh, res }] of pairs) {
        if (!msh || !res) {
            out.problems.push(`${(msh ?? res)!.name}: choose it together with ${project}.post.${msh ? "res" : "msh"}`);
            continue;
        }
        const data = await writeZip([msh, res].map((f) => ({ path: f.name, data: f.data, deflate: true })), onProgress);
        // (names of at most 200 characters)
        out.projects.push({ name: `${(project || "gid").slice(0, 190)}.zip`, data });
    }
    return out;
};

// a .zip with the two files of GiD
export const isGidZip = async (file: DataFile): Promise<boolean> => {
    if (!/\.zip$/i.test(file.name)) return false;
    const entries = await listZipEntries(file.data);
    return Array.isArray(entries) && ["msh", "res"].every((ext) => entries.some((e) => e.path.toLowerCase().endsWith(`.post.${ext}`)));
};

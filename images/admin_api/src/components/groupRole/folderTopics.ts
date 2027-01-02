import type { FolderLevel } from "./groupRole";

type LevelTopics = Record<"sub" | "pub" | "own", string[]>;

const SEEN = ["dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "dev2dtm", "dev2sim", "dtm2pdb", "dtm2sim", "sim2dtm", "llm2sim", "state2sim", "action"];
const OWN = ["sim2llm", "sim2state", "approval", "sim2dtm", "action"];

// docs/role_folder_subjects.json, as auth_callout/folders.go (check:classes)
export const FOLDER_TOPICS: Record<Exclude<FolderLevel, "hidden">, LevelTopics> = {
	see: { sub: SEEN, pub: [], own: OWN },
	edit: {
		sub: [...SEEN, "dtm2dev", "dtmlog"],
		pub: ["dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "dev2dtm", "dev2sim", "dtm2dev", "sim2dtm", "inject"],
		own: OWN,
	},
};

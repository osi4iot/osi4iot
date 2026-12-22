// The geo sets of the slides (docs/mapas.md §7): fields on a grid at some times that a pipeline saves in a slide
// (geo.SaveToSlide of the Function nodes, the Weather node) and its Map panels show.
//
//   org_data/org_<org>/group_<group>/digitalTwin_<dt>/slides/<slideId>/geo/<name>/manifest.json
//                                                                    /<name>/set_<version>/steps_<first>-<last>.parquet
//
//   PUT    /digital_twin_slide_geo/:groupId/:digitalTwinId?slide=<slide>&geo=<name>   body { version, incoming }
//   DELETE /digital_twin_slide_geo/:groupId/:digitalTwinId?slide=<slide>&geo=<name>
//   GET    /digital_twin_slide_geo_access/:groupId/:digitalTwinId?slide=<slide>        (the viewers)
//
// As the FEM models (slideFemModel.ts), the files do not come in the request: pipelines leaves them in
// <twin>/geoIncoming/<incoming>/ and deletes them after the answer; here they are checked and copied to their place, the
// manifest last (the viewers read the files it names). The set before stays until the next one, for whoever was reading
// it. Only the pipelines' service account saves and removes them. The viewers get the manifests and a presigned URL of
// each file (femResultsAccess.ts), and read the times they show straight from the bucket.
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import process_env from "../../config/api_config";
import s3Client, { s3BrowserClient } from "../../config/s3Config";
import { IViewerLayout } from "../viewerLayout/viewerLayoutValidation";
import IDigitalTwin from "./digitalTwin.interface";
import { signingWindow } from "./femResultsAccess";
import { GEO_MAX_SETS, GEO_SET_MAX_BYTES, IGeoManifest, validateGeoManifest } from "./geoSetValidation";
import { FIRST_SLIDE_ID, copyObject, listObjects, modelKeyBase, removePrefix, twinKeyBase } from "./slideModels";

const MANIFEST_FILE = "manifest.json";
const INCOMING_FOLDER = "geoIncoming";
export const GEO_FOLDER = "geo";

type Twin = Pick<IDigitalTwin, "orgId" | "groupId" | "id">;

export const geoKeyBase = (digitalTwin: Twin, slideId: string): string =>
	`${modelKeyBase(digitalTwin, slideId)}/${GEO_FOLDER}`;

// a set that is not valid: the answer says why
export class GeoSetError extends Error {}

export interface IGeoSetSave {
	version: string;
	incoming: string;
}

export const readGeoSetSave = (body: unknown): IGeoSetSave | string => {
	const b = (body ?? {}) as { version?: unknown; incoming?: unknown };
	if (typeof b.version !== "string" || !/^[0-9a-f]{16}$/.test(b.version))
		return "version must have 16 hexadecimal digits";
	if (typeof b.incoming !== "string" || !/^\d{1,12}_[0-9a-f]{16}$/.test(b.incoming))
		return "incoming must be the folder of its files";
	return { version: b.version, incoming: b.incoming };
};

const readJson = async (key: string): Promise<unknown> => {
	try {
		const object = await s3Client.send(new GetObjectCommand({ Bucket: process_env.S3_BUCKET_NAME, Key: key }));
		return JSON.parse(await object.Body.transformToString()) as unknown;
	} catch (error) {
		if ((error as Error).name === "NoSuchKey") return null;
		throw error;
	}
};

// why a pipeline cannot save a set in this slide (null: it can): the slide must be in the layout saved for the group
export const geoSlideProblem = (layout: IViewerLayout | null, slideId: string): string | null => {
	const slides = layout ? layout.slides.map((s) => s.id) : [FIRST_SLIDE_ID];
	return slides.includes(slideId) ? null : `The Viewer has no slide ${slideId} in the layout saved for the group`;
};

// the names of the sets of a slide
const setNames = async (digitalTwin: Twin, slideId: string): Promise<string[]> => {
	const base = geoKeyBase(digitalTwin, slideId);
	const names = new Set<string>();
	for (const o of await listObjects(base)) {
		const [name, file] = o.key.slice(base.length + 1).split("/");
		if (file === MANIFEST_FILE) names.add(name);
	}
	return [...names].sort();
};

// Saves the set that waits in incoming as the set `name` of the slide; false: it already had that version.
export const saveGeoSet = async (
	digitalTwin: Twin,
	slideId: string,
	name: string,
	save: IGeoSetSave
): Promise<boolean> =>
	(await saveGeoSetFrom(
		digitalTwin,
		slideId,
		name,
		`${twinKeyBase(digitalTwin)}/${INCOMING_FOLDER}/${save.incoming}`,
		save.version
	)) !== null;

// Saves the set of a folder of the bucket (its manifest.json and set_<version>/, as a FEM job flood leaves them) as the
// set `name` of the slide: its version, or null when the slide already had it. version: the one it must have (any, when
// omitted).
export const saveGeoSetFrom = async (
	digitalTwin: Twin,
	slideId: string,
	name: string,
	folder: string,
	version?: string
): Promise<string | null> => {
	const manifest = validateGeoManifest(await readJson(`${folder}/${MANIFEST_FILE}`));
	if (typeof manifest === "string") throw new GeoSetError(manifest);
	if (manifest.name !== name) throw new GeoSetError(`the set is ${manifest.name}, not ${name}`);
	if (version !== undefined && manifest.path !== `set_${version}`)
		throw new GeoSetError("the version is not that of its files");
	const sizes = new Map((await listObjects(folder)).map((o) => [o.key.slice(folder.length + 1), o.size]));
	const missing = manifest.files.filter((f) => !sizes.has(`${manifest.path}/${f.file}`)).map((f) => f.file);
	if (missing.length > 0) throw new GeoSetError(`its files are not in the bucket (${missing.join(", ")})`);
	const total = manifest.files.reduce((sum, f) => sum + (sizes.get(`${manifest.path}/${f.file}`) ?? 0), 0);
	if (total > GEO_SET_MAX_BYTES)
		throw new GeoSetError(
			`the set has ${(total / 1048576).toFixed(1)} MB: the most is ${GEO_SET_MAX_BYTES / 1048576} MB`
		);

	const base = `${geoKeyBase(digitalTwin, slideId)}/${name}`;
	const current = validateGeoManifest(await readJson(`${base}/${MANIFEST_FILE}`));
	const before = typeof current === "string" ? undefined : current.path;
	if (before === manifest.path) return null;
	if (before === undefined) {
		const others = (await setNames(digitalTwin, slideId)).filter((n) => n !== name);
		if (others.length >= GEO_MAX_SETS)
			throw new GeoSetError(`The slide ${slideId} already has ${GEO_MAX_SETS} geo sets`);
	}
	for (const f of manifest.files)
		await copyObject(`${folder}/${manifest.path}/${f.file}`, `${base}/${manifest.path}/${f.file}`);
	const Body = JSON.stringify({ ...manifest, saved: new Date().toISOString() });
	await s3Client.send(
		new PutObjectCommand({
			Bucket: process_env.S3_BUCKET_NAME,
			Key: `${base}/${MANIFEST_FILE}`,
			Body,
			ContentType: "application/json",
		})
	);
	// the sets older than the one before go
	const old = new Set<string>();
	for (const o of await listObjects(base)) {
		const [first, inside] = o.key.slice(base.length + 1).split("/");
		if (inside !== undefined && first !== manifest.path && first !== before) old.add(first);
	}
	for (const path of old) await removePrefix(`${base}/${path}`);
	return manifest.path.slice("set_".length);
};

// false: the slide had no set of that name
export const removeGeoSet = async (digitalTwin: Twin, slideId: string, name: string): Promise<boolean> =>
	(await removePrefix(`${geoKeyBase(digitalTwin, slideId)}/${name}`)) > 0;

export interface IGeoSetAccess {
	manifest: IGeoManifest;
	// of each file, by its name
	urls: Record<string, string>;
}

export interface IGeoSetsAccess {
	sets: IGeoSetAccess[];
	// when the URLs stop working (ISO 8601; "": none)
	expiresAt: string;
	// "unreachable": the slide has sets, and browsers do not reach the store
	status: "ready" | "unreachable";
}

// The sets of a slide with the URLs of their files, for the viewers
export const getGeoSetsAccess = async (digitalTwin: Twin, slideId: string): Promise<IGeoSetsAccess> => {
	const base = geoKeyBase(digitalTwin, slideId);
	const manifests: IGeoManifest[] = [];
	for (const name of await setNames(digitalTwin, slideId)) {
		const manifest = validateGeoManifest(await readJson(`${base}/${name}/${MANIFEST_FILE}`));
		if (typeof manifest !== "string" && manifest.name === name) manifests.push(manifest);
	}
	if (manifests.length === 0) return { sets: [], expiresAt: "", status: "ready" };
	if (!s3BrowserClient) return { sets: [], expiresAt: "", status: "unreachable" };
	const { signingDate, expiresIn, expiresAt } = signingWindow(Date.now());
	const sets: IGeoSetAccess[] = [];
	for (const manifest of manifests) {
		const urls: Record<string, string> = {};
		for (const f of manifest.files) {
			const command = new GetObjectCommand({
				Bucket: process_env.S3_BUCKET_NAME,
				Key: `${base}/${manifest.name}/${manifest.path}/${f.file}`,
			});
			urls[f.file] = await getSignedUrl(s3BrowserClient, command, { signingDate, expiresIn });
		}
		sets.push({ manifest, urls });
	}
	return { sets, expiresAt: expiresAt.toISOString(), status: "ready" };
};

// The slides whose sets go when the group's layout becomes `next` (null: the automatic one, of FIRST_SLIDE_ID alone):
// those of `previous` that it does not have
export const removedGeoSlides = (previous: IViewerLayout | null, next: IViewerLayout | null): string[] => {
	const before = previous ? previous.slides.map((s) => s.id) : [FIRST_SLIDE_ID];
	const after = new Set(next ? next.slides.map((s) => s.id) : [FIRST_SLIDE_ID]);
	return before.filter((id) => !after.has(id));
};

export const removeGeoOfSlides = async (digitalTwin: Twin, slides: string[]): Promise<void> => {
	for (const slideId of slides) await removePrefix(geoKeyBase(digitalTwin, slideId));
};

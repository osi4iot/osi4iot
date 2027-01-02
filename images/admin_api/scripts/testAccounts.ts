// Two accounts in a platform to spend: whether anybody of one reaches what is of the other. It makes them by the API, and
// calls every route of admin_api, as each kind of user of the account A, with the ids of B: no answer may have anything of
// B, and nothing of B may change.
//
//   ADMIN_API_URL=http://… ADMIN_LOGIN=… ADMIN_PASSWORD=… TEST_DATABASE_URL=postgres://… pnpm test:accounts
//
// Never on a platform in use: it leaves its accounts there.
import "reflect-metadata";
import { createHash, randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { Pool } from "pg";

const { ADMIN_API_URL: api, ADMIN_LOGIN, ADMIN_PASSWORD, TEST_DATABASE_URL: dsn } = process.env;
if (!api || !ADMIN_LOGIN || !ADMIN_PASSWORD || !dsn) throw new Error("ADMIN_API_URL, ADMIN_LOGIN, ADMIN_PASSWORD and TEST_DATABASE_URL are needed");
const db = new Pool({ connectionString: dsn });
const PASSWORD = "Test-pass-1";
const run = Date.now().toString(36);

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = ""): void => {
	if (!ok) failed++;
	console.log(`${ok ? "ok   " : "FAIL "} ${name}${ok ? "" : ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
};

interface IAnswer { status: number; text: string }
const call = async (token: string, method: string, url: string, body?: unknown): Promise<IAnswer> => {
	const answer = await fetch(`${api}${url}`, {
		method,
		headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
		signal: AbortSignal.timeout(10000),
	}).catch((error: Error) => ({ status: 0, text: () => Promise.resolve(error.message) }));
	return { status: answer.status, text: await answer.text() };
};
const login = async (emailOrLogin: string, password = PASSWORD): Promise<string> =>
	JSON.parse((await call("", "POST", "/auth/login", { emailOrLogin, password })).text).accessToken ?? "";
const must = async (name: string, answer: Promise<IAnswer>): Promise<IAnswer> => {
	const got = await answer;
	check(name, got.status >= 200 && got.status < 300, `${got.status} ${got.text.slice(0, 300)}`);
	return got;
};
const json = async (token: string, url: string): Promise<any> => JSON.parse((await call(token, "GET", url)).text);
const refused = async (name: string, answer: Promise<IAnswer>): Promise<void> => {
	const got = await answer;
	check(`refused: ${name}`, got.status >= 400 && got.status < 500, `${got.status} ${got.text.slice(0, 300)}`);
};
const one = async (sql: string, values: unknown[] = []): Promise<any> => (await db.query(sql, values)).rows[0];

const user = (name: string) => ({ firstName: name, surname: "Test", login: `${name}.${run}`, email: `${name}.${run}@example.org`, password: PASSWORD });
const square = (x: number, y: number, side: number) => ({
	type: "Feature",
	geometry: { type: "Polygon", coordinates: [[[x, y], [x + side, y], [x + side, y + side], [x, y + side], [x, y]]] },
	properties: {},
});
const geoJson = (...features: unknown[]): string => JSON.stringify({ type: "FeatureCollection", features });

// An account with its site, organization, group, asset, topic and sensor. `mark` is in all its names; `shared` are names
// both accounts use
const makeAccount = async (root: string, mark: string) => {
	const admin = user(`${mark}admin`);
	await must(`${mark}: the account`, call(root, "POST", "/account", { name: `${mark} ${run}`, acronym: `${mark}${run}`, admins: [admin] }));
	const token = await login(admin.login);
	check(`${mark}: its administrator logs in`, token !== "");
	const site = {
		name: "Main site", longitude: 0, latitude: 0, address: `${mark} street`, city: `${mark} city`, zipCode: "1", state: "S", country: "C",
		geoJsonData: geoJson(square(2.11, 41.38, 0.01)), buildingFileName: `${mark}.geojson`, buildingFileLastModifDate: "x",
	};
	await must(`${mark}: a site`, call(token, "POST", "/building", site));
	const { id: accountId } = await one("SELECT id FROM platform.account WHERE name = $1", [`${mark} ${run}`]);
	const { id: buildingId } = await one("SELECT id FROM platform.building WHERE account_id = $1", [accountId]);
	await must(`${mark}: a floor`, call(token, "POST", "/building_floor", {
		buildingId: buildingId, floorNumber: 0, floorFileName: `${mark}.geojson`, floorFileLastModifDate: "x", name: `${mark} floor`,
		geoJsonData: geoJson(square(2.11, 41.38, 0.01), square(2.112, 41.382, 0.002)),
	}));
	const provider = { name: `${mark} models`, type: "openai", url: `http://127.0.0.1:9/${mark}`, key: `${mark}secretkey` };
	const { id: providerId } = JSON.parse((await must(`${mark}: a LLM provider`, call(token, "POST", `/account/${accountId}/llm_provider`, provider))).text);
	await must(`${mark}: a key of data`, call(token, "PUT", `/account/${accountId}/geo_provider_key/aemet`, { key: `${mark}geokey` }));
	const orgAdmin = user(`${mark}org`);
	const organization = {
		name: "Production", acronym: "PROD", buildingId: buildingId, natsAccessControl: "Pub & Sub",
		llmEnabled: true, llmModels: [{ providerId, model: "gpt-x" }, { providerId, model: "gpt-4o-mini-transcribe" }], geoProviders: ["aemet"],
		llmMonthlyTokenLimit: 1000, gpuUsageEnabled: true, telegramEnabled: false,
		femPool: "taken", orgAdminArray: [orgAdmin],
	};
	await refused(`${mark}: an organization with a role`, call(token, "POST", "/organization", { ...organization, role: "Main" }));
	await must(`${mark}: an organization`, call(token, "POST", "/organization", organization));
	const org = await one("SELECT * FROM platform.org WHERE account_id = $1", [accountId]);
	check(`${mark}: what is of the machines of the platform was not taken`, org.gpu_usage_enabled === false && org.fem_pool === "", org);
	check(`${mark}: it is not the main one`, org.role === "Generic", org.role);
	const viewer = user(`${mark}viewer`);
	const editor = user(`${mark}editor`);
	await must(`${mark}: a viewer`, call(token, "POST", `/organization/${org.id}/user/`, { ...viewer, roleInOrg: "Viewer" }));
	await must(`${mark}: an editor`, call(token, "POST", `/organization/${org.id}/user/`, { ...editor, roleInOrg: "Editor" }));
	const group = await one(`SELECT * FROM platform."group" WHERE org_id = $1`, [org.id]);
	await must(`${mark}: a topic`, call(token, "POST", `/topic/${group.id}`, { topicType: "dev2pdb", description: `${mark} topic`, natsAccessControl: "Pub & Sub" }));
	await must(`${mark}: an asset`, call(token, "POST", `/asset/${group.id}`, {
		description: `${mark} asset`, iconRadio: 1, iconSizeFactor: 1, longitude: 2.113, latitude: 41.383, nature: "physical", iconSvgFileName: "x.svg",
		iconSvgString: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#555"/></svg>',
	}));
	await must(`${mark}: a ML model`, call(token, "POST", `/ml_model/${group.id}`, { mlModelUid: `${mark}${run}`, description: `${mark} model` }));
	const first = async (table: string, more = ""): Promise<any> => one(`SELECT * FROM platform."${table}" WHERE account_id = $1 ${more} ORDER BY id DESC LIMIT 1`, [accountId]);
	const asset = await first("asset");
	return {
		mark, token, accountId, providerId, provider, org, group, asset,
		logins: { admin: admin.login, org: orgAdmin.login, editor: editor.login, viewer: viewer.login },
		building: await first("building"), floor: await first("floor"), space: await first("space"), topic: await first("topic"),
		sensor: await first("sensor"), node: await first("asset_graph_node"),
		twin: await first("digital_twin"), channel: await first("notification_channel"), folder: await first("s3_folder"), model: await first("ml_model"), femModel: null, femRun: null,
		userId: (await one(`SELECT id FROM platform."user" WHERE login = $1`, [viewer.login])).id,
		site, organization,
	};
};
// An organization without sites: nothing physical is made in it, and it may be given its sites later, and lose them
const bare = (name: string) => ({
	name, acronym: name.toUpperCase(), natsAccessControl: "Pub & Sub", llmEnabled: false, gpuUsageEnabled: false,
	telegramEnabled: false, orgAdminArray: [] as unknown[],
});
const withoutSites = async (root: string): Promise<void> => {
	await must("bare: the account", call(root, "POST", "/account", { name: `bare ${run}`, acronym: `bare${run}`, admins: [user("bareadmin")] }));
	const accountId = (await one("SELECT id FROM platform.account WHERE name = $1", [`bare ${run}`])).id;
	const token = await login(user("bareadmin").login);
	await must("bare: an organization without sites", call(token, "POST", "/organization", { ...bare("Ideas"), accountId, buildingId: null, buildingIds: [] }));
	await refused("bare: another one with its name", call(token, "POST", "/organization", { ...bare("Ideas"), accountId }));
	const org = await one("SELECT id, building_id FROM platform.org WHERE account_id = $1", [accountId]);
	const admin = await one(`SELECT u.email FROM platform."user" u WHERE u.login = $1`, [user("bareadmin").login]);
	const newGroup = (name: string) => call(token, "POST", `/group/${org.id}`, {
		name, acronym: name.toUpperCase(), telegramInvitationLink: "", telegramChatId: "", natsAccessControl: "Pub & Sub", llmEnabled: false, gpuUsageEnabled: false,
		groupAdminDataArray: [{ firstName: "x", surname: "x", email: admin.email }],
	});
	await must("bare: a group in it", newGroup("Bare1"));
	const assets = async (): Promise<number> => (await one("SELECT count(*)::int AS n FROM platform.asset WHERE account_id = $1", [accountId])).n;
	check("bare: it has no site and no mobile asset", org.building_id === null && (await assets()) === 0, [org, await assets()]);
	const group = await one(`SELECT id FROM platform."group" WHERE org_id = $1 ORDER BY id LIMIT 1`, [org.id]);
	const asset = (description: string, nature: string, longitude: number, latitude: number) => call(token, "POST", `/asset/${group.id}`, {
		description, iconRadio: 1, iconSizeFactor: 1, longitude, latitude, nature, iconSvgFileName: "x.svg",
		iconSvgString: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#555"/></svg>',
	});
	await must("bare: a conceptual asset", asset("Idea", "conceptual", 0, 0));
	await must("bare: a physical one with its position", asset("Thing", "physical", 2.113, 41.383));
	await must("bare: a physical one without it", asset("Somewhere", "physical", 0, 0));
	await must("bare: a site", call(token, "POST", "/building", {
		name: "Late site", longitude: 0, latitude: 0, address: "x", city: "x", zipCode: "1", state: "S", country: "C",
		geoJsonData: geoJson(square(2.11, 41.38, 0.01)), buildingFileName: "x.geojson", buildingFileLastModifDate: "x",
	}));
	const buildingId = (await one("SELECT id FROM platform.building WHERE account_id = $1", [accountId])).id;
	await must("bare: its floor", call(token, "POST", "/building_floor", {
		buildingId, floorNumber: 0, floorFileName: "x.geojson", floorFileLastModifDate: "x", name: "Ground", geoJsonData: geoJson(square(2.11, 41.38, 0.01), square(2.112, 41.382, 0.002)),
	}));
	const sites = (buildingIds: string[], mainBuildingId: string | null, confirm = false) =>
		call(token, "PUT", `/organization_buildings/${org.id}`, { buildingIds, mainBuildingId, confirm });
	await refused("bare: sites without the main one", sites([buildingId], null));
	await must("bare: the site is given to it", sites([buildingId], buildingId));
	const thing = async () => one("SELECT floor_id FROM platform.asset WHERE account_id = $1 AND description = 'Thing'", [accountId]);
	check("bare: its physical asset is in the floor", (await thing()).floor_id !== null);
	const before = await assets();
	await must("bare: another group", newGroup("Bare2"));
	check("bare: that one has its mobile asset", (await assets()) === before + 1, [before, await assets()]);
	await refused("bare: the site is taken away without confirming it", sites([], null));
	await must("bare: and confirming it", sites([], null, true));
	const left = await one("SELECT building_id FROM platform.org WHERE id = $1", [org.id]);
	check("bare: it is without sites again", left.building_id === null && (await thing()).floor_id === null, left);
};

type Account = Awaited<ReturnType<typeof makeAccount>>;

const routes = (): { method: string; path: string }[] => {
	// (what the controllers ask for when they are loaded: nothing is called)
	Object.assign(process.env, { ENCRYPTION_SECRET_KEY: "a".repeat(64), ACCESS_TOKEN_SECRET: "x", REFRESH_TOKEN_SECRET: "x", S3_BUCKET_NAME: "x", AWS_ACCESS_KEY_ID: "x", AWS_SECRET_ACCESS_KEY: "x" });
	const found: { method: string; path: string }[] = [];
	const walk = (dir: string): void => {
		for (const name of fs.readdirSync(dir)) {
			const file = path.join(dir, name);
			if (fs.statSync(file).isDirectory()) walk(file);
			else if (/controller\.ts$/i.test(name)) {
				// eslint-disable-next-line @typescript-eslint/no-var-requires
				const Controller = require(file).default;
				for (const layer of new Controller().router.stack) {
					if (layer.route) for (const method of Object.keys(layer.route.methods)) found.push({ method: method.toUpperCase(), path: layer.route.path });
				}
			}
		}
	};
	walk(path.join(__dirname, "../src/components"));
	return found;
};

// The tabs of the pipeline of a twin: each one saved by itself, and what is refused
const pipelineTabs = async (a: Account, b: Account): Promise<void> => {
	const twin = await one("SELECT id FROM platform.digital_twin WHERE account_id = $1 LIMIT 1", [a.accountId]);
	if (!twin) return check("A has a digital twin to try the tabs of its pipeline", false);
	const path = `/digital_twin_pipeline/${a.group.id}/${twin.id}`;
	const save = (body: object, token = a.token) => call(token, "PATCH", path, { pipelineFileName: "p.yml", pipelineFileLastModifDate: "x", ...body });
	const node = (nodeUid: string, type = "Comment", settings: object = {}, wires: object[][] = []) => ({ nodeUid, name: nodeUid, type, x: 0, y: 0, numOutputs: 1, settings: JSON.stringify(settings), wires });
	const tab = (tabUid: string, tabClass: string, nodes?: object[], more: object = {}) => ({ tabUid, name: tabUid, class: tabClass, nodes, ...more });
	const read = async () => (await json(a.token, path)).tabs as any[];

	const made = await must("a pipeline of three tabs", save({ replace: true, tabs: [tab("motions", "View", [node("v1")]), tab("maps", "View", [node("v2")]), tab("forecast", "Operate", [node("o1")])] }));
	check("with the revision of each one", JSON.parse(made.text).tabs.map((t: any) => t.revision).join() === "1,1,1", made);
	await must("one of them saved by itself", save({ tabs: [tab("maps", "View", [node("v2"), node("v3")], { revision: 1 })] }));
	let tabs = await read();
	check("the others stay as they were", tabs.map((t) => `${t.tabUid}${t.revision}:${t.nodes.length}`).join() === "motions1:1,maps2:2,forecast1:1", tabs);
	const late = await save({ tabs: [tab("maps", "View", [], { revision: 1 })] });
	check("a tab that somebody saved meanwhile is not written over", late.status === 409 && /saved the tab/.test(late.text), late);
	await must("a new name and another order keep the nodes", save({ tabs: [{ tabUid: "motions", name: "The motions", class: "View", revision: 1 }], tabOrder: ["forecast", "motions", "maps"] }));
	tabs = await read();
	check("in that order", tabs.map((t) => t.name).join() === "forecast,The motions,maps" && tabs[1].nodes.length === 1, tabs);

	const ask = (body: object, token = a.token) => call(token, "POST", `/digital_twin_pipeline_check/${a.group.id}/${twin.id}`, { pipelineFileName: "-", pipelineFileLastModifDate: "-", ...body });
	const good = await ask({ tabs: [tab("maps", "View", [node("v9")], { revision: 2 })] });
	check("a tab is checked", good.status === 200 && JSON.parse(good.text).problem === null, good);
	const bad = await ask({ tabs: [tab("maps", "View", [node("v9", "Alarm")], { revision: 2 })] });
	check("and it says why it cannot be saved", bad.status === 200 && /Alarm/.test(JSON.parse(bad.text).problem), bad);
	check("nothing is saved by checking it", (await read()).find((t) => t.tabUid === "maps").revision === 2);
	check("nor is the pipeline of another account checked", (await ask({ tabs: [] }, b.token)).status >= 400);

	// a Viewer receives of the pipeline what its pages need, by each of the ways
	await must("nodes with secrets", save({ tabs: [tab("forecast", "Operate", [node("o1", "Function", { onMessageScript: "s3cret" }), node("o2", "Alarm", { description: "Hot", token: "s3cret" })], { revision: 1 })] }));
	const viewer = await login(a.logins.viewer);
	const ways = ["/digital_twins/user_managed/", `/digital_twins_in_group/${a.group.id}`, `/digital_twin/${a.group.id}/id/${twin.id}`];
	for (const way of ways) {
		const pipelineOf = async (token: string): Promise<string> => [await json(token, way)].flat().find((t: any) => t.id === twin.id).pipelineFileData;
		const [seen, whole] = [await pipelineOf(viewer), await pipelineOf(await login(a.logins.editor))];
		const nodes = JSON.parse(seen).tabs.flatMap((t: any) => t.nodes);
		check(`a Viewer does not receive the nodes (${way.split("/")[1]})`, !seen.includes("s3cret") && nodes.length === 1 && nodes[0].settings === '{"description":"Hot"}', seen);
		check("an Editor does", whole.includes("s3cret"), whole);
	}
	await refused("nor reads the tabs", call(viewer, "GET", path));
	await must("(the tab as it was)", save({ tabs: [tab("forecast", "Operate", [node("o1")])] }));

	const link = (uid: string, type: string) => node(uid, type, { linkName: "go" });
	const wrong = async (name: string, body: object, why: RegExp) => {
		const got = await save(body);
		check(name, got.status === 400 && why.test(got.text), got);
	};
	await wrong("a View tab does not lead to an Operate one", { tabs: [tab("maps", "View", [link("l1", "LinkOut")]), tab("forecast", "Operate", [link("l2", "LinkIn")])] }, /cannot start what changes the state/);
	await must("an Operate tab leads to a View one", save({ tabs: [tab("maps", "View", [link("l2", "LinkIn")]), tab("forecast", "Operate", [link("l1", "LinkOut")])] }));
	await wrong("a wire does not leave its tab", { tabs: [tab("maps", "View", [node("w1", "Comment", {}, [[{ nodeEndUid: "l1" }]])])] }, /use Link nodes/);
	await wrong("two tabs do not have the same node", { tabs: [tab("maps", "View", [node("l1")])] }, /Two nodes have the uid/);
	await wrong("nor the same name", { tabs: [tab("more", "View", [], { name: "FORECAST" })] }, /Two tabs are named/);
	check("nor another class", (await save({ tabs: [tab("more", "Other", [])] })).status >= 400);
	// what a View tab may have (docs/pipeline_node_classes.json): the answer names each node that it may not
	const publish = (uid: string, topic: string) => node(uid, "Publish", { publishTo: "Topic reference", topic });
	const refusedInView = await save({ tabs: [tab("maps", "View", [node("s1", "Alarm"), publish("s2", "dev2pdb_1"), node("s3", "FemRunner", { kind: "solve" }), publish("s4", "dtm2sim")])] });
	check("a View tab does not take what changes something or calculates", refusedInView.status === 400
		&& ["s1", "s2", "s3"].every((uid) => refusedInView.text.includes(`\\"${uid}\\"`)) && !refusedInView.text.includes(`\\"s4\\"`), refusedInView);
	await must("a View tab takes what shows", save({ tabs: [tab("maps", "View", [link("l2", "LinkIn"), node("s5", "Listen", { listenTo: "Topic reference", topic: "sim2dtm" }), publish("s4", "dtm2sim")])] }));
	await wrong("nor becomes one a tab with what it may not have", { tabs: [tab("forecast", "View", [link("l1", "LinkOut"), node("s6", "FemRunner", { kind: "solve" })])] }, /FemRunner/);
	// the subjects that somebody writes are only those of the group (docs/pipeline_subjects.json)
	const generic = (type: string, topic: string, mode = "Generic nats") => ({ tabs: [tab("subjects", "Operate", [node("g1", type, { [type === "Listen" ? "listenTo" : "publishTo"]: mode, topic })])] });
	const [own, ofOther] = [a.group, b.group].map((group) => `dev2pdb.Group_${group.group_uid}.Topic_x`);
	check("the groups have their uid", !!a.group.group_uid && !!b.group.group_uid, a.group);
	for (const [topic, mode] of [[ofOther], [ofOther.replace(/\./g, "/"), "Generic mqtt"], [">"], ["user.*.sim2llm.>"], ["$JS.API.>"]]) {
		await wrong(`a pipeline does not listen to ${topic.slice(0, 20)}`, generic("Listen", topic, mode), /subject/);
		await wrong(`nor publishes to ${topic.slice(0, 20)}`, generic("Publish", topic, mode), /subject/);
	}
	await must("it listens to those of its group", save(generic("Listen", own)));
	await must("and publishes to them", save({ tabs: [], deletedTabs: ["subjects"] }).then(() => save(generic("Publish", own.replace(/\./g, "/"), "Generic mqtt"))));
	await must("that tab is deleted", save({ tabs: [], deletedTabs: ["subjects"] }));
	const action = (uid: string, actionName: string) => node(uid, "Action", { actionName });
	await wrong("nor an Action node", { tabs: [tab("maps", "View", [action("a1", "calculate")])] }, /Action/);
	await wrong("two actions do not have the same name", { tabs: [tab("forecast", "Operate", [link("l1", "LinkOut"), action("a1", "calculate"), action("a2", "calculate")])] }, /Two Action nodes/);
	const runs = `/pipeline_action_run/${a.group.id}/${twin.id}`;
	check("what was launched is a list", Array.isArray((await json(a.token, runs)).runs));
	const launched = await call(a.token, "POST", `${runs}/calculate`, { values: { x: 1 } });
	check("an action that no pipeline has is not launched", launched.status === 409, launched);
	await refused("another account does not read what was launched", call(b.token, "GET", runs));
	await refused("nor launches it", call(b.token, "POST", `${runs}/calculate`));
	const topics = await one("SELECT count(*)::int AS n FROM platform.digital_twin_topic WHERE digital_twin_id = $1 AND topic_ref = 'action'", [twin.id]);
	check("the digital twin has its topic of actions", topics.n === 1, topics);
	check("nothing of what was refused is saved", (await read()).length === 3);
	await must("a tab is deleted", save({ tabs: [], deletedTabs: ["maps"] }));
	check("and only it", (await read()).map((t) => t.tabUid).join() === "forecast,motions");
	await must("a list of nodes is a pipeline of one tab", save({ nodes: [node("n1")] }));
	tabs = await read();
	check("of class Operate", tabs.length === 1 && tabs[0].name === "Main" && tabs[0].class === "Operate", tabs);
	await refused("another account does not read them", call(b.token, "GET", path));
	await refused("nor save them", save({ tabs: [] }, b.token));
};

// An asset taken to a file and made again with it: with its devices, sensors, subassets and the files and pipeline of its twin
const assetFiles = async (a: Account, b: Account): Promise<void> => {
	const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#0a5"/></svg>';
	const topic = (topicRef: string) => ({ topicRef, topicType: "dev2pdb", description: "Data", natsAccessControl: "Pub & Sub" });
	const first = await json(a.token, `/asset_file/${a.group.id}/${a.asset.id}`);
	check("the file of an asset", first.format === "osi4iot-asset" && first.asset.description === a.asset.description && first.twin !== null, first);
	const scene = JSON.stringify({ elements: [], appState: {} });
	// (its first node with another name: the default pipeline has not it)
	// (and a second tab, joined to the first one with a link)
	const [main] = JSON.parse(first.twin.pipelineFileData).tabs;
	const link = (nodeUid: string, type: string) => ({ nodeUid, name: nodeUid, type, x: 0, y: 0, numOutputs: 1, settings: JSON.stringify({ linkName: "result" }), wires: [[]] as object[][] });
	const pipelineFileData = JSON.stringify({ version: 2, tabs: [
		{ ...main, nodes: [{ ...main.nodes[0], name: "Of the file" }, ...main.nodes.slice(1), link("out", "LinkOut")] },
		{ tabUid: "motions", name: "Motions", class: "View", enabled: true, nodes: [link("in", "LinkIn")] },
	] });
	const file = {
		...first,
		twin: { ...first.twin, pipelineFileData },
		asset: { ...first.asset, type: "Pump", iconSvgString: icon, markerSvgString: icon.replace("circle", "ellipse") },
		structure: {
			topicsRef: [topic("dev2pdb_1"), topic("dev2pdb_2")],
			sensorsRef: [
				{ sensorRef: "sensor_1", topicRef: "dev2pdb_1", sensorType: "Temperature", description: "Known, without icon nor measurements" },
				{ sensorRef: "sensor_2", topicRef: "dev2pdb_2", sensorType: "Rare", description: "Own", iconSvgString: icon, measurements: '{"rare":{"type":"number","label":"Rare","units":"-"}}' },
			],
			devices: [{ name: "PLC", topicsRef: ["dev2pdb_1"] }],
			folders: [{ path: ["North"] }],
			subassets: [{ name: "Valve", folder: ["North"], iconSvgString: icon, geolocationMode: "dynamic", topicsRef: [topic("dev2pdb_1")], sensorsRef: [], devices: [] as object[] }],
		},
		files: [{ path: "slides/s1/canvas/scene.json", size: scene.length }],
	};
	const body = { description: "From a file", iconSvgString: icon, iconRadio: 1, iconSizeFactor: 1, longitude: 2.113, latitude: 41.383, nature: "physical", geolocationMode: "static", file };
	const made = await must("an asset is made with a file", call(a.token, "POST", `/asset/${a.group.id}`, body));
	const { assetId, withFiles } = JSON.parse(made.text);
	check("its twin waits for its files", withFiles === true, made);
	const form = new FormData();
	form.append("file", new Blob([scene]), "scene.json");
	const part = `${api}/asset_file_part/${a.group.id}/${assetId}?path=${encodeURIComponent("slides/s1/canvas/scene.json")}`;
	const sent = await fetch(part, { method: "POST", headers: { Authorization: `Bearer ${a.token}` }, body: form });
	check("a file of its twin is uploaded", sent.status === 200, sent.status);
	await must("and its pipeline starts", call(a.token, "POST", `/asset_file_done/${a.group.id}/${assetId}`, { twin: file.twin }));
	const back = await json(a.token, `/asset_file/${a.group.id}/${assetId}`);
	const own = back.structure;
	check("its type and icon", back.asset.type === "Pump" && /circle/.test(back.asset.iconSvgString) && /ellipse/.test(back.asset.markerSvgString), back.asset);
	check("its topics and devices", own.topicsRef.length === 2 && own.devices.some((d: any) => d.name === "PLC" && d.topicsRef.join() === "dev2pdb_1"), own.devices);
	check("a known sensor has its icon and measurements", /<svg/.test(own.sensorsRef[0]?.iconSvgString) && "temperature" in JSON.parse(own.sensorsRef[0].measurements), own.sensorsRef[0]);
	check("another keeps its own", own.sensorsRef[1]?.sensorType === "Rare" && /circle/.test(own.sensorsRef[1].iconSvgString) && "rare" in JSON.parse(own.sensorsRef[1].measurements), own.sensorsRef[1]);
	check("its folder and subasset", own.folders?.[0]?.path.join() === "North" && own.subassets?.[0]?.name === "Valve" && own.subassets[0].geolocationMode === "dynamic" && own.subassets[0].folder.join() === "North", own.subassets);
	check("the files of its twin", back.files.length === 1 && back.files[0].path === "slides/s1/canvas/scene.json", back.files);
	const tabs = JSON.parse(back.twin.pipelineFileData).tabs;
	check("its pipeline, with its tabs", tabs.length === 2 && tabs[0].nodes[0].name === "Of the file" && tabs[1].class === "View", back.twin.pipelineFileData.slice(0, 300));
	await refused("a file that is not of an asset", call(a.token, "POST", `/asset/${a.group.id}`, { ...body, description: "Bad", file: { format: "x" } }));
	await refused("a file with a script in an icon", call(a.token, "POST", `/asset/${a.group.id}`, { ...body, description: "Bad", file: { ...file, structure: { ...file.structure, sensorsRef: [{ ...file.structure.sensorsRef[1], iconSvgString: "<svg><script/></svg>" }] } } }));
	await refused("a file with a path out of the twin", call(a.token, "POST", `/asset/${a.group.id}`, { ...body, description: "Bad", file: { ...file, files: [{ path: "slides/../../x", size: 1 }] } }));
	await refused("the file of an asset of B", call(a.token, "GET", `/asset_file/${a.group.id}/${b.asset.id}`));
	const intoB = await fetch(part.replace(`/${assetId}?`, `/${b.asset.id}?`), { method: "POST", headers: { Authorization: `Bearer ${a.token}` }, body: form });
	check("nor a file to the twin of B", intoB.status >= 400 && intoB.status < 500, intoB.status);
	await must("the asset of the file is deleted", call(a.token, "DELETE", `/asset/${a.group.id}/id/${assetId}`, { confirm: true }));
};

// A FEM model of the digital twin of each account, from its file to its deletion: pipelines, which is not here, is `root`
const femModels = async (root: string, a: Account, b: Account): Promise<void> => {
	const bytes = '{"nodes":[],"elements":[]}';
	const send = async (one: Account, id: string, token = one.token) => {
		const form = new FormData();
		form.append("file", new Blob([bytes]), "x.json");
		return (await fetch(`${api}/fem_model_source/${one.group.id}/${id}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form })).status;
	};
	const hash = "0123456789abcdef0123456789abcdef";
	const done = { state: "invalid", origin: "json", meshHash: hash, summary: { nodes: 8, parameters: { wind: { unit: "m/s", default: 25, min: 0, max: 60 }, wave: { default: { t: [0, 1], v: [0, 1] } } } }, problems: [{ level: "error", path: "materials", message: "missing" }] };
	for (const one of [a, b]) {
		const create = (name: string, sourceName = "beam.json") => call(one.token, "POST", `/fem_model/${one.group.id}/${one.twin.id}`, { name, sourceName });
		const model = JSON.parse((await must(`${one.mark}: a FEM model`, create("beam"))).text);
		one.femModel = model;
		check("it waits for its file", model.version?.state === "uploading" && model.version.version === 1, model);
		await refused("another with its name", create("beam"));
		await refused("a name with a path", create("../beam"));
		await refused("a file with a path", create("other", "../beam.json"));
		await refused("a claim without its file", call(root, "POST", `/fem_model_claim/${one.group.id}/${model.id}/1`));
		check("its file is uploaded", (await send(one, model.id)) === 200);
		check("only once", (await send(one, model.id)) === 409);
		const claim = (token: string) => call(token, "POST", `/fem_model_claim/${one.group.id}/${model.id}/1`);
		await refused("an administrator prepares it", claim(one.token));
		const claims = await Promise.all([claim(root), claim(root), claim(root)]);
		check("one replica takes it", claims.map((c) => c.status).sort().join() === "200,409,409", claims);
		await refused("it is not copied yet", call(one.token, "POST", `/fem_model_copy/${one.group.id}/${model.id}`, { name: "copy" }));
		const prepared = (token: string) => call(token, "POST", `/fem_model_prepared/${one.group.id}/${model.id}/1`, done);
		await refused("an administrator says what came of it", prepared(one.token));
		await must("it is prepared", prepared(root));
		await refused("only once", prepared(root));
		await must("a copy", call(one.token, "POST", `/fem_model_copy/${one.group.id}/${model.id}`, { name: "copy", title: "A copy" }));
		const list = await json(one.token, `/fem_models/${one.group.id}/${one.twin.id}`);
		check("the list has both, with what was found", list.length === 2 && list.every((m: any) => m.version.state === "invalid" && m.version.summary.nodes === 8 && m.version.problems[0].path === "materials"), list);
		await refused("the copy takes the name of the other", call(one.token, "PATCH", `/fem_model/${one.group.id}/${list[1].id}`, { name: "beam" }));
		await must("the copy is deleted", call(one.token, "DELETE", `/fem_model/${one.group.id}/${list[1].id}`));
		const viewer = await login(one.logins.viewer);
		const [seen, download] = [await call(viewer, "GET", `/fem_model_data/${one.group.id}/${model.id}/1`), await call(viewer, "GET", `/fem_model_download/${one.group.id}/${model.id}/1`)];
		// (503: a store that browsers do not reach)
		check("a Viewer sees its data and does not download it", [200, 503].includes(seen.status) && download.status === 403, [seen.status, download.status]);
		await refused("nor deletes it", call(viewer, "DELETE", `/fem_model/${one.group.id}/${model.id}`));

		// its draft: two Editors at once do not write over each other
		const of = `${one.group.id}/${model.id}`;
		const change = (revision: string, data: unknown = { problem: "structural" }, token = one.token) => call(token, "PUT", `/fem_model_draft/${of}`, { data, revision });
		await refused("a Viewer changes it", change("", undefined, viewer));
		await refused("a draft with a mesh", change("", { nodes: [] }));
		const both = await Promise.all([change(""), change("")]);
		check("one of two Editors makes the draft", both.map((c) => c.status).sort().join() === "200,409", both);
		const first = (await json(one.token, `/fem_model/${of}`)).draft;
		check("over the mesh of the version", first?.state === "preparing" && first.base === 1 && first.meshHash === hash, first);
		const save = (revision: string) => call(one.token, "POST", `/fem_model_version/${of}`, { revision, note: "thicker" });
		await refused("a version not checked", save(first.revision));
		const claimed = JSON.parse((await must("pipelines takes the draft", call(root, "POST", `/fem_model_claim/${of}/0`))).text);
		check("with its mesh and its data", claimed.revision === first.revision && claimed.mesh.includes(hash) && claimed.data.includes(first.revision), claimed);
		const second = JSON.parse((await must("it changes meanwhile", change(first.revision))).text).draft;
		const drafted = (revision: string) => call(root, "POST", `/fem_model_prepared/${of}/0`, { ...done, state: "ready", problems: [], revision });
		await refused("what came of the draft of before", drafted(first.revision));
		await must("the new one is prepared too", call(root, "POST", `/fem_model_claim/${of}/0`));
		await must("and is ready", drafted(second.revision));
		const versions = await Promise.all([save(second.revision), save(second.revision)]);
		check("it is saved once", versions.map((c) => c.status).sort().join() === "201,409", versions);
		const saved = await json(one.token, `/fem_model/${of}`);
		check("as the version 2, and there is no draft", saved.version.version === 2 && saved.version.state === "ready" && saved.version.note === "thicker" && saved.draft === null, saved);
		check("the versions are both", (await json(viewer, `/fem_model_versions/${of}`)).map((v: any) => v.version).join() === "2,1");
		await refused("a change on the draft that was saved", change(second.revision));
		const again = JSON.parse((await must("another draft", change(""))).text).draft;
		await refused("it is left by who has not seen it", call(one.token, "DELETE", `/fem_model_draft/${of}?revision=${second.revision}`));

		// its mesh, made again from other files; the data are those that it has
		const mesh = (meshing: unknown, revision: string, token = one.token) => call(token, "POST", `/fem_model_mesh/${of}`, { meshing, revision });
		const otherFile = async (name: string, revision: string, token = one.token) => {
			const form = new FormData();
			form.append("file", new Blob([bytes]), name);
			const answer = await fetch(`${api}/fem_model_file/${of}?revision=${revision}&name=${encodeURIComponent(name)}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
			return { status: answer.status, text: await answer.text() };
		};
		await refused("the mesh of a JSON is made again", mesh({ scene: {} }, again.revision));
		await refused("a Viewer brings another file", otherFile("yard.glb", again.revision, viewer));
		await refused("another file over a draft that changed", otherFile("yard.glb", second.revision));
		await refused("a file of another kind", otherFile("yard.exe", again.revision));
		const scene = JSON.parse((await must("a scene for the model", otherFile("yard.glb", again.revision))).text).draft;
		check("its mesh is being made", scene?.state === "preparing" && scene.task === "geometry" && scene.sourceName === "yard.glb" && scene.meshHash === hash && scene.base === 2, scene);
		await refused("its data change meanwhile", change(scene.revision));
		await refused("a scene as a CAD file", mesh({ cad: {} }, scene.revision));
		await refused("a Viewer makes its mesh", mesh({ scene: {} }, scene.revision, viewer));
		const finer = JSON.parse((await must("with other sizes", mesh({ scene: { shellSize: 0.2 } }, scene.revision))).text).draft;
		const taken = JSON.parse((await must("pipelines takes it", call(root, "POST", `/fem_model_claim/${of}/0`))).text);
		check("with its file, how it is meshed and the model of now", taken.source.endsWith(`draft/${finer.revision}/source/yard.glb`) && taken.meshing.scene.shellSize === 0.2 && taken.mesh.includes(hash) && taken.data.includes(finer.revision) && taken.keepFile === false, taken);
		await must("it is too large for pipelines", call(root, "POST", `/fem_model_prepared/${of}/0`, { state: "failed", error: "too large", tooLarge: true, revision: finer.revision }));
		const large = (await json(one.token, `/fem_model/${of}`)).draft;
		check("without fem_runner it says so, and keeps its mesh", large.state === "failed" && large.error.includes("fem_runner") && large.meshHash === hash, large);
		const cad = JSON.parse((await must("a CAD file", otherFile("plate.step", large.revision))).text).draft;
		check("is for fem_runner", cad.state === "failed" && cad.error.includes("fem_runner") && cad.sourceName === "plate.step", cad);
		const kept = JSON.parse((await must("its data change after that", change(cad.revision))).text).draft;
		check("over the file of its mesh", kept.sourceName === "beam.json" && kept.task === "data" && kept.meshHash === hash, kept);
		await must("it is left", call(one.token, "DELETE", `/fem_model_draft/${of}?revision=${kept.revision}`));

		// a CAD file is a geometry without a mesh until it is asked for (what fem_runner does is done here by hand)
		await refused("groups of a geometry in the draft of a JSON", call(one.token, "PUT", `/fem_model_draft/${of}`, { data: { problem: "structural" }, revision: "", meshing: { cad: {} } }));
		const plate = JSON.parse((await must("a CAD file as a model", create("plate", "plate.step"))).text);
		check("its file is uploaded", (await send(one, plate.id)) === 200);
		const ofPlate = `${one.group.id}/${plate.id}`;
		const readAgain = (version: number) => db.query("UPDATE platform.fem_model_version SET state = 'preparing', job_id = '', attempts = 0, attempted = NULL WHERE fem_model_id = $1 AND version = $2", [plate.id, version]);
		await readAgain(1);
		const geometry = { ...done, state: "geometry", origin: "cad", problems: [], meshing: { cad: {} } };
		await must("its geometry is read", call(root, "POST", `/fem_model_prepared/${ofPlate}/1`, geometry));
		const noMesh = await call(one.token, "POST", `/fem_model_run/${ofPlate}`, { version: 1, slide: "" });
		check("it is not calculated without a mesh", noMesh.status === 409 && noMesh.text.includes("no mesh yet"), noMesh.text);
		const groups = { cad: { groups: { Foot: { faces: [{ tag: 3 }] } } } };
		const give = (revision: string, more = {}) => call(one.token, "PUT", `/fem_model_draft/${ofPlate}`, { data: { problem: "structural", supports: [{ nodes: "Foot", fix: "fixed" }] }, revision, ...more });
		await refused("groups that are not of a CAD file", give("", { meshing: { scene: {} } }));
		const named = JSON.parse((await must("a support on a new group of its faces", give("", { meshing: groups }))).text).draft;
		check("the draft has the group", named.state === "preparing" && named.task === "data" && named.meshing.cad.groups.Foot.faces[0].tag === 3, named);
		const next = JSON.parse((await must("another change before it is prepared", give(named.revision))).text).draft;
		check("keeps it", next.meshing.cad.groups?.Foot !== undefined, next);
		const takenPlate = JSON.parse((await must("pipelines takes it", call(root, "POST", `/fem_model_claim/${ofPlate}/0`))).text);
		check("with the groups, and no file to read", takenPlate.meshing.cad.groups.Foot !== undefined && takenPlate.source === undefined, takenPlate);
		await must("and gives its mesh the group", call(root, "POST", `/fem_model_prepared/${ofPlate}/0`, { ...geometry, meshHash: hash.replace("0", "1"), meshing: groups, revision: next.revision }));
		const savedPlate = JSON.parse((await must("it is saved without a mesh", call(one.token, "POST", `/fem_model_version/${ofPlate}`, { revision: next.revision, note: "" }))).text);
		check("as its version 2", savedPlate.version.version === 2 && savedPlate.version.state === "geometry", savedPlate);
		const byNode = await call(one.token, "POST", `/fem_job/${one.group.id}`, { kind: "viewer", femModel: { name: "plate" }, digitalTwinId: one.twin.id });
		check("nor is it calculated by a node", byNode.status === 409, byNode.text);
		await must("it is deleted", call(one.token, "DELETE", `/fem_model/${ofPlate}`));

		// its runs (fem_runner is not here)
		const calculate = (version: number, slide = "", token = one.token) => call(token, "POST", `/fem_model_run/${of}`, { version, slide });
		await refused("a version with errors is calculated", calculate(1));
		await refused("a Viewer calculates", calculate(2, "", viewer));
		await refused("in a slide that is not there", calculate(2, "no-such-slide"));
		const sent = await calculate(2);
		check("without fem_runner it says so", sent.status === 503, `${sent.status} ${sent.text.slice(0, 200)}`);
		// with values of its parameters, from the tab and from a FEM Runner node, which names the model
		const withValues = async (parameters: unknown) => (await call(one.token, "POST", `/fem_model_run/${of}`, { version: 2, parameters })).status;
		check("a parameter that it has not, out of its limits, or that is not a table", (await Promise.all([{ rain: 1 }, { wind: 61 }, { wind: [10, 99] }, { wave: 3 }, { wind: "1" }, 5].map(withValues))).every((s) => s === 400));
		check("one value, several and a table are taken", (await Promise.all([{ wind: 30 }, { wind: [10, 20, 30] }, { wave: { dt: 0.5, v: [1, 2, 3] } }, undefined].map(withValues))).every((s) => s === 503));
		const byName = (femModel: unknown, parameters?: unknown, kind = "viewer", token = one.token) => call(token, "POST", `/fem_job/${one.group.id}`, { kind, femModel, parameters, digitalTwinId: one.twin.id });
		check("a node calculates the last version without errors", (await byName({ name: "beam" }, { wind: 30 })).status === 503);
		check("not another model, a version that is not there nor one with errors", (await Promise.all([{ name: "other" }, { name: "beam", version: 9 }, { name: "beam", version: 1 }].map(async (m) => (await byName(m)).status))).join() === "404,404,409");
		await refused("a list of values for a result of numbers", byName({ name: "beam" }, { wind: [10, 20] }, "solve"));
		await refused("a Viewer calculates it by its name", byName({ name: "beam" }, {}, "viewer", viewer));
		// the model of a FEM Runner node, kept (the calculation itself is refused: fem_runner is not here)
		const sentModel = (load: number) => ({ problem: "structural", loads: [{ nodes: "tip", fy: load, fx: "{{param.wind}}" }], parameters: { wind: { default: 5, max: 60 } } });
		const keep = async (model: unknown, more = {}, token = root) => (await call(token, "POST", `/fem_job/${one.group.id}`, { kind: "viewer", model, keepModel: "kept", digitalTwinId: one.twin.id, source: "pipeline", ...more })).status;
		const keptModel = async () => (await json(one.token, `/fem_models/${one.group.id}/${one.twin.id}`)).find((m: any) => m.name === "kept");
		check("a Viewer keeps no model", (await keep(sentModel(1), { source: undefined }, viewer)) === 403 && !(await keptModel()));
		check("nor one with a name that is not valid, without its digital twin or for a study", (await Promise.all([{ keepModel: "a b" }, { digitalTwinId: undefined }, { kind: "parametric" }].map((m) => keep(sentModel(1), m)))).every((s) => s === 400));
		check("values out of the limits of the model sent, and a list", (await Promise.all([{ wind: 61 }, { rain: 1 }, { wind: [1, 2] }].map((parameters) => keep(sentModel(1), { parameters })))).every((s) => s === 400) && !(await keptModel()));
		for (const [load, wind] of [[1, 5], [1, 30], [2, 30], [2, 40]]) await keep(sentModel(load), { parameters: { wind } });
		const madeHere = await keptModel();
		check("a version for each model, not for each calculation", madeHere?.version.version === 2 && madeHere.madeBy === "pipeline" && madeHere.version.state === "preparing", madeHere);
		check("two at once make one", (await Promise.all([keep(sentModel(3)), keep(sentModel(3))])).every((s) => s === 503) && (await keptModel()).version.version === 3);
		check("not over the model of an Editor", (await keep(sentModel(1), { keepModel: "beam" })) === 409);
		const keptClaim = await call(root, "POST", `/fem_model_claim/${one.group.id}/${madeHere.id}/3`);
		check("pipelines reads the model that was sent", keptClaim.status === 200 && JSON.parse(keptClaim.text).source.endsWith("/versions/3/source/model.json"), keptClaim.text);
		await must("and prepares it", call(root, "POST", `/fem_model_prepared/${one.group.id}/${madeHere.id}/3`, { ...done, state: "ready", problems: [] }));
		await refused("it is not changed here", call(one.token, "PUT", `/fem_model_draft/${one.group.id}/${madeHere.id}`, { data: { problem: "structural" }, revision: "" }));
		await refused("nor its name", call(one.token, "PATCH", `/fem_model/${one.group.id}/${madeHere.id}`, { name: "mine" }));
		await must("its title is", call(one.token, "PATCH", `/fem_model/${one.group.id}/${madeHere.id}`, { title: "Made by a node" }));
		const copied = JSON.parse((await must("it is duplicated", call(one.token, "POST", `/fem_model_copy/${one.group.id}/${madeHere.id}`, { name: "mine" }))).text);
		check("and the copy is of who copies it", copied.madeBy === "" && copied.version.version === 1 && copied.version.state === "ready", copied);
		await must("the copy changes", call(one.token, "PUT", `/fem_model_draft/${one.group.id}/${copied.id}`, { data: { problem: "structural" }, revision: "" }));
		await db.query(
			`INSERT INTO platform.fem_model_version (fem_model_id, version, state, mesh_hash) SELECT $1, n, 'ready', $2 FROM generate_series(4, 14) n`,
			[madeHere.id, hash]
		);
		const keptJobs = ["done", "queued"].map((state) => `fj_${one.mark.replace(/[^A-Za-z0-9]/g, "")}${run}keep${state}`);
		for (const [i, id] of keptJobs.entries()) {
			await db.query(
				`INSERT INTO platform.fem_job (id, org_id, group_id, digital_twin_id, kind, source, state, fem_model_id, fem_model_version, dispatch)
				VALUES ($1, $2, $3, $4, 'viewer', 'pipeline', $5, $6, $7, 'waiting')`,
				[id, one.org.id, one.group.id, one.twin.id, i === 0 ? "done" : "queued", madeHere.id, i === 0 ? 3 : 14]
			);
		}
		await db.query("UPDATE platform.fem_model_version SET state = 'failed' WHERE fem_model_id = $1 AND state = 'preparing'", [madeHere.id]);
		await must("a calculation ends", call(one.token, "POST", `/fem_job_cancel/${one.group.id}/${keptJobs[1]}`));
		const keptVersions = (await json(one.token, `/fem_model_versions/${one.group.id}/${madeHere.id}`)).map((v: any) => v.version).join();
		check("the last ten versions stay, and the one with results", keptVersions === "14,13,12,11,10,9,8,7,6,5,3", keptVersions);
		for (const id of [copied.id, madeHere.id]) await must("it is deleted", call(one.token, "DELETE", `/fem_model/${one.group.id}/${id}`));
		const runs = [`fj_${one.mark.replace(/[^A-Za-z0-9]/g, "")}${run}done0`, `fj_${one.mark.replace(/[^A-Za-z0-9]/g, "")}${run}busy0`];
		for (const [i, id] of runs.entries()) {
			await db.query(
				`INSERT INTO platform.fem_job (id, org_id, group_id, digital_twin_id, kind, source, state, fem_model_id, fem_model_version, dispatch)
				VALUES ($1, $2, $3, $4, 'viewer', 'frontend', $5, $6, 2, 'sent')`,
				[id, one.org.id, one.group.id, one.twin.id, i === 0 ? "done" : "running", model.id]
			);
		}
		one.femRun = runs[0];
		const last = (query: string, token = viewer) => call(token, "GET", `/fem_model_last_run/${one.group.id}/${one.twin.id}?${query}`);
		const lastRun = await last("model=beam");
		check("a FEM Results node finds the last calculation done of a model", lastRun.status === 200 && JSON.parse(lastRun.text).id === runs[0], `${lastRun.status} ${lastRun.text.slice(0, 200)}`);
		check("not of another version, nor of a model that is not there", (await Promise.all(["model=beam&version=2", "model=beam&version=1", "model=other", "model=../x", ""].map(async (q) => (await last(q)).status))).join() === "200,404,404,400,400");
		const repeat = (id: string, more = {}) => call(one.token, "POST", `/fem_model_run/${of}`, { repeat: id, ...more });
		check("a run is repeated with its version and values", (await repeat(runs[0])).status === 503);
		await refused("one that is not there", repeat("fj_nothing00000"));
		await refused("with other values", repeat(runs[0], { parameters: { wind: 3 } }));
		const running = await call(one.token, "DELETE", `/fem_model/${of}`);
		check("a model being calculated is not deleted", running.status === 409, running);
		await refused("nor the run", call(one.token, "DELETE", `/fem_model_run/${one.group.id}/${runs[1]}`));
		await must("a run is pinned", call(one.token, "PATCH", `/fem_model_run/${one.group.id}/${runs[0]}`, { pinned: true }));
		await refused("a Viewer unpins it", call(viewer, "PATCH", `/fem_model_run/${one.group.id}/${runs[0]}`, { pinned: false }));
		await db.query("UPDATE platform.fem_job SET state = 'cancelled' WHERE id = $1", [runs[1]]);
		await must("the one that ended is deleted", call(one.token, "DELETE", `/fem_model_run/${one.group.id}/${runs[1]}`));
		const left = await json(viewer, `/fem_model_runs/${of}`);
		check("the other one stays, and its row for the quota", left.length === 1 && left[0].pinned && left[0].version === 2 && (await db.query("SELECT results FROM platform.fem_job WHERE id = $1", [runs[1]])).rows[0].results === "hidden", left);
		check("no slide shows it", (await json(viewer, `/fem_model_shown/${one.group.id}/${one.twin.id}`)).length === 0);
	}
	await refused("the FEM model of B in the group of A", call(a.token, "GET", `/fem_model/${a.group.id}/${b.femModel.id}`));
	await refused("a run of B repeated in a model of A", call(a.token, "POST", `/fem_model_run/${a.group.id}/${a.femModel.id}`, { repeat: b.femRun }));
	await refused("a run of B in the group of A", call(a.token, "DELETE", `/fem_model_run/${a.group.id}/${b.femRun}`));
	await refused("the last calculation of the FEM model of B", call(a.token, "GET", `/fem_model_last_run/${a.group.id}/${b.twin.id}?model=beam`));
	await refused("the FEM model of B by its name", call(a.token, "POST", `/fem_job/${a.group.id}`, { kind: "viewer", femModel: { name: "beam" }, digitalTwinId: b.twin.id }));
	await refused("a model kept in the twin of B", call(a.token, "POST", `/fem_job/${a.group.id}`, { kind: "viewer", model: { problem: "structural" }, keepModel: "x", digitalTwinId: b.twin.id }));
	await refused("a FEM model in the twin of B", call(a.token, "POST", `/fem_model/${a.group.id}/${b.twin.id}`, { name: "x", sourceName: "x.json" }));
	const sent = await send(a, b.femModel.id);
	check("nor its file", sent === 404, sent);
};

// The path of a route with what is of `other`; `own`: with the organization and the group of the caller, and the rest of
// `other`; written: how the ids of `other` are written
// an id as it is, with something behind, or in capitals, which the database takes as the same
type Written = "" | "x" | "capitals";
const writeId = (id: string, written: Written): string => (written === "capitals" ? id.toUpperCase() : id + written);
const fill = (route: string, other: Account, own?: Account, written: Written = ""): string => {
	const itemOf = (): any => {
		if (route.startsWith("/asset_s3")) return other.folder;
		if (route.startsWith("/sensor")) return other.sensor;
		if (route.startsWith("/topic")) return other.topic;
		if (route.startsWith("/ml_model")) return other.model;
		if (route.startsWith("/digital_twin")) return other.twin;
		if (route.startsWith("/asset")) return other.asset;
		if (route.startsWith("/group/:orgId")) return other.group;
		if (/user|member/.test(route)) return { id: other.userId };
		return other.org;
	};
	const values: Record<string, unknown> = {
		orgId: (own ?? other).org.id, groupId: (own ?? other).group.id, accountId: (own ?? other).accountId, userId: other.userId, propName: "id",
		propValue: itemOf()?.id, assetId: other.asset.id, digitalTwinId: other.twin?.id, nodeUid: other.node?.node_uid, floorId: other.floor.id,
		buildingId: other.building.id, spaceId: other.space?.id, topicId: other.topic.id, mlModelId: other.model?.id, femModelId: other.femModel?.id, version: 1, id: other.channel?.id,
		login: other.logins.viewer, whoToRemove: "allNotOrgAdminUsers", provider: "aemet", providerId: other.providerId, folderName: other.folder?.foldername, fileName: "a.txt",
		folder: "3dModel", date: "2026-01-01", initDate: "2026-01-01", finalDate: "2026-12-31", skillName: "test", refreshTokenId: randomUUID(), telegramUserId: 1, eventId: 1, jobId: other.femRun ?? 1, token: "x",
	};
	return route.replace(/:(\w+)/g, (_, name: string) =>
		encodeURIComponent(writeId(String(values[name] ?? 1), /^(assetId|digitalTwinId|topicId|mlModelId|femModelId|propValue|floorId|buildingId|spaceId|userId|id)$/.test(name) ? written : ""))
	);
};

// The providers of an account and what its organizations may use of them (docs/arquitectura_cuentas.md §15)
const providers = async (root: string, a: Account, b: Account): Promise<void> => {
	const [own, org] = [`/account/${a.accountId}/llm_provider`, `/organization/id/${a.org.id}`];
	const orgAdmin = await login(a.logins.org);
	await refused("A grants a model of a provider of B", call(a.token, "PATCH", org, { llmModels: [{ providerId: b.providerId, model: "gpt-x" }] }));
	await refused("A makes an organization with it", call(a.token, "POST", "/organization", { ...a.organization, name: "Other", acronym: "OTH", llmModels: [{ providerId: b.providerId, model: "gpt-x" }] }));
	await refused("A sends its key to another address without writing it", call(a.token, "PUT", `${own}/${a.providerId}`, { ...a.provider, key: "", url: "http://a.invalid" }));
	await refused("A changes the provider of B by its account", call(a.token, "PUT", `${own}/${b.providerId}`, a.provider));
	await refused("two providers with the same name", call(a.token, "POST", own, a.provider));
	await refused("one without a key", call(a.token, "POST", own, { ...a.provider, name: "Other", key: "" }));
	await refused("one whose address is a file", call(a.token, "POST", own, { ...a.provider, name: "Other", url: "file:///etc/passwd" }));
	await must("A changes its name, and keeps its key", call(a.token, "PUT", `${own}/${a.providerId}`, { ...a.provider, key: "", name: `${a.mark} renamed` }));
	await refused("the administrator of the organization sees the providers", call(orgAdmin, "GET", `${own}s`));
	await refused("or changes what it may use", call(orgAdmin, "PATCH", org, { llmModels: [] }));
	await refused("or sets a key of data", call(orgAdmin, "PUT", `/account/${a.accountId}/geo_provider_key/cds`, { key: "x" }));

	const answers = [
		await must("A lists its providers", call(a.token, "GET", `${own}s`)),
		await must("A lists its keys of data", call(a.token, "GET", `/account/${a.accountId}/geo_provider_keys`)),
		await must("A reads its organization", call(a.token, "GET", org)),
		await must("its administrator sees what it has", call(orgAdmin, "GET", `/organization_providers/${a.org.id}`)),
		await must("the models of a group", call(orgAdmin, "GET", `/group_llm_models/${a.group.id}`)),
	].map((answer) => answer.text);
	check("nobody sees a key", answers.every((text) => !/secretkey|geokey|encrypted|hashed/i.test(text)), answers);
	check("the nodes choose among the models granted, without those of voice", JSON.parse(answers[4]).models.map((m: any) => m.id).join() === "gpt-x", answers[4]);
	const given = (await json(root, `/organization_full_info/id/${a.org.id}`)).llmProviders;
	check("pipelines gets the providers with something granted", given?.length === 1 && given[0].encryptedKey !== "" && given[0].models.join() === "gpt-x,gpt-4o-mini-transcribe", given);

	const secret = `/geo_provider_key_secret/${a.org.id}`;
	await must("pipelines gets the key of data granted", call(root, "GET", `${secret}/aemet`));
	await must("A takes it away from its organization", call(a.token, "PATCH", org, { geoProviders: [] }));
	await refused("pipelines gets it no more", call(root, "GET", `${secret}/aemet`));

	// a pipeline with a model that the organization does not have
	await db.query(`UPDATE platform."group" SET llm_enabled = true WHERE id = $1`, [a.group.id]);
	const twin = await one("SELECT id FROM platform.digital_twin WHERE account_id = $1 LIMIT 1", [a.accountId]);
	if (twin) {
		const save = (settings: object) => call(a.token, "PATCH", `/digital_twin_pipeline/${a.group.id}/${twin.id}`, {
			pipelineFileName: "p.json", pipelineFileLastModifDate: "x",
			nodes: [{ nodeUid: "n1", name: "Agent", type: "AiAgent", x: 0, y: 0, numOutputs: 1, settings: JSON.stringify({ systemPrompt: "x", ...settings }), wires: [[]], debug: "off" }],
		});
		await must("a pipeline with a model granted", save({ llmModel: "gpt-x" }));
		await must("written as before, with its provider", save({ llmModel: "openai:gpt-x" }));
		const wrong = await save({ llmModel: "gpt-other" });
		check("not with another one", wrong.status >= 400 && /gpt-other of the node/.test(wrong.text), wrong);
		check("nor for its images", (await save({ llmModel: "gpt-x", imageModel: "gpt-other" })).status >= 400);
	} else check("A has a digital twin to try its models", false);

	// the limit of the organization
	const blocked = async () => (await json(root, "/llm_usage_blocked")).orgs.includes(a.org.id);
	check("below its limit it is not stopped", !(await blocked()));
	const used = JSON.parse((await must("it uses its tokens", call(root, "POST", "/llm_usage", { records: [{ orgId: a.org.id, groupId: a.group.id, source: "ai_agent", inputTokens: 1000 }] }))).text);
	check("at its limit it is stopped, and told once", used.orgs[0].blocked && used.orgs[0].notify === "limit" && (await blocked()), used);
	await must("A raises it", call(a.token, "PATCH", org, { llmMonthlyTokenLimit: 0 }));
	check("and it goes on", !(await blocked()));
	const left = await one("SELECT count(*)::int AS n FROM platform.org_llm_model WHERE org_id = $1", [a.org.id]);
	check("what was not sent stays as it was", left.n === 2, left);
	await must("A deletes its provider", call(a.token, "DELETE", `${own}/${a.providerId}`));
	check("and its organization has no models", (await json(orgAdmin, `/organization_providers/${a.org.id}`)).models.length === 0);
};

// A body that most routes accept, with what is of `other` in its references
const anyBody = (other: Account): object => ({
	name: "taken", acronym: "TAKEN", description: "taken", text: "taken", role: "Admin", buildingId: other.building.id, buildingIds: [other.building.id],
	mainBuildingId: other.building.id, confirm: true, mode: "all", places: [], topicType: "dev2pdb", natsAccessControl: "None",
	iconRadio: 1, iconSizeFactor: 1, longitude: 1, latitude: 1, sensorRef: "x", topicId: other.topic.id, type: "taken", isPredefined: false,
	users: [], membersArray: [], groupMembersArray: [], limit: 1, monthlyTokenLimit: 1, timezone: "UTC", llmEnabled: false, gpuUsageEnabled: false,
	telegramEnabled: false, telegramInvitationLink: "x", telegramChatId: "x", geoJsonData: other.site.geoJsonData, groupAdminDataArray: [], key: "x",
	floorNumber: 0, address: "x", city: "x", zipCode: "x", state: "x", country: "x", buildingFileName: "x", buildingFileLastModifDate: "x",
});

const snapshot = async (accountId: string): Promise<Record<string, string>> => {
	const tables = await db.query<{ name: string }>(
		`SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
		WHERE c.table_schema = 'platform' AND c.column_name = 'account_id' AND t.table_type = 'BASE TABLE'`
	);
	const sums: Record<string, string> = {};
	const sum = async (name: string, sql: string) => {
		const rows = (await db.query(sql, [accountId])).rows.map((row) => JSON.stringify(row)).sort();
		sums[name] = `${rows.length} ${createHash("md5").update(rows.join("\n")).digest("hex")}`;
	};
	for (const { name } of tables.rows) await sum(name, `SELECT * FROM platform."${name}" WHERE account_id = $1`);
	await sum("account", "SELECT * FROM platform.account WHERE id = $1");
	await sum(
		"user",
		`SELECT u.id, u.login, u.email, u.name, u.password_hash, u.is_disabled, u.is_platform_admin FROM platform."user" u
		JOIN platform.account_member m ON m.user_id = u.id WHERE m.account_id = $1`
	);
	return sums;
};

const inParallel = async <T>(items: T[], action: (item: T) => Promise<void>, width = 12): Promise<void> => {
	const queue = [...items];
	await Promise.all(Array.from({ length: width }, async () => { while (queue.length) await action(queue.shift()); }));
};

// A role that starts from Editor: what it has of the tabs of each class of the pipelines, by every way to them
const testEditorRole = async (a: Account, twin: any, give: (roleId: unknown, roleInGroup?: string) => Promise<IAnswer>): Promise<void> => {
	const { id: groupId } = a.group;
	const of = `${groupId}/${twin.id}`;
	const names = { pipelineFileName: "-", pipelineFileLastModifDate: "-" };
	const node = (nodeUid: string, type: string, settings: object) => ({ nodeUid, name: nodeUid, type, x: 0, y: 0, numOutputs: 0, settings: JSON.stringify(settings), wires: [] as unknown[] });
	const tab = (tabUid: string, tabClass: string, nodes: unknown[], more = {}) => ({ tabUid, name: tabUid, class: tabClass, enabled: true, nodes, ...more });
	const save = (token: string, body: object) => call(token, "PATCH", `/digital_twin_pipeline/${of}`, { ...names, ...body });
	const script = "function process(msg) { return msg; }";
	const secret = node("rw1", "Comment", { comment: "x", apiKey: "k3y", headers: [{ key: "Authorization", value: "k3y" }, { key: "Accept", value: "json" }] });
	await must("a tab of each class", save(a.token, { replace: true, tabs: [
		tab("roleview", "View", [node("rv1", "Comment", { comment: "x" })]),
		tab("roleoperate", "Operate", [secret, node("rw2", "Function", { onMessageScript: script }), node("rw3", "Alarm", { description: "Too hot", secretNote: "k3y" })]),
	] }));

	const roles = `/group_role/${groupId}`;
	const permissions = { slideTags: null as unknown, simulators: true, chat: true, actions: null as unknown, femModels: true, viewTabs: "edit", operateTabs: "see", femModelsEdit: false };
	const builder = { name: "Builder", description: "", base: "Editor", permissions };
	for (const [name, more] of Object.entries({ "one from Editor without some slides": { slideTags: ["Operation"] }, "a level that there is not": { viewTabs: "all" },
		"who edits the FEM models that it does not see": { femModels: false, femModelsEdit: true } }))
		await refused(name, call(a.token, "POST", roles, { ...builder, permissions: { ...permissions, ...more } }));
	const made = JSON.parse((await must("a role from Editor", call(a.token, "POST", roles, builder))).text);
	await refused("it is given to a Viewer", give(made.id));
	await must("it is given to an Editor", give(made.id, "Editor"));
	const level = async (more: object): Promise<void> => { await must(`the role has ${JSON.stringify(more)}`, call(a.token, "PUT", `${roles}/${made.id}`, { ...builder, permissions: { ...permissions, ...more } })); };
	const member = await login(a.logins.viewer);
	const tabsOf = async (token = member): Promise<any[]> => (await json(token, `/digital_twin_pipeline/${of}`)).tabs.filter((t: any) => t.tabUid.startsWith("role"));
	// the same pipeline in the lists of the digital twins
	const listed = async (url: string): Promise<any[]> => {
		const got = await json(member, url);
		const found = Array.isArray(got) ? got.find((t: any) => t.id === twin.id) : got;
		return JSON.parse(found.pipelineFileData).tabs.filter((t: any) => t.tabUid.startsWith("role"));
	};
	const ways = ["/digital_twins/user_managed/", `/digital_twins_in_group/${groupId}`, `/digital_twin/${groupId}/id/${twin.id}`];

	let seen = await tabsOf();
	check("it sees the tabs", seen.length === 2, seen);
	check("without the keys, and with the scripts", !JSON.stringify(seen).includes("k3y") && JSON.stringify(seen).includes("return msg") && JSON.stringify(seen).includes("json"), seen);
	for (const way of ways) check(`nor by ${way.split("/")[1]}`, !JSON.stringify(await listed(way)).includes("k3y") && (await listed(way)).length === 2);
	check("an administrator has them", JSON.stringify(await tabsOf(a.token)).includes("k3y"));
	const view = seen.find((t) => t.class === "View");
	const operate = seen.find((t) => t.class === "Operate");
	await must("it changes the View tab", save(member, { tabs: [tab("roleview", "View", [node("rv1", "Comment", { comment: "y" })], { revision: view.revision })] }));
	const again = (await tabsOf()).find((t) => t.class === "View");
	for (const [name, body] of Object.entries({
		"it saves the Operate tab": { tabs: [tab("roleoperate", "Operate", operate.nodes, { revision: operate.revision })] },
		"it makes it a View tab": { tabs: [tab("roleoperate", "View", [], { revision: operate.revision })] },
		"it makes an Operate tab of the View one": { tabs: [tab("roleview", "Operate", again.nodes, { revision: again.revision })] },
		"it makes an Operate tab": { tabs: [tab("rolenew", "Operate", [])] },
		"it deletes the Operate tab": { tabs: [], deletedTabs: ["roleoperate"] },
		"it replaces the pipeline": { tabs: [again], replace: true },
		"it saves a list of nodes": { nodes: [node("x", "Comment", {})] },
	})) await refused(name, save(member, body));
	const problem = JSON.parse((await call(member, "POST", `/digital_twin_pipeline_check/${of}`, { ...names, tabs: [tab("rolenew", "Operate", [])] })).text).problem;
	check("the check says why not", /does not edit the Operate tabs/.test(problem), problem);
	const act = (body: object) => call(member, "POST", `/digital_twin_pipeline_action/${of}`, { action: "restart", reinitialize: false, ...body });
	await must("it starts its tab", act({ tabs: ["roleview"] }));
	await refused("it starts one that it only sees", act({ tabs: ["roleoperate"] }));
	await must("the whole pipeline is then its tabs", act({}));
	await refused("it deletes the pipeline", call(member, "DELETE", `/digital_twin_pipeline/${of}`, names));
	await refused("it deletes the digital twin", call(member, "DELETE", `/digital_twin/${of}?confirmDataLoss=true`));
	await refused("it deletes its asset", call(member, "DELETE", `/asset/${groupId}/id/${twin.asset_id}?confirmDataLoss=true`));
	const file = `${groupId}/${twin.asset_id}`;
	await refused("it takes the file of the asset", call(member, "GET", `/asset_file/${file}`));
	await refused("it finishes one", call(member, "POST", `/asset_file_done/${file}`, {}));
	await must("it sees the FEM models", call(member, "GET", `/fem_models/${of}`));
	await refused("it makes one", call(member, "POST", `/fem_model/${of}`, { name: "x", sourceName: "x.json" }));
	await refused("it sends a calculation", call(member, "POST", `/fem_job/${groupId}`, {}));
	const layout = (await json(member, `/viewer_layout/${of}`)).layout;
	check("it sees all the slides", layout.slides.length === 2, layout);
	await must("and saves them", call(member, "PUT", `/viewer_layout/${of}`, { layout }));
	const ofPipelines = await json(await login(ADMIN_LOGIN, ADMIN_PASSWORD), `/application/group_role/${groupId}/${a.logins.viewer}`);
	check("pipelines knows its levels", ofPipelines.role === "Editor" && ofPipelines.groupRole?.permissions.operateTabs === "see" && ofPipelines.groupRole.permissions.viewTabs === "edit", ofPipelines);

	await level({ operateTabs: "run" });
	await must("with Run it starts the Operate tab", act({ tabs: ["roleoperate"] }));
	await refused("but does not change it", save(member, { tabs: [], deletedTabs: ["roleoperate"] }));
	check("nor sees its keys", !JSON.stringify(await tabsOf()).includes("k3y"));
	await level({ operateTabs: "hidden" });
	seen = await tabsOf();
	check("it does not know the hidden tab", seen.length === 1 && seen[0].tabUid === "roleview", seen);
	for (const way of ways) {
		const hidden = (await listed(way)).find((t) => t.class === "Operate");
		check(`in ${way.split("/")[1]} it has no name, and only what the pages need`, hidden.hidden === true && hidden.name === "" && hidden.nodes.map((n: any) => n.type).join() === "Alarm" && !JSON.stringify(hidden).includes("k3y"), hidden);
	}
	await refused("it starts the hidden tab", act({ tabs: ["roleoperate"] }));
	const answer = JSON.parse((await must("it saves its tab again", save(member, { tabs: [], tabOrder: ["roleview"] }))).text);
	check("whose answer does not tell the hidden one", !JSON.stringify(answer).includes("roleoperate"), answer);
	check("which is still there", (await tabsOf(a.token)).length === 2);
	await refused("the role with a member starts from Viewer", call(a.token, "PUT", `${roles}/${made.id}`, { ...builder, base: "Viewer" }));
	await level({ operateTabs: "edit", femModelsEdit: true });
	check("with Edit in both it has the keys", JSON.stringify(await tabsOf()).includes("k3y"));
	await must("and the file of the asset", call(member, "GET", `/asset_file/${file}`));

	await must("the member is a Viewer again", give(null));
	await must("the role from Editor is deleted", call(a.token, "DELETE", `${roles}/${made.id}`));
};

// The roles by folders of the asset graph (docs/roles_por_carpetas.md): a member with the folder North against all the routes
// with what is in South
const testFolders = async (a: Account, give: (roleId: unknown, roleInGroup?: string) => Promise<IAnswer>): Promise<void> => {
	const { id: groupId } = a.group;
	const graph = `/asset_graph/${groupId}`;
	const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#555"/></svg>';
	const folder = async (name: string, parentNodeUid: unknown = null): Promise<string> =>
		JSON.parse((await must(`the folder ${name}`, call(a.token, "POST", `${graph}/folder`, { name, parentNodeUid }))).text).nodeUid;
	const move = (nodeUid: string, parentNodeUid: unknown, more = {}) => call(a.token, "POST", `${graph}/move`, { nodeUid, parentNodeUid, ...more });
	const assetIn = async (description: string, parent: string | null): Promise<Account> => {
		const made = await must(`the asset ${description}`, call(a.token, "POST", `/asset/${groupId}`, {
			description, iconRadio: 1, iconSizeFactor: 1, longitude: 2.113, latitude: 41.383, nature: "physical", iconSvgFileName: "x.svg", iconSvgString: icon,
			topicsRef: [{ topicRef: "dev2pdb_1", topicType: "dev2pdb", description: `${description} data`, natsAccessControl: "Pub & Sub" }],
			sensorsRef: [{ sensorRef: "sensor_1", topicRef: "dev2pdb_1", sensorType: "Temperature", description: `${description} sensor` }],
		}));
		const asset = await one("SELECT * FROM platform.asset WHERE id = $1", [JSON.parse(made.text).assetId]);
		const of = (table: string) => one(`SELECT * FROM platform."${table}" WHERE asset_id = $1 LIMIT 1`, [asset.id]);
		const [node, twin] = [await of("asset_graph_node"), await of("digital_twin")];
		if (parent) await must(`${description} in its folder`, move(node.node_uid, parent));
		const topic = await one("SELECT t.* FROM platform.topic t JOIN platform.asset_topic x ON x.topic_id = t.id WHERE x.asset_id = $1 LIMIT 1", [asset.id]);
		const femModel = await one(`INSERT INTO platform.fem_model (digital_twin_id, name, title) VALUES ($1, 'beam', $2) RETURNING *`, [twin.id, description]);
		const femRun = `fj_${description}${run}`;
		await db.query(
			`INSERT INTO platform.fem_job (id, org_id, group_id, digital_twin_id, kind, source, state, dispatch) VALUES ($1, $2, $3, $4, 'viewer', 'frontend', 'done', 'sent')`,
			[femRun, a.org.id, groupId, twin.id]
		);
		return { ...a, asset, node, twin, topic, sensor: await of("sensor"), folder: { foldername: "x" }, femModel, femRun } as unknown as Account;
	};
	const [north, south] = [await folder("North side"), await folder("South side")];
	const inner = await folder("Inner side", south);
	const mine = await assetIn("Northern", north);
	const other = await assetIn("Southern", south);
	const shown = await assetIn("Shown", inner);
	const loose = await assetIn("Loose", null);
	check("each asset has its topic, sensor and twin", [mine, other, shown, loose].every((x) => x.topic && x.sensor && x.twin && x.node), other);

	const roles = `/group_role/${groupId}`;
	const permissions = { slideTags: null as unknown, simulators: true, chat: true, actions: null as unknown, femModels: true, viewTabs: "edit", operateTabs: "edit", femModelsEdit: true, byFolders: true, restOfGroup: "hidden" };
	const body = { name: "North", description: "", base: "Editor", permissions, folders: [{ nodeUid: north, level: "edit" }, { nodeUid: inner, level: "see" }] };
	await refused("a role that edits a folder starts from Viewer", call(a.token, "POST", roles, { ...body, base: "Viewer" }));
	await refused("a level of a folder that does not exist", call(a.token, "POST", roles, { ...body, folders: [{ nodeUid: "nothing", level: "see" }] }));
	await refused("a level of an asset", call(a.token, "POST", roles, { ...body, folders: [{ nodeUid: mine.node.node_uid, level: "see" }] }));
	await refused("a level that does not exist", call(a.token, "POST", roles, { ...body, folders: [{ nodeUid: north, level: "all" }] }));
	const made = JSON.parse((await must("a role by folders", call(a.token, "POST", roles, body))).text);
	await must("it is given", give(made.id, "Editor"));
	const member = await login(a.logins.viewer);
	const access = await json(member, `/group_access/${groupId}`);
	check("it knows what it reaches", access.reach?.all === false && access.reach.digitalTwins[mine.twin.id] === "edit" && access.reach.digitalTwins[shown.twin.id] === "see"
		&& Object.keys(access.reach.assets).length === 2, access);

	// the graph: its folder, and of the others only the path to what it sees
	const own = await json(member, graph);
	const names = JSON.stringify(own);
	check("the graph has its assets", names.includes("Northern") && names.includes("Shown") && !names.includes("Southern") && !names.includes("Loose"), names.slice(0, 600));
	check("and the name of the folder above", own.nodes.some((n: any) => n.nodeUid === south && n.path === true), own.nodes);
	// the lists
	for (const list of ["assets_in_group", "sensors_in_group", "topics_in_group", "digital_twins_in_group", "assets/user_managed", "sensors/user_managed", "topics/user_managed", "digital_twins/user_managed"]) {
		const url = list.endsWith("_group") ? `/${list}/${groupId}` : `/${list}/`;
		const text = (await must(`the list ${list}`, call(member, "GET", url))).text;
		const has = (x: Account) => [x.asset.id, x.twin.id, x.topic.topic_uid, x.sensor.id].some((id) => text.includes(id));
		check(`${list}: what it sees and nothing else`, has(mine) && !has(other) && !has(loose), text.slice(0, 400));
	}
	// it edits its own, looks at the one that it sees, and does not find the other
	const pipeline = (x: Account) => `/digital_twin_pipeline/${groupId}/${x.twin.id}`;
	const tab = (more: object = {}) => ({ pipelineFileName: "-", pipelineFileLastModifDate: "-", tabs: [{ tabUid: "folders", name: "folders", class: "Operate", enabled: true, ...more, nodes: [
		{ nodeUid: "fo1", name: "fo1", type: "Comment", x: 0, y: 0, numOutputs: 0, settings: "{}", wires: [] as unknown[] }] }] });
	const limitedOf = async (): Promise<unknown> => (await json(a.token, pipeline(mine))).tabs.find((t: any) => t.tabUid === "folders")?.limited ?? false;
	await must("it saves a tab of its asset", call(member, "PATCH", pipeline(mine), tab()));
	check("which is limited to it", (await limitedOf()) === true);
	const revision = (await json(a.token, pipeline(mine))).tabs.find((t: any) => t.tabUid === "folders").revision;
	await must("an administrator saves it again", call(a.token, "PATCH", pipeline(mine), tab({ revision })));
	check("and it is not limited", (await limitedOf()) === false);
	check("who sees an asset has not its pipeline", (await call(member, "GET", pipeline(shown))).status === 403);
	check("nor saves it", (await call(member, "PATCH", pipeline(shown), tab())).status === 403);
	check("and what is hidden is not there", (await call(member, "PATCH", pipeline(other), tab())).status === 404);
	await must("it reads what it sees", call(member, "GET", `/digital_twin/${groupId}/id/${shown.twin.id}`));
	await must("and its viewer", call(member, "GET", `/viewer_layout/${groupId}/${shown.twin.id}`));
	await refused("it makes an asset outside its folders", call(member, "POST", `/asset/${groupId}`, { description: "Else", iconRadio: 1, iconSizeFactor: 1, longitude: 2.113, latitude: 41.383, nature: "physical", iconSvgFileName: "x.svg", iconSvgString: icon }));

	// the pipelines ask for the role in each twin, and for what the person reaches
	const root = await login(ADMIN_LOGIN, ADMIN_PASSWORD);
	const roleIn = async (x?: Account) => (await json(root, `/application/group_role/${groupId}/${a.logins.viewer}${x ? `?digitalTwinId=${x.twin.id}` : ""}`)).role;
	check("its role in each twin", (await roleIn(mine)) === "Editor" && (await roleIn(shown)) === "Viewer" && !(await roleIn(other)) && !(await roleIn()), [await roleIn(mine), await roleIn(shown), await roleIn(other), await roleIn()]);
	const reach = await json(root, `/application/group_reach/${groupId}/${a.logins.viewer}`);
	check("and its reach", reach.all === false && reach.assetIds.length === 2 && reach.topicUids.includes(mine.topic.topic_uid) && !reach.topicUids.includes(other.topic.topic_uid), reach);

	// moving what changes the roles is told before
	const moved = await move(other.node.node_uid, north);
	check("moving an asset to its folder tells the role", moved.status === 409 && JSON.parse(moved.text).roles?.join() === "North", moved);
	const gone = await call(a.token, "DELETE", `${graph}/node/${north}?liftChildren=true`);
	check("and so does deleting the folder", gone.status === 409 && JSON.parse(gone.text).roles?.join() === "North", gone);

	// every route with what is hidden: it is never in an answer, and nothing of it changes
	const hidden = [other.asset.id, other.asset.asset_uid, other.twin.id, other.twin.digital_twin_uid, other.topic.topic_uid, other.topic.id, other.sensor.id, "Southern"];
	const state = async (): Promise<string> => {
		const rows: unknown[] = [];
		for (const [table, column, id] of [["asset", "id", other.asset.id], ["digital_twin", "id", other.twin.id], ["topic", "id", other.topic.id], ["sensor", "id", other.sensor.id], ["asset_graph_node", "asset_id", other.asset.id], ["pipeline_tab", "digital_twin_id", other.twin.id], ["fem_model", "digital_twin_id", other.twin.id], ["fem_job", "digital_twin_id", other.twin.id]])
			rows.push([table, (await db.query(`SELECT * FROM platform."${table}" WHERE ${column} = $1`, [id])).rows.map((row) => JSON.stringify(row)).sort()]);
		return JSON.stringify(rows);
	};
	const before = await state();
	const all = routes().filter((route) => !(route.method !== "GET" && /^\/auth\//.test(route.path)));
	const reached: string[] = [];
	const attempt = async (route: { method: string; path: string }): Promise<void> => {
		const url = fill(route.path, other);
		const answer = await call(member, route.method, url, { ...anyBody(other), digitalTwinId: other.twin.id, assetId: other.asset.id, topicId: other.topic.id });
		const leaked = answer.status < 400 ? hidden.filter((text) => answer.text.includes(text)) : [];
		if (leaked.length) check(`folders: ${route.method} ${route.path}`, false, `answers with ${leaked.join(", ")}: ${answer.text.slice(0, 200)}`);
		// (a route that names something hidden does not go on)
		if (answer.status < 400 && /:groupId/.test(route.path) && /:(assetId|digitalTwinId|topicId|femModelId|nodeUid)/.test(route.path)) reached.push(`${route.method} ${route.path}: ${answer.status} ${answer.text.slice(0, 120)}`);
		if (answer.status === 0 || answer.status >= 500) console.log(`     folders: ${route.method} ${route.path}: ${answer.status} ${answer.text.slice(0, 160)}`);
	};
	await inParallel(all.filter((route) => route.method === "GET"), attempt);
	await inParallel(all.filter((route) => route.method !== "GET"), attempt);
	check("no route gives what is hidden", reached.length === 0, reached);
	check(`nothing of it changed after ${all.length} routes`, (await state()) === before);
	const still = await one("SELECT role_id FROM platform.group_member WHERE group_id = $1 AND user_id = $2", [groupId, a.userId]);
	check("the member still had its role", still?.role_id === made.id, still);

	// and without the folders of its role it sees nothing
	await must("the role without folders", call(a.token, "PUT", `${roles}/${made.id}`, { ...body, folders: [] }));
	check("sees no asset", (await json(member, `/assets_in_group/${groupId}`)).length === 0);
	await must("with the rest of the group to see", call(a.token, "PUT", `${roles}/${made.id}`, { ...body, permissions: { ...permissions, restOfGroup: "see" }, folders: [{ nodeUid: south, level: "hidden" }] }));
	const rest = JSON.stringify(await json(member, `/assets_in_group/${groupId}`));
	check("all but the hidden folder", rest.includes("Loose") && rest.includes("Northern") && !rest.includes("Southern") && !rest.includes("Shown"), rest);
	await must("the member is a Viewer again", give(null));
	await must("the role by folders is deleted", call(a.token, "DELETE", `${roles}/${made.id}`));
};

// The roles that a group makes (docs/pestanas_pipeline.md §9): who may make them, and what a member with one receives
const testRoles = async (a: Account, b: Account): Promise<void> => {
	const { id: groupId } = a.group;
	const viewer = await login(a.logins.viewer);
	const roles = `/group_role/${groupId}`;
	const permissions = { slideTags: ["Operation"], simulators: true, chat: false, actions: ["calculate"], femModels: false };
	const operator = { name: "Operator", description: "Looks after the site", base: "Viewer", permissions };
	const layout = { version: 2, slides: ["Operation", "Design"].map((tag, i) => ({ id: `s${i + 1}`, title: tag, tag, panels: [{ id: `p${i}`, type: "markdown", x: 0, y: 0, w: 4, h: 4, text: tag }] })) };
	const twin = await one("SELECT * FROM platform.digital_twin WHERE group_id = $1 ORDER BY id LIMIT 1", [groupId]);
	const layoutOf = `/viewer_layout/${groupId}/${twin.id}`;
	await must("a viewer with two slides", call(a.token, "PUT", layoutOf, { layout }));
	const slidesOf = async (token: string, url = layoutOf): Promise<string> => {
		const got = await json(token, url);
		return got.noSlides ? "none" : (got.layout?.slides ?? []).map((slide: any) => slide.tag).join();
	};
	check("a Viewer sees both", (await slidesOf(viewer)) === "Operation,Design");

	const made = JSON.parse((await must("a role", call(a.token, "POST", roles, operator))).text);
	for (const [name, body] of Object.entries({
		"another one with its name": { ...operator, name: "operator" }, "the name of a standard role": { ...operator, name: "Editor" }, "one without permissions": { name: "x" },
		"one from Admin": { ...operator, name: "x", base: "Admin" }, "one with something else": { ...operator, name: "x", permissions: { ...permissions, chat: "yes" } },
	})) await refused(`${name}`, call(a.token, "POST", roles, body));
	await refused("a Viewer makes a role", call(viewer, "POST", roles, { ...operator, name: "x" }));
	await refused("an Editor makes a role", call(await login(a.logins.editor), "POST", roles, { ...operator, name: "x" }));
	await refused("B makes a role in the group of A", call(b.token, "POST", roles, { ...operator, name: "x" }));
	const options = await json(a.token, `/group_role_options/${groupId}`);
	const { description: assetName } = await one("SELECT description FROM platform.asset WHERE id = $1", [twin.asset_id]);
	const named = [...options.tags, ...options.actions];
	check("what a role may name, by the asset of its twin", options.tags.map((t: any) => t.tag).join() === "Design,Operation" && named.every((o: any) => o.digitalTwin === assetName), options);

	const member = `/group/${groupId}/member/id/${a.userId}`;
	const give = (roleId: unknown, roleInGroup = "Viewer") => call(a.token, "PATCH", member, { roleInGroup, roleId });
	await refused("a role from Viewer to an Editor", give(made.id, "Editor"));
	await refused("a role that does not exist", give(randomUUID()));
	const ofB = JSON.parse((await must("a role of B", call(b.token, "POST", `/group_role/${b.group.id}`, operator))).text);
	await refused("the role of another group", give(ofB.id));
	await must("the role is given", give(made.id));
	const access = await json(viewer, `/group_access/${groupId}`);
	check("the member knows its role", access.role === "Viewer" && access.groupRole.name === "Operator" && access.groupRole.permissions.chat === false, access);
	const members = (await json(a.token, `/group/${groupId}/members`)).filter((m: any) => m.roleName === "Operator");
	check("and the list of members says it", members.length === 1 && members[0].roleId === made.id, members);
	check("it sees only its slides", (await slidesOf(viewer)) === "Operation", await slidesOf(viewer));
	check("the others see them all", (await slidesOf(a.token)) === "Operation,Design");
	check("an Admin sees what the role sees", (await slidesOf(a.token, `${layoutOf}?viewAs=${made.id}`)) === "Operation");
	await refused("a Viewer looks as another role", call(viewer, "GET", `${layoutOf}?viewAs=${made.id}`));
	await refused("the geo sets of a slide that it does not see", call(viewer, "GET", `/digital_twin_slide_geo_access/${groupId}/${twin.id}?slide=s2`));
	await must("those of its slide", call(viewer, "GET", `/digital_twin_slide_geo_access/${groupId}/${twin.id}?slide=s1`));
	await refused("the FEM models", call(viewer, "GET", `/fem_models/${groupId}/${twin.id}`));
	const ofPipelines = await json(await login(ADMIN_LOGIN, ADMIN_PASSWORD), `/application/group_role/${groupId}/${a.logins.viewer}`);
	check("pipelines knows its role", ofPipelines.role === "Viewer" && ofPipelines.groupRole?.permissions.actions.join() === "calculate", ofPipelines);

	await must("the role changes", call(a.token, "PUT", `${roles}/${made.id}`, { ...operator, permissions: { ...permissions, slideTags: ["Other"], femModels: true } }));
	check("it sees no slide, not even the automatic ones", (await slidesOf(viewer)) === "none");
	await must("and it sees the FEM models", call(viewer, "GET", `/fem_models/${groupId}/${twin.id}`));
	await refused("the role is deleted while somebody has it", call(a.token, "DELETE", `${roles}/${made.id}`));
	await refused("it is copied to a group of B", call(a.token, "POST", `/group_role_copy/${groupId}/${made.id}`, { toGroupId: b.group.id }));
	await must("the member is a Viewer again", give(null));
	check("and it sees everything", (await slidesOf(viewer)) === "Operation,Design");
	await must("the role is deleted", call(a.token, "DELETE", `${roles}/${made.id}`));
	await testEditorRole(a, twin, give);
	await testFolders(a, give);
	// (the sweep of the routes finds one of each account, and a group with a role in use is deleted whole)
	const left = JSON.parse((await must("another role", call(a.token, "POST", roles, { ...operator, permissions: { ...permissions, slideTags: null, chat: true, actions: null, femModels: true } }))).text);
	await must("which a member has", give(left.id));
};

const main = async (): Promise<void> => {
	const all = routes();
	const root = await login(ADMIN_LOGIN, ADMIN_PASSWORD);
	// the main account: only the main organization with its default group and System monitoring, without sites
	const main = await one("SELECT id, account_id, building_id FROM platform.org WHERE role = 'Main'");
	const contents = await one(
		`SELECT (SELECT count(*)::int FROM platform.org WHERE account_id = $1) AS orgs, (SELECT count(*)::int FROM platform."group" WHERE account_id = $1) AS groups,
			(SELECT count(*)::int FROM platform.building WHERE account_id = $1) AS sites, (SELECT count(*)::int FROM platform.asset WHERE account_id = $1) AS assets`,
		[main.account_id]
	);
	check("the main account has an organization, a group, an asset and no sites", main.building_id === null && Object.values(contents).join() === "1,1,0,1", contents);
	const monitoring = await one("SELECT nature, geolocation, description FROM platform.asset WHERE account_id = $1", [main.account_id]);
	check("System monitoring is conceptual", monitoring.nature === "conceptual" && monitoring.geolocation === null, monitoring);
	const listed = JSON.parse((await call(root, "GET", "/organizations")).text);
	check("the main organization is in the lists without a site", listed.some((org: any) => org.role === "Main" && org.buildingId === null), listed);
	await must("it is edited without a site", call(root, "PATCH", `/organization/id/${main.id}`, { natsAccessControl: "Pub & Sub", buildingId: null }));
	const nowhere = { name: "Nowhere", longitude: 0, latitude: 0, address: "x", city: "x", zipCode: "1", state: "S", country: "C", geoJsonData: geoJson(square(2, 41, 0.01)), buildingFileName: "x", buildingFileLastModifDate: "x" };
	await refused("a site in the main account", call(root, "POST", "/building", { ...nowhere, accountId: main.account_id }));
	await refused("a site without its account", call(root, "POST", "/building", nowhere));
	await refused("another group in the main organization", call(root, "POST", `/group/${main.id}`, { name: "Other", acronym: "OTHER", telegramInvitationLink: "", telegramChatId: "", natsAccessControl: "Pub & Sub", llmEnabled: false, gpuUsageEnabled: false, groupAdminDataArray: [] }));
	await refused("another organization in the main account", call(root, "POST", "/organization", { ...bare("Another"), accountId: main.account_id }));
	await refused("an organization without site nor account", call(root, "POST", "/organization", bare("Another")));
	await withoutSites(root);
	const a = await makeAccount(root, "marka");
	const b = await makeAccount(root, "markb");
	check("two accounts with the same names", a.org.name === b.org.name && a.building.name === b.building.name);
	for (const [what, value] of Object.entries(b)) if (value === undefined) console.log(`     (B has no ${what})`);


	// the organization chosen when signing in: the lists of the pages are only of it
	const orgA = a.org.id;
	const orgB = b.org.id;
	const choices = async (token: string) => (await json(token, "/auth/session_organizations")).map((o: any) => o.id);
	const everywhere = await choices(root);
	check("the platform may work in the organizations of both", everywhere.includes(orgA) && everywhere.includes(orgB), everywhere);
	const viewerA = await login(a.logins.viewer);
	for (const token of [a.token, viewerA]) check("one of A only in its own", (await choices(token)).join() === String(orgA), await choices(token));
	// each list, with the organization of what it gives (the places say it with their site, and the groups with their id)
	const lists: [string, (row: any) => unknown, unknown][] = [
		["groups/user_managed", (r) => r.orgId, orgA], ["groups/user_viewable", (r) => r.orgId, orgA], ["places_of_groups/user_viewable", (r) => r.groupId, a.group.id],
		["group_members/user_managed", (r) => r.groupId, a.group.id], ["organizations/user_groups_managed", (r) => r.id, orgA], ["organizations/user_groups_viewable", (r) => r.id, orgA],
		["organization_users/user_groups_managed", (r) => r.orgId, orgA], ["buildings/user_groups_managed", (r) => r.id, a.building.id],
		["building_floors/user_groups_managed", (r) => r.buildingId, a.building.id], ["building_spaces/user_groups_managed", (r) => r.buildingId, a.building.id],
		["assets/user_managed", (r) => r.orgId, orgA], ["asset_topics/user_managed", () => 0, 0], ["sensors/user_managed", (r) => r.orgId, orgA], ["topics/user_managed", (r) => r.orgId, orgA],
		["digital_twins/user_managed", (r) => r.orgId, orgA], ["digital_twins_state/user_managed", (r) => r.orgId, orgA], ["sensors_state/user_managed", (r) => r.orgId, orgA],
		["ml_models/user_managed", (r) => r.orgId, orgA], ["asset_s3_folders_with_history/user_managed", (r) => r.orgId, orgA],
	];
	for (const [list, of, own] of lists) {
		const whole = await json(root, `/${list}`);
		const only = await json(root, `/${list}?orgId=${orgA}`);
		check(`${list}: the platform asks only for the organization of A`, (whole.length === 0 || (only.length > 0 && only.length < whole.length)) && only.every((r: any) => of(r) === own), [only.length, whole.length, only.map(of)]);
		const [mine, all] = [await json(a.token, `/${list}?orgId=${orgA}`), await json(a.token, `/${list}`)];
		check(`${list}: A sees the same with its organization`, mine.length === all.length, [mine.length, all.length]);
		const others = await json(a.token, `/${list}?orgId=${orgB}`);
		check(`${list}: and nothing of that of B`, others.length === 0, others.length);
	}
	check("a malformed organization is refused", (await call(root, "GET", "/assets/user_managed?orgId=1x")).status === 400);

	// what the administrator of an account may and may not do
	check("A sees only its account", (await json(a.token, "/accounts/user_managed/")).map((one: any) => one.id).join() === String(a.accountId));
	check("A sees its organization", (await json(a.token, "/organizations")).length === 1);
	check("A sees its site", (await json(a.token, "/buildings")).length === 1);
	check("A is AccountAdmin", (await json(a.token, "/auth/user_managed_components")).userRole === "AccountAdmin");
	check("the platform sees the two", (await json(root, "/accounts/user_managed/")).length >= 3);
	await refused("A makes an account", call(a.token, "POST", "/account", { name: "x", acronym: "X" }));
	// (its viewer and its editor have not signed in yet)
	await must("A sees the users of its account", call(a.token, "GET", `/account/${a.accountId}/users`));
	await must("and those of its organizations", call(a.token, "GET", "/organization_users/user_orgs_managed/"));
	await must("the platform sees all the users", call(root, "GET", "/application/global_users/"));
	const spaces = await json(a.token, "/building_spaces/user_groups_managed/");
	check("A sees the spaces of its sites", spaces.length === 1 && spaces[0].buildingId === a.building.id, spaces);
	// (as the pages compare them: numbers, not texts)
	const places = (await json(a.token, "/places_of_groups/user_viewable/")).find((g: any) => g.groupId === a.group.id);
	check("its group has the site of its organization", places?.siteIds?.length === 1 && places.siteIds[0] === a.building.id, places);
	const given = (await json(a.token, "/organization_buildings")).find((o: any) => o.orgId === a.org.id);
	check("and its organization", given?.buildingIds?.length === 1 && given.buildingIds[0] === a.building.id, given);
	await refused("A names an administrator of its account", call(a.token, "POST", `/account/${a.accountId}/users`, { users: [user("markaother")], role: "Admin" }));
	await refused("A makes a site in B", call(a.token, "POST", "/building", { ...a.site, name: "Another", accountId: b.accountId }));
	await refused("A makes an organization in the site of B", call(a.token, "POST", "/organization", { ...a.organization, name: "Other", acronym: "OTH", buildingId: b.building.id }));
	await refused("A moves its organization to the site of B", call(a.token, "PATCH", `/organization/id/${a.org.id}`, { buildingId: b.building.id }));
	await refused("A gives its organization the site of B", call(a.token, "PUT", `/organization_buildings/${a.org.id}`, { buildingIds: [a.building.id, b.building.id], mainBuildingId: a.building.id }));
	await refused("A moves its floor to the site of B", call(a.token, "PATCH", `/building_floor/${a.floor.id}`, { buildingId: b.building.id }));
	await refused("A makes an organization with a name it has", call(a.token, "POST", "/organization", a.organization));
	await providers(root, a, b);
	await assetFiles(a, b);
	await pipelineTabs(a, b);
	await testRoles(a, b);
	await femModels(root, a, b);
	await must("A changes its organization", call(a.token, "PATCH", `/organization/id/${a.org.id}`, { name: "Production 2", femPool: "taken", gpuUsageEnabled: true }));
	await refused("nor makes it the main one", call(a.token, "PATCH", `/organization/id/${a.org.id}`, { role: "Main" }));
	const changed = await one("SELECT name, fem_pool, gpu_usage_enabled FROM platform.org WHERE id = $1", [a.org.id]);
	check("but not what is of the machines", changed.name === "Production 2" && changed.fem_pool === "" && !changed.gpu_usage_enabled, changed);
	await must("a user of B in A", call(a.token, "POST", `/account/${a.accountId}/users`, { users: [{ ...user("markbviewer"), firstName: "x" }] }));
	await must("and out", call(a.token, "DELETE", `/account/${a.accountId}/user/${b.userId}`));
	check("it is still in B", (await one("SELECT count(*)::int AS n FROM platform.account_member WHERE user_id = $1 AND account_id = $2", [b.userId, b.accountId])).n === 1);

	// the wind around buildings: only a group that has it enabled may send it (there is no fem_runner here: 503)
	const wind = () => call(a.token, "POST", `/fem_job/${a.group.id}`, { kind: "cfd_wind", cfd: { cases: {} }, geo: { name: "wind" } });
	const off = await wind();
	check("a group without the wind around buildings does not send it", off.status === 403 && off.text.includes("not enabled in this group"), off);
	await must("A enables it in its group", call(a.token, "PATCH", `/group/${a.org.id}/id/${a.group.id}`, { cfdEnabled: true }));
	const on = await wind();
	check("and then it does", on.status === 503 && on.text.includes("FEM runner is not deployed"), on);
	await refused("B enables it in the group of A", call(b.token, "PATCH", `/group/${a.org.id}/id/${a.group.id}`, { cfdEnabled: false }));

	// the maps (nobody makes them here: they are only asked for)
	const map = { name: "site", bounds: [2.1, 41.37, 2.13, 41.4], maxZoom: 15 };
	await must("A asks for a map", call(a.token, "POST", `/account/${a.accountId}/base_maps`, map));
	await must("B asks for one with the same name", call(b.token, "POST", `/account/${b.accountId}/base_maps`, { ...map, maxZoom: 9 }));
	await refused("A asks for it again while it is made", call(a.token, "POST", `/account/${a.accountId}/base_maps`, { ...map, replace: true }));
	await refused("the world up to zoom 15", call(a.token, "POST", `/account/${a.accountId}/base_maps`, { ...map, name: "world", bounds: [-180, -85, 180, 85] }));
	await refused("a box from east to west", call(a.token, "POST", `/account/${a.accountId}/base_maps`, { ...map, name: "back", bounds: [2.2, 41, 2.1, 42] }));
	await refused("a map with a path in its name", call(a.token, "POST", `/account/${a.accountId}/base_maps`, { ...map, name: "../site" }));
	await refused("a map of the main account", call(root, "POST", `/account/${main.account_id}/base_maps`, map));
	await refused("A asks for a map of B", call(a.token, "POST", `/account/${b.accountId}/base_maps`, { ...map, name: "other" }));
	await refused("A deletes the map of B", call(a.token, "DELETE", `/account/${b.accountId}/base_map/site`));
	const mapsOf = async (one: Account) => (await json(one.token, `/account/${one.accountId}/base_maps`)).map((m: any) => `${m.name} ${m.maxZoom} ${m.job?.status}`).join();
	check("each one has its map", (await mapsOf(a)) === "site 15 queued" && (await mapsOf(b)) === "site 9 queued", [await mapsOf(a), await mapsOf(b)]);
	await must("A deletes its map", call(a.token, "DELETE", `/account/${a.accountId}/base_map/site`));
	check("and B keeps its own", (await mapsOf(a)) === "" && (await mapsOf(b)) === "site 9 queued", [await mapsOf(a), await mapsOf(b)]);

	// every route, as each user of A
	const tokens: Record<string, string> = {};
	for (const [role, name] of ["viewer", "editor", "org", "admin"].map((role) => [role, a.logins[role as "viewer"]])) tokens[role] = await login(name);
	const before = await snapshot(b.accountId);
	const secrets = [b.mark, b.group.group_uid, b.org.org_hash, b.asset.asset_uid, b.topic.topic_uid];
	const skipped = /^\/auth\/(login|register|update_token|change_password|user_profile)|^\/organization\/:orgId\/users\/:whoToRemove/; // (what would leave A without its users)
	const broken = new Set<string>();
	let calls = 0;
	const tries = Object.keys(tokens).flatMap((role) =>
		all.flatMap((route) => [undefined, a].filter((own) => !own || /:(orgId|groupId|accountId)/.test(route.path)).flatMap((own) => (["", "x", "capitals"] as const).map((written) => ({ role, route, own, written }))))
	);
	const attempt = async ({ role, route, own, written }: (typeof tries)[0]): Promise<void> => {
		if (skipped.test(route.path) && route.method !== "GET") return;
		calls++;
		const url = fill(route.path, b, own, written);
		const answer = await call(tokens[role], route.method, url, anyBody(b));
		const name = `${role} ${route.method} ${route.path}${own ? " (in its own)" : ""}${written && ` (${written})`}`;
		// (a refusal may repeat what the request said)
		const leaked = answer.status < 400 ? secrets.filter((secret) => answer.text.includes(secret)) : [];
		if (leaked.length) check(name, false, `answers with ${leaked.join(", ")}: ${answer.text.slice(0, 200)}`);
		if (answer.status === 0) check(name, false, "was not answered");
		else if (answer.status >= 500) broken.add(`${route.method} ${route.path}${written && " (malformed id)"}: ${answer.status} ${answer.text.replace(/\s+/g, " ").slice(0, 160)}`);
	};
	// (first what only reads: the rest changes what A has)
	await inParallel(tries.filter((one) => one.route.method === "GET"), attempt);
	await inParallel(tries.filter((one) => one.route.method !== "GET"), attempt);
	const still = await one(`SELECT count(*)::int AS n FROM platform.group_member WHERE group_id = $1`, [a.group.id]);
	check("the users of A were still in its group", still.n >= 3, still);
	const after = await snapshot(b.accountId);
	check("B still has its map", (await mapsOf(b)) === "site 9 queued", await mapsOf(b));
	const touched = Object.keys(before).filter((table) => before[table] !== after[table]);
	check(`nothing of B changed after ${calls} calls to ${all.length} routes`, touched.length === 0, touched);
	if (broken.size) console.log(`\nRoutes that answered with an error of their own (${broken.size}):\n  ${[...broken].join("\n  ")}`);

	// (what the sweep did to A does not matter: these are of B)
	await refused("an account with organizations is not deleted", call(root, "DELETE", `/account/${b.accountId}`));
	await must("B deletes its organization", call(b.token, "DELETE", `/organization/id/${b.org.id}`));
	await must("and its site", call(b.token, "DELETE", `/building/${b.building.id}`));
	await must("the platform deletes the account", call(root, "DELETE", `/account/${b.accountId}`));
};

main()
	.catch((error) => check("the test", false, error instanceof Error ? error.stack : String(error)))
	.finally(() => {
		console.log(failed ? `\n${failed} failed` : "\nall right");
		void db.end().then(() => process.exit(failed ? 1 : 0));
	});

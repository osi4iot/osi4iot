// A platform under load with several CPU limits: utils/test_platform/run.sh load. All its containers share CORES CPUs, as
// on a node of that size, and each limit is measured with two loads:
//   normal  4 people opening pages, 200 messages a second in NATS and 5 writes a second in the metrics database
//   heavy   40 people, 20000 messages, 200 writes (of 200 rows), and "compute" (as pipelines calculating) asking for all the CPUs it can
import { execFileSync } from "child_process";
import fs from "fs";
import http from "http";
import { connect, NatsConnection } from "nats";
import { Pool } from "pg";

const env = process.env as Record<string, string>;
const CORES = Number(env.CORES);
const SECONDS = 8;
const PASSWORD = "Test-pass-1";
const run = Date.now().toString(36);

// the CPU limits of the CLI: before, and now (utils/osi4iot_go_cli/internals/resources/cpu_limits.go)
const before: Record<string, number> = { haproxy: 0.06, auth: 0.06, frontend: 0.25, admin: 0.25, nats: 0.25, garage: 0.25, compute: 0.25 };
const peaks: Record<string, number> = { haproxy: 0.5, auth: 0.5, frontend: 0.5, admin: 1, nats: 1, garage: 1, compute: 4 };
const names = Object.keys(before);
const each = (limit: (name: string) => number) => Object.fromEntries(names.map((name) => [name, limit(name)]));
const LIMITS: Record<string, Record<string, number>> = {
	before,
	now: each((name) => Math.max(before[name], Math.min(peaks[name], CORES / 4))),
	"no limits": each(() => CORES),
};
const LOADS = {
	normal: { people: 4, messages: 200, writes: 5, compute: false },
	heavy: { people: 40, messages: 20000, writes: 200, compute: true },
};
type Load = (typeof LOADS)["normal"];

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const agent = new http.Agent({ keepAlive: true, maxSockets: 200 });

const call = (token: string, method: string, url: string, body?: unknown): Promise<{ status: number; text: string }> =>
	new Promise((resolve, reject) => {
		const data = body === undefined ? undefined : JSON.stringify(body);
		const headers: Record<string, string> = { "Content-Type": "application/json" };
		if (token) headers.Authorization = `Bearer ${token}`;
		if (data) headers["Content-Length"] = String(Buffer.byteLength(data));
		const req = http.request(url, { method, agent, headers, timeout: 30000 }, (res) => {
			let text = "";
			res.on("data", (chunk) => (text += chunk));
			res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
		});
		req.on("timeout", () => req.destroy(new Error("timeout")));
		req.on("error", reject);
		req.end(data);
	});
const api = async (token: string, method: string, path: string, body?: unknown) => {
	const answer = await call(token, method, env.ADMIN_API_URL + path, body);
	if (answer.status >= 400) throw new Error(`${method} ${path}: ${answer.status} ${answer.text}`);
	return JSON.parse(answer.text);
};
const login = async (user: string, password: string): Promise<string> =>
	(await api("", "POST", "/auth/login", { emailOrLogin: user, password })).accessToken;

const enter = (user: string): Promise<NatsConnection> =>
	connect({
		servers: `nats://${env.NATS_HOST}:4222`,
		user,
		pass: PASSWORD,
		// (its certificate is that of the names of the test platform, reached here by its address)
		tls: { ca: fs.readFileSync(env.CERT, "utf8"), checkServerIdentity: () => undefined } as object,
		reconnect: false,
		timeout: 20000,
	});

// ── what is measured ─────────────────────────────────────────
class Times {
	private all: number[] = [];
	errors = 0;
	async of(action: () => Promise<unknown>): Promise<void> {
		const start = performance.now();
		try {
			await action();
			this.all.push(performance.now() - start);
		} catch {
			this.errors++;
		}
	}
	add(ms: number): void {
		this.all.push(ms);
	}
	get count(): number {
		return this.all.length;
	}
	toString(): string {
		if (!this.all.length) return this.errors ? `${this.errors} errors` : "-";
		const sorted = [...this.all].sort((a, b) => a - b);
		const at = (share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]);
		return `${at(0.5)} / ${at(0.95)}${this.errors ? ` (${this.errors} errors)` : ""}`;
	}
}

// repeats an action a number of times a second, whether or not the earlier ones ended (as people and devices do)
const repeat = async (perSecond: number, until: number, action: () => Promise<void>) => {
	const pending: Promise<void>[] = [];
	for (let i = 0, start = performance.now(); performance.now() < until; i++) {
		pending.push(action());
		await sleep(Math.max(0, start + ((i + 1) * 1000) / perSecond - performance.now()));
	}
	await Promise.all(pending);
};

const cpuOf = (name: string) => {
	const id = docker("inspect", "-f", "{{.Id}}", `e2e_${name}`);
	const file = [`/sys/fs/cgroup/system.slice/docker-${id}.scope/cpu.stat`, `/sys/fs/cgroup/docker/${id}/cpu.stat`].find((f) => fs.existsSync(f));
	const stat = Object.fromEntries((file ? fs.readFileSync(file, "utf8") : "").split("\n").map((line) => line.split(" ")));
	return { used: Number(stat.usage_usec ?? 0), periods: Number(stat.nr_periods ?? 0), slowed: Number(stat.nr_throttled ?? 0) };
};

const PAGE = [
	"/groups/user_managed", "/groups/user_viewable", "/organizations/user_groups_managed/", "/organizations/user_groups_viewable/",
	"/assets/user_managed", "/digital_twins/user_managed", "/sensors/user_managed", "/ml_models/user_managed", "/topics/user_managed",
	"/buildings/user_groups_managed/", "/building_floors/user_groups_managed/", "/building_spaces/user_groups_managed/",
	"/places_of_groups/user_viewable/", "/asset_types/user_managed", "/digital_twins_state/user_managed", "/sensors_state/user_managed",
];

const main = async () => {
	// ── an account with something to show ──────────────────────
	const user = `load${run}`;
	const root = await login(env.ADMIN_LOGIN, env.ADMIN_PASSWORD);
	await api(root, "POST", "/account", {
		name: `Load ${run}`, acronym: "LOAD",
		admins: [{ firstName: "Load", surname: "Test", login: user, email: `${user}@example.org`, password: PASSWORD }],
	});
	const token = await login(user, PASSWORD);
	const square = (x: number, y: number, a: number) => ({
		type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[x, y], [x + a, y], [x + a, y + a], [x, y + a], [x, y]]] },
	});
	const geoJson = JSON.stringify({ type: "FeatureCollection", features: [square(2.11, 41.38, 0.01), square(2.112, 41.382, 0.002)] });
	await api(token, "POST", "/building", {
		name: "Site", longitude: 0, latitude: 0, address: "x", city: "x", zipCode: "1", state: "S", country: "C",
		geoJsonData: JSON.stringify({ type: "FeatureCollection", features: [square(2.11, 41.38, 0.01)] }), buildingFileName: "a.geojson", buildingFileLastModifDate: "x",
	});
	const buildingId = (await api(token, "GET", "/buildings"))[0].id;
	await api(token, "POST", "/building_floor", { buildingId, floorNumber: 0, floorFileName: "a.geojson", floorFileLastModifDate: "x", geoJsonData: geoJson });
	for (let i = 0; i < 4; i++) {
		await api(token, "POST", "/organization", {
			name: `Org ${i}`, acronym: `ORG${i}`, buildingId, natsAccessControl: "Pub & Sub", llmEnabled: false, llmProviderUrl: "", llmProviderApiKey: "",
			gpuUsageEnabled: false, telegramEnabled: false, orgAdminArray: [],
		});
	}
	const orgId = (await api(token, "GET", "/auth/session_organizations"))[0].id;
	const groupUid = (await api(token, "GET", `/groups/user_managed?orgId=${orgId}`))[0].groupUid;
	const subject = `dev2pdb.Group_${groupUid}.Topic_load`;

	// all of them on the CPUs of the "node"
	const everyone = [...names, "pgadmin", "pgmetrics"];
	for (const name of everyone) docker("update", "--cpuset-cpus", `${env.FIRST_CORE}-${Number(env.FIRST_CORE) + CORES - 1}`, `e2e_${name}`);

	const pool = new Pool({ connectionString: env.METRICS_URL, max: 20 });
	const payload = JSON.stringify({ temperature: 21.5, values: Array.from({ length: 40 }, (_, i) => i * 1.5) });
	const insert = `INSERT INTO iot_data.thingData (account_id, group_uid, topic_uid, topic, payload, deleted)
		SELECT 1, 'load', 'load', 'dev2pdb/load', $1::jsonb, 0 FROM generate_series(1, 200)`;

	const nc = await enter(user); // (before the limits: with the former ones it may not get in)
	const measure = async (load: Load) => {
		const pages = new Times(), logins = new Times(), files = new Times(), writes = new Times(), messages = new Times();
		const subscription = nc.subscribe(subject, { callback: (_, msg) => messages.add(performance.now() - Number(msg.string().split(" ")[0])) });
		await nc.flush();
		let sent = 0;
		const until = performance.now() + SECONDS * 1000;
		const cpu = Object.fromEntries(everyone.map((name) => [name, cpuOf(name)]));
		const started = performance.now();
		await Promise.all([
			// each person opens a page every 4 seconds: its files, and its lists all at once
			repeat(load.people / 4, until, async () => {
				await files.of(() => call("", "GET", `${env.FRONTEND_URL}/index.html`));
				await pages.of(() => Promise.all(PAGE.map((path) => api(token, "GET", `${path}?orgId=${orgId}`))));
			}),
			repeat(load.people / 10, until, () => logins.of(async () => (await enter(user)).close())),
			repeat(load.writes, until, () => writes.of(() => pool.query(insert, [payload]))),
			(async () => {
				while (performance.now() < until) {
					for (let i = 0; i < load.messages / 20; i++, sent++) nc.publish(subject, `${performance.now()} ${payload}`);
					await sleep(50);
				}
			})(),
		]);
		const seconds = (performance.now() - started) / 1000;
		await sleep(300);
		const row: Record<string, string> = {
			"page (ms)": `${pages}`, "NATS login (ms)": `${logins}`, "file (ms)": `${files}`, "write (ms)": `${writes}`,
			"message (ms)": `${messages}`, "messages lost": `${sent - messages.count}`,
		};
		let total = 0;
		const use: string[] = [];
		for (const name of everyone) {
			const after = cpuOf(name);
			const cores = (after.used - cpu[name].used) / 1e6 / seconds;
			const periods = after.periods - cpu[name].periods;
			total += cores;
			use.push(`${name} ${cores.toFixed(2)}${periods > 0 ? ` (slowed ${Math.round((100 * (after.slowed - cpu[name].slowed)) / periods)}%)` : ""}`);
		}
		row["CPUs in use"] = total.toFixed(2);
		subscription.unsubscribe();
		await nc.flush();
		return { row, use: use.join(", ") };
	};

	const table: Record<string, Record<string, string>> = {};
	const uses: string[] = [];
	for (const [loadName, load] of Object.entries(LOADS)) {
		if (load.compute) docker("unpause", "e2e_compute"); // (run.sh leaves it paused)
		for (const [limitName, limits] of Object.entries(LIMITS)) {
			for (const name of names) docker("update", "--cpus", String(limits[name]), `e2e_${name}`);
			await sleep(1000);
			const { row, use } = await measure(load);
			table[`${loadName}, ${limitName}`] = row;
			uses.push(`${loadName}, ${limitName}: ${use}`);
		}
	}
	console.log(`A node of ${CORES} CPUs; the times are median / 95 of each 100`);
	console.table(table);
	console.log(`CPUs of each one:\n  ${uses.join("\n  ")}`);
	await nc.close();
	await pool.end();
	agent.destroy();
	process.exit(0);
};

main().catch((error) => {
	console.error(error);
	process.exit(1);
});

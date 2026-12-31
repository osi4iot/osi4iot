// What the administrator of an account may do in NATS, through auth_callout: its own group, and not one of another account.
// It enters with its password and, as the browser does, with the token of its session. And what a Viewer of that group may:
// move the simulators and ask for actions in its own name (pipelines checks its role) and receive its own answers, and nothing else (docs/pestanas_pipeline.md §6.1).
//   CERT=<certificate of NATS> ADMIN_API_URL=<url> node nats.js <host> <login> <group uid of its account> <group uid of another> <login of a Viewer>
const fs = require("fs");
const { connect } = require("../../images/admin_api/node_modules/nats");

const [, , host, user, own, other, viewer] = process.argv;
const PASSWORD = "Test-pass-1"; // (that of the users of testAccounts.ts)

const enter = (pass, name = user) =>
	connect({
		servers: `nats://${host}:4222`,
		user: name,
		pass,
		tls: { ca: fs.readFileSync(process.env.CERT, "utf8"), checkServerIdentity: () => undefined },
		reconnect: false,
		timeout: 5000,
	});

const token = (login) => Array.from(Buffer.from(login), (c) => (/[A-Za-z0-9-]/.test(String.fromCharCode(c)) ? String.fromCharCode(c) : `_${c.toString(16).padStart(2, "0")}`)).join("");

// What of what a Viewer tries is refused, and which answers it receives when they are sent to it, to another and to all
const asViewer = async () => {
	const nc = await enter(PASSWORD, viewer);
	const boss = await enter(PASSWORD);
	const refused = [];
	(async () => {
		for await (const status of nc.status()) if (status.permissionContext) refused.push(`${status.permissionContext.operation} ${status.permissionContext.subject.split(".Group_")[0]}`);
	})();
	const got = [];
	const listen = (subject) => nc.subscribe(subject, { callback: (err, msg) => !err && got.push(msg.subject) });
	const answers = (login) => `_INBOX_U_${token(login)}.dtm2sim.Group_${own}.Topic_x`;
	listen(answers(viewer));
	listen(answers(user));
	listen(`dtm2sim.Group_${own}.*`);
	await nc.flush();
	for (const subject of [`user.${token(viewer)}.sim2dtm`, `user.${token(user)}.sim2dtm`, `user.${token(viewer)}.action`, `user.${token(user)}.action`, "action", "sim2dtm", "dtm2sim", "dev2pdb"]) nc.publish(`${subject}.Group_${own}.Topic_x`, "1");
	await nc.flush();
	boss.publish(`dtm2sim.Group_${own}.Topic_x`, "1");
	await boss.flush();
	await new Promise((resolve) => setTimeout(resolve, 500));
	await nc.close();
	await boss.close();
	const expected = ["publish action", `publish user.${token(user)}.action`, "publish dev2pdb", "publish dtm2sim", "publish sim2dtm", `publish user.${token(user)}.sim2dtm`, `subscription _INBOX_U_${token(user)}.dtm2sim`];
	const ok = refused.slice().sort().join() === expected.sort().join();
	console.log(`${ok ? "ok   " : "FAIL "} NATS: a Viewer only simulates in its own name and only reads its own answers; refused: ${refused.join(", ")}; got ${got.length}`);
	return ok;
};

const main = async () => {
	const wrong = await enter("Wrong-pass-1").then(() => "accepted", () => "refused");
	const session = await fetch(`${process.env.ADMIN_API_URL}/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ emailOrLogin: user, password: PASSWORD }),
	}).then((res) => res.json());
	const withToken = await enter(session.accessToken, `jwt_${user}`).then((nc) => nc.close().then(() => "accepted"), () => "refused");
	const badToken = await enter(`${session.accessToken}x`, `jwt_${user}`).then(() => "accepted", () => "refused");
	const nc = await enter(PASSWORD);
	const refused = [];
	(async () => {
		for await (const status of nc.status()) if (status.permissionContext) refused.push(status.permissionContext.operation);
	})();
	const got = [];
	const nameOf = (group) => (group === own ? "own" : "other");
	for (const group of [own, other]) {
		nc.subscribe(`dev2pdb.Group_${group}.*`, {
			callback: (err, msg) => got.push(err ? `denied ${nameOf(group)}` : `message ${msg.subject.includes(own) ? "own" : "other"}`),
		});
	}
	await nc.flush();
	for (const group of [own, other]) nc.publish(`dev2pdb.Group_${group}.Topic_x`, "1");
	await nc.flush();
	await new Promise((resolve) => setTimeout(resolve, 500));
	await nc.close();

	const ok =
		wrong === "refused" &&
		withToken === "accepted" &&
		badToken === "refused" &&
		got.slice().sort().join() === "denied other,message own" &&
		refused.slice().sort().join() === "publish,subscription";
	console.log(`${ok ? "ok   " : "FAIL "} NATS: wrong password ${wrong}, token ${withToken}, altered token ${badToken}; ${got.join(", ")}; refused: ${refused.join(", ")}`);
	const viewerOk = await asViewer();
	process.exit(ok && viewerOk ? 0 : 1);
};

main().catch((error) => {
	console.log(`FAIL  NATS: ${error.message}`);
	process.exit(1);
});

// What the administrator of an account may do in NATS, through auth_callout: its own group, and not one of another account.
// It enters with its password and, as the browser does, with the token of its session.
//   CERT=<certificate of NATS> ADMIN_API_URL=<url> node nats.js <host> <login> <group uid of its account> <group uid of another>
const fs = require("fs");
const { connect } = require("../../images/admin_api/node_modules/nats");

const [, , host, user, own, other] = process.argv;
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

const main = async () => {
	const wrong = await enter("Wrong-pass-1").then(() => "accepted", () => "refused");
	const session = await fetch(`${process.env.ADMIN_API_URL}/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ emailOrLogin: user, password: PASSWORD }),
	}).then((res) => res.json());
	const token = await enter(session.accessToken, `jwt_${user}`).then((nc) => nc.close().then(() => "accepted"), () => "refused");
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
		token === "accepted" &&
		badToken === "refused" &&
		got.slice().sort().join() === "denied other,message own" &&
		refused.slice().sort().join() === "publish,subscription";
	console.log(`${ok ? "ok   " : "FAIL "} NATS: wrong password ${wrong}, token ${token}, altered token ${badToken}; ${got.join(", ")}; refused: ${refused.join(", ")}`);
	process.exit(ok ? 0 : 1);
};

main().catch((error) => {
	console.log(`FAIL  NATS: ${error.message}`);
	process.exit(1);
});

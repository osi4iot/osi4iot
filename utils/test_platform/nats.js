// What the administrator of an account may do in NATS, through auth_callout: its own group, and not one of another account.
//   CERT=<certificate of NATS> node nats.js <host> <login> <group uid of its account> <group uid of another>
const fs = require("fs");
const { connect } = require("../../images/admin_api/node_modules/nats");

const [, , host, user, own, other] = process.argv;
const PASSWORD = "Test-pass-1"; // (that of the users of testAccounts.ts)

const enter = (pass) =>
	connect({
		servers: `nats://${host}:4222`,
		user,
		pass,
		tls: { ca: fs.readFileSync(process.env.CERT, "utf8"), checkServerIdentity: () => undefined },
		reconnect: false,
		timeout: 5000,
	});

const main = async () => {
	const wrong = await enter("Wrong-pass-1").then(() => "accepted", () => "refused");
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
		got.slice().sort().join() === "denied other,message own" &&
		refused.slice().sort().join() === "publish,subscription";
	console.log(`${ok ? "ok   " : "FAIL "} NATS: wrong password ${wrong}; ${got.join(", ")}; refused: ${refused.join(", ")}`);
	process.exit(ok ? 0 : 1);
};

main().catch((error) => {
	console.log(`FAIL  NATS: ${error.message}`);
	process.exit(1);
});

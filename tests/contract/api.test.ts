import {
	accountKey, auth, compareStorage, databases, document, documentKey, fixture,
	jsonBody, key, otherKey, pair, progress, request, seedAccount, seedDocument,
	serverTimestamp, snapshot, stores, targets, user
} from "./http.ts";

beforeAll(async () => {
	for (const database of databases)
		database.on("error", (error) =>
			console.error(`Disposable Redis error: ${error.message}`));

	await Promise.all(databases.map((database) =>
		database.connect()));
});

beforeEach(async () => {
	await Promise.all(databases.map((database) =>
		database.flushDb()));
});

afterAll(() => {
	for (const database of databases)
		if (database.isOpen)
			database.destroy();
});

test("health endpoint follows the v1 JSON contract", async () => {
	const [response] = await pair("GET", "/healthcheck", {}, { status: 200 });

	expect(response.body).toEqual({ state: "OK" });
});

test.each<[string | null, number]>([
	[null, 100],
	["application/json", 101],
	["application/vnd.koreader.v99+json", 102]
])("version negotiation rejects Accept %s", async (accept, code) => {
	const [response] = await pair("GET", "/healthcheck", { accept }, { status: 412 });

	expect(jsonBody(response).code).toBe(code);
});

test("registration stores the client key unchanged and authorizes it", async () => {
	const [response] = await pair("POST", "/users/create", { body: { username: user, password: key } }, { status: 201 });

	expect(response.body).toEqual({ username: user });
	await pair("GET", "/users/auth", { headers: auth }, { status: 200 });

	for (const store of stores)
		expect(await store.get(accountKey())).toBe(key);

	await compareStorage();
});

test("duplicate registration does not replace credentials", async () => {
	await seedAccount();
	await pair("POST", "/users/create", { body: { username: user, password: otherKey } }, { status: 402 });
	await pair("GET", "/users/auth", { headers: auth }, { status: 200 });
	await compareStorage();
});

test.each([
	{},
	{ username: "", password: key },
	{ username: "invalid:name", password: key },
	{ username: 42, password: key },
	{ username: user, password: "" },
	{ username: user, password: false }
])("registration validates fields: %j", async (body) => {
	await pair("POST", "/users/create", { body }, { status: 403 });
	await compareStorage();
});

test("disabled registration rejects account creation", async () => {
	const [response] = await pair("POST", "/users/create", { body: { username: user, password: key } }, { status: 402, disabled: true });

	expect(jsonBody(response).code).toBe(2005);

	for (const store of databases.slice(2))
		expect(await store.dbSize()).toBe(0);
});

test.each([
	{},
	{ "x-auth-user": user },
	{ "x-auth-key": key },
	{ ...auth, "x-auth-key": otherKey },
	{ ...auth, "x-auth-user": "absent" },
	{ ...auth, "x-auth-user": "invalid:name" }
])("authentication rejects invalid credentials: %j", async (headers) => {
	await seedAccount();
	await pair("GET", "/users/auth", { headers }, { status: 401 });
});

test.each<[string, string, unknown]>([
	["PUT", "/syncs/progress", progress],
	["GET", `/syncs/progress/${document}`, undefined],
	["PUT", "/users/password", { password: otherKey }],
	["DELETE", "/users/me", undefined]
])("%s %s rejects unauthorized access without modifying Redis", async (method, path, body) => {
	await seedAccount();
	await seedDocument();

	const before = await Promise.all(stores.map(snapshot));

	await pair(method, path, { headers: { ...auth, "x-auth-key": otherKey }, body }, { status: 401 });
	expect(await Promise.all(stores.map(snapshot))).toEqual(before);
});

test.each(["{invalid", "[{}]"])("invalid JSON body is rejected: %s", async (raw) => {
	await pair("POST", "/users/create", { raw }, { status: 400 });
	await compareStorage();
});

test("missing progress has the same empty JSON representation", async () => {
	await seedAccount();
	await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200 });
	await compareStorage();
});

test("upstream string/hash fixtures work without migration or mutation", async () => {
	await seedAccount();
	await seedDocument();

	const before = await Promise.all(stores.map(snapshot));
	const [response] = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200 });

	expect(response.body).toEqual({ ...fixture, percentage: 0.25, timestamp: 1700000000, document });
	expect(await Promise.all(stores.map(snapshot))).toEqual(before);
});

test("a partial upstream hash omits absent fields", async () => {
	await seedAccount();
	await seedDocument({ progress: "12" });

	const [response] = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200 });

	expect(response.body).toEqual({ progress: "12", document });
});

test("writes use upstream hash fields and the server timestamp", async () => {
	await seedAccount();

	const written = await pair("PUT", "/syncs/progress", { headers: auth, body: progress }, { status: 200, timestamp: true });
	const read = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200, previousWrite: written });

	for (let index = 0; index < stores.length; index++) {
		expect(read[index].body).toEqual({ ...progress, timestamp: jsonBody(written[index]).timestamp });
		expect(await stores[index].hGet(documentKey(), "timestamp")).toBe(String(jsonBody(written[index]).timestamp));
		expect(await stores[index].hLen(documentKey())).toBe(5);
	}

	await compareStorage(written);
});

test("our upstream-format writes can be read by the original server", async () => {
	await seedAccount();

	const written = await pair("PUT", "/syncs/progress", { headers: auth, body: progress }, { status: 200, timestamp: true });
	const read = await request(targets.readerBase, "GET", `/syncs/progress/${document}`, { headers: auth });

	expect(read.status).toBe(200);
	expect(read.body).toEqual({ ...progress, timestamp: jsonBody(written[1]).timestamp });
});

test("repeated updates and earlier positions replace progress, not the maximum", async () => {
	await seedAccount();

	for (const percentage of [0.75, 0.75, 0.1]) {
		const body = { ...progress, percentage, progress: String(percentage * 100) };
		const written = await pair("PUT", "/syncs/progress", { headers: auth, body }, { status: 200, timestamp: true });
		const read = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200, previousWrite: written });

		for (let index = 0; index < read.length; index++)
			expect(read[index].body).toEqual({ ...body, timestamp: jsonBody(written[index]).timestamp });

		await compareStorage(written);
	}
});

test("omitting device_id preserves its previous value", async () => {
	await seedAccount();
	await seedDocument();

	const { device_id, ...body } = progress;

	expect(device_id).toBeDefined();

	const written = await pair("PUT", "/syncs/progress", { headers: auth, body }, { status: 200, timestamp: true });

	const [read] = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200, previousWrite: written });

	expect(jsonBody(read).device_id).toBe(fixture.device_id);
	await compareStorage(written);
});

test.each([0, 1, -0.5, 1.5, "0.125"])("numeric percentage semantics match upstream: %s", async (percentage) => {
	await seedAccount();

	const written = await pair("PUT", "/syncs/progress", { headers: auth, body: { ...progress, percentage } }, { status: 200, timestamp: true });

	const [read] = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200, previousWrite: written });

	expect(jsonBody(read).percentage).toBe(Number(percentage));
	await compareStorage(written);
});

test.each([
	{ document: "" },
	{ document: "invalid:name" },
	{ document: "cannot-read-this-id" },
	{ percentage: "not-a-number" },
	{ progress: undefined },
	{ device: undefined }
])("invalid progress cannot mutate existing data: %j", async (fields) => {
	await seedAccount();
	await seedDocument();

	const before = await Promise.all(stores.map(snapshot));

	await pair("PUT", "/syncs/progress", { headers: auth, body: { ...progress, ...fields } }, { status: 403 });
	expect(await Promise.all(stores.map(snapshot))).toEqual(before);
});

test("same document identifiers remain isolated between users", async () => {
	await seedAccount();
	await seedAccount("other_reader", otherKey);
	await seedDocument();
	await pair("GET", `/syncs/progress/${document}`, { headers: { "x-auth-user": "other_reader", "x-auth-key": otherKey } }, { status: 200 });

	const written = await pair("PUT", "/syncs/progress", {
		headers: { "x-auth-user": "other_reader", "x-auth-key": otherKey },
		body: progress
	}, { status: 200, timestamp: true });

	const [original] = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200 });

	expect(original.body).toEqual({ ...fixture, percentage: 0.25, timestamp: 1700000000, document });
	await compareStorage(written, "other_reader");
});

test("KOReader metadata is optional and does not change the upstream hash or response", async () => {
	await seedAccount();

	const written = await pair("PUT", "/syncs/progress", {
		headers: auth,
		body: { ...progress, metadata: { filename: "synthetic.epub", title: "Synthetic Book", authors: "Author One\nAuthor Two" } }
	}, { status: 200, timestamp: true });

	const [read] = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200, previousWrite: written });

	expect(read.body).not.toHaveProperty("metadata");

	for (const store of stores)
		expect((await store.hKeys(documentKey())).sort()).toEqual(["device", "device_id", "percentage", "progress", "timestamp"]);

	await compareStorage(written);
});

test("password replacement invalidates the old key and preserves progress", async () => {
	await seedAccount();
	await seedDocument();
	await pair("PUT", "/users/password", { headers: auth, body: { password: otherKey } }, { status: 200 });
	await pair("GET", "/users/auth", { headers: auth }, { status: 401 });
	await pair("GET", `/syncs/progress/${document}`, { headers: { ...auth, "x-auth-key": otherKey } }, { status: 200 });
	await compareStorage();
});

test.each([{}, { password: "" }, { password: 42 }, { password: false }])("invalid replacement keys preserve account and progress: %j", async (body) => {
	await seedAccount();
	await seedDocument();

	const before = await Promise.all(stores.map(snapshot));

	await pair("PUT", "/users/password", { headers: auth, body }, { status: 403 });
	expect(await Promise.all(stores.map(snapshot))).toEqual(before);
});

test("account deletion removes its entire prefix without touching a similar username", async () => {
	await seedAccount();
	await seedDocument();
	await seedAccount(`${user}_other`, otherKey);

	for (const store of stores)
		await store.set(`user:${user}:legacy`, "synthetic");

	await pair("DELETE", "/users/me", { headers: auth }, { status: 200 });
	await pair("GET", "/users/auth", { headers: auth }, { status: 401 });
	await compareStorage();

	for (const store of stores)
		expect(await snapshot(store)).toEqual({ [accountKey(`${user}_other`)]: { type: "string", value: otherKey } });
});

test("deletion retries return the upstream absent-account error and clean orphaned data", async () => {
	await seedDocument();

	const [response] = await pair("DELETE", "/users/me", { headers: auth }, { status: 404 });

	expect(jsonBody(response).code).toBe(2006);
	await compareStorage();

	for (const store of stores)
		expect(await store.exists(documentKey())).toBe(0);
});

test("a deleted username can register again without old progress", async () => {
	await seedAccount();
	await seedDocument();
	await pair("DELETE", "/users/me", { headers: auth }, { status: 200 });
	await pair("POST", "/users/create", { body: { username: user, password: otherKey } }, { status: 201 });
	await pair("GET", `/syncs/progress/${document}`, { headers: { ...auth, "x-auth-key": otherKey } }, { status: 200 });
	await compareStorage();
});

test("concurrent registration creates exactly one account", async () => {
	for (const [index, base] of [targets.referenceBase, targets.candidateBase].entries()) {
		const responses = await Promise.all([key, otherKey].map((password) =>
			request(base, "POST", "/users/create", { body: { username: user, password } })));

		expect(responses.map((response) =>
			response.status).sort()).toEqual([201, 402]);

		const winner = responses.findIndex((response) =>
			response.status === 201);

		expect(await stores[index].get(accountKey())).toBe([key, otherKey][winner]);
	}
});

test("concurrent password replacements using one old key cannot both succeed", async () => {
	await seedAccount();
	await seedDocument();

	for (const [index, base] of [targets.referenceBase, targets.candidateBase].entries()) {
		const passwords = [otherKey, "synthetic-replacement-key"];

		const responses = await Promise.all(passwords.map((password) =>
			request(base, "PUT", "/users/password", { headers: auth, body: { password } })));

		expect(responses.map((response) =>
			response.status).sort()).toEqual([200, 401]);

		const winner = responses.findIndex((response) =>
			response.status === 200);

		expect(await stores[index].get(accountKey())).toBe(passwords[winner]);
		expect(await stores[index].hGetAll(documentKey())).toEqual(fixture);
	}
});

test("racing a progress write with deletion cannot resurrect user data", async () => {
	for (let iteration = 0; iteration < 5; iteration++) {
		await seedAccount();

		for (const [index, base] of [targets.referenceBase, targets.candidateBase].entries()) {
			const [write, deletion] = await Promise.all([
				request(base, "PUT", "/syncs/progress", { headers: auth, body: progress }),
				request(base, "DELETE", "/users/me", { headers: auth })
			]);

			expect(deletion.status).toBe(200);
			expect([200, 401]).toContain(write.status);

			if (write.status === 200)
				serverTimestamp(write);

			expect(await snapshot(stores[index])).toEqual({});
		}
	}
});

test("an actual upstream write can be imported unchanged and read by our server", async () => {
	await seedAccount();

	const written = await request(targets.referenceBase, "PUT", "/syncs/progress", { headers: auth, body: progress });

	expect(written.status).toBe(200);
	serverTimestamp(written);

	const fields = await stores[0].hGetAll(documentKey());

	await stores[1].hSet(documentKey(), fields);

	const read = await pair("GET", `/syncs/progress/${document}`, { headers: auth }, { status: 200 });

	expect(read[1].body).toEqual({ ...progress, timestamp: jsonBody(written).timestamp });
	await compareStorage();
});

test("account deletion treats Redis glob characters in usernames literally", async () => {
	const username = "reader*?[]";
	const headers = { "x-auth-user": username, "x-auth-key": key };

	await seedAccount(username);
	await seedDocument(fixture, username);
	await seedAccount("reader_other", otherKey);
	await pair("DELETE", "/users/me", { headers }, { status: 200 });

	for (const store of stores)
		expect(await snapshot(store)).toEqual({ [accountKey("reader_other")]: { type: "string", value: otherKey } });
});

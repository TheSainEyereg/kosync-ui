import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import type { OutgoingHttpHeaders } from "node:http";
import { createClient } from "redis";

type HttpResponse = {
	status: number;
	headers: Record<string, string | string[] | null>;
	body: unknown;
	bodyFormat: "json" | "text";
	started: number;
	finished: number;
};

type StorageSnapshot = Record<string, { type: string; value: string | Record<string, string> }>;
type WrittenTimestamps = Record<string, [number, number]>;

export const jsonBody = (response: HttpResponse): Record<string, unknown> => {
	assert.ok(response.body && typeof response.body === "object" && !Array.isArray(response.body), "Expected a JSON object");

	return response.body as Record<string, unknown>;
};

export const serverTimestamp = (response: HttpResponse) => {
	const body = jsonBody(response);
	const { timestamp } = body;

	assert.ok(typeof timestamp === "number" && Number.isInteger(timestamp), "Server timestamp must be integer epoch seconds");
	assert.ok(timestamp >= response.started - 2 && timestamp <= response.finished + 2, "Server timestamp must reflect this request");

	return { ...body, timestamp: "<server timestamp>" };
};

const compareResponses = (reference: HttpResponse, candidate: HttpResponse, { timestamp = false, timestamps, label = "request" }: { timestamp?: boolean; timestamps?: [number, number]; label?: string } = {}) => {
	assert.ok(!(timestamp && timestamps), "Choose generated or captured timestamps");
	assert.equal(candidate.status, reference.status, `HTTP status mismatch: ${label}`);
	assert.deepEqual(candidate.headers, reference.headers, `HTTP header mismatch: ${label}`);
	assert.equal(candidate.bodyFormat, reference.bodyFormat, `HTTP body format mismatch: ${label}`);

	const comparableBody = (response: HttpResponse, index: number) => {
		if (response.status !== 200)
			return response.body;

		if (timestamps) {
			const body = jsonBody(response);

			assert.ok(Number.isInteger(timestamps[index]), "Invalid captured HTTP write timestamp");
			assert.equal(body.timestamp, timestamps[index], "Read timestamp differs from HTTP write");

			return { ...body, timestamp: "<server timestamp>" };
		}

		return timestamp ? serverTimestamp(response) : response.body;
	};

	assert.deepEqual(comparableBody(candidate, 1), comparableBody(reference, 0), `HTTP body mismatch: ${label}`);
};

const compareSnapshots = (reference: StorageSnapshot, candidate: StorageSnapshot, timestamps: WrittenTimestamps = {}) => {
	const states = [structuredClone(reference), structuredClone(candidate)];

	for (const [key, expected] of Object.entries(timestamps))
		for (const [index, state] of states.entries()) {
			const entry = state[key];

			assert.ok(entry?.type === "hash" && typeof entry.value !== "string", `Missing progress hash: ${key}`);
			assert.ok(Number.isInteger(expected[index]), `Invalid captured HTTP timestamp: ${key}`);
			assert.equal(entry.value.timestamp, String(expected[index]), `Redis timestamp differs from HTTP write: ${key}`);
			entry.value.timestamp = "<server timestamp>";
		}

	assert.deepEqual(states[1], states[0], "Upstream Redis key/type/value mismatch");
};

type RequestOptions = {
	headers?: OutgoingHttpHeaders;
	body?: unknown;
	raw?: string;
	accept?: string | null;
	timeout?: number;
};

export const request = (base: string, method: string, path: string, { headers = {}, body, raw, accept = "application/vnd.koreader.v1+json", timeout = 5000 }: RequestOptions = {}) =>
	new Promise<HttpResponse>((resolve, reject) => {
		const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
		const started = Math.floor(Date.now() / 1000);
		const outgoingHeaders = { ...headers };

		if (accept !== null)
			outgoingHeaders.accept = accept;

		if (payload !== undefined) {
			outgoingHeaders["content-type"] = "application/json";
			outgoingHeaders["content-length"] = Buffer.byteLength(payload);
		}

		const req = httpRequest(new URL(path, base), { method, headers: outgoingHeaders, timeout }, (res) => {
			let text = "";

			res.setEncoding("utf8");
			res.on("data", (chunk) => {
				text += chunk;
			});
			res.on("error", reject);
			res.on("end", () => {
				let parsed: unknown = text;
				let bodyFormat: HttpResponse["bodyFormat"] = "text";

				try {
					parsed = JSON.parse(text);
					bodyFormat = "json";
				} catch {
					// Non-JSON responses remain observable, rather than becoming harness errors.
				}

				resolve({
					status: res.statusCode ?? 0,
					headers: Object.fromEntries(["content-type", "allow", "location", "www-authenticate"].map((name) =>
						[name, res.headers[name] ?? null])),
					body: parsed,
					bodyFormat,
					started,
					finished: Math.floor(Date.now() / 1000)
				});
			});
		});

		req.on("timeout", () =>
			req.destroy(new Error(`HTTP timeout: ${method} ${path}`)));
		req.on("error", reject);
		req.end(payload);
	});

type Targets = Record<"project" | "referenceBase" | "candidateBase" | "referenceDisabled" | "candidateDisabled" | "readerBase" | "referenceRedis" | "candidateRedis", string>;

export const user = "contract_reader";
export const key = "0123456789abcdef0123456789abcdef";
export const otherKey = "fedcba9876543210fedcba9876543210";
export const document = "00112233445566778899aabbccddeeff";
export const auth = { "x-auth-user": user, "x-auth-key": key };
export const progress = {
	document,
	progress: "/body/DocFragment[3]/body/p[12]/text().0",
	percentage: 0.75,
	device: "Synthetic Reader",
	device_id: "synthetic-device"
};
export const fixture = {
	percentage: "0.25",
	progress: "42",
	device: "Fixture Reader",
	device_id: "fixture-device",
	timestamp: "1700000000"
};
export const documentKey = (username = user, id = document) =>
	`user:${username}:document:${id}`;
export const accountKey = (username = user) =>
	`user:${username}:key`;

const configuredTargets = JSON.parse(process.env.KOSYNC_CONTRACT_TARGETS ?? "null") as Targets | null;

assert.ok(configuredTargets, "Run through pnpm test; the suite requires disposable services");

const targets: Targets = configuredTargets;

assert.match(targets?.project ?? "", /^kosync-contract-[a-f0-9-]+$/, "Run through pnpm test; the suite requires disposable services");

for (const name of ["referenceBase", "candidateBase", "referenceDisabled", "candidateDisabled", "readerBase", "referenceRedis", "candidateRedis"] as const)
	assert.match(targets[name], /^(http|redis):\/\/127\.0\.0\.1:\d+$/, `Invalid local endpoint: ${name}`);

export { targets };

const capturedTimestamps = (writes: HttpResponse[]): [number, number] => {
	assert.equal(writes.length, 2);

	for (const write of writes)
		serverTimestamp(write);

	return [Number(jsonBody(writes[0]).timestamp), Number(jsonBody(writes[1]).timestamp)];
};

export const pair = async (method: string, path: string, options: RequestOptions = {}, { status, timestamp = false, previousWrite, disabled = false }: { status?: number; timestamp?: boolean; previousWrite?: HttpResponse[]; disabled?: boolean } = {}) => {
	const bases = disabled ? [targets.referenceDisabled, targets.candidateDisabled] : [targets.referenceBase, targets.candidateBase];

	const results = await Promise.all(bases.map((base) =>
		request(base, method, path, options)));

	const [reference, candidate] = results;

	if (status !== undefined)
		assert.equal(reference.status, status, `Unexpected upstream status for ${method} ${path}`);

	if (timestamp)
		assert.ok(method === "PUT" && path === "/syncs/progress", "Only progress writes generate a timestamp");

	compareResponses(reference, candidate, {
		timestamp,
		timestamps: previousWrite ? capturedTimestamps(previousWrite) : undefined,
		label: `${method} ${path}`
	});

	return results;
};

const databaseEndpoints: [string, number][] = [
	[targets.referenceRedis, 1],
	[targets.candidateRedis, 1],
	[targets.referenceRedis, 2],
	[targets.candidateRedis, 2]
];

export const databases = databaseEndpoints.map(([url, database]) =>
	createClient({ url, database, socket: { connectTimeout: 2000, reconnectStrategy: false } }));
export const stores = databases.slice(0, 2);

export const seedAccount = async (username = user, password = key) => {
	await Promise.all(stores.map((store) =>
		store.set(accountKey(username), password)));
};

export const seedDocument = async (fields: Record<string, string> = fixture, username = user, id = document) => {
	await Promise.all(stores.map((store) =>
		store.hSet(documentKey(username, id), fields)));
};

export const snapshot = async (store: typeof stores[number]) => {
	const result: StorageSnapshot = {};

	for await (const keys of store.scanIterator({ MATCH: "user:*", COUNT: 100 }))
		for (const name of keys) {
			const type = await store.type(name);

			assert.ok(type === "hash" || type === "string", `Unexpected upstream key type: ${type}`);

			const value = type === "hash" ? await store.hGetAll(name) : await store.get(name);

			assert.equal(await store.ttl(name), -1, `Unexpected expiry on ${name}`);
			assert.ok(value !== null);
			result[name] = { type, value };
		}

	return result;
};

export const compareStorage = async (writes: HttpResponse[] = [], username = user) => {
	const states = await Promise.all(stores.map(snapshot));
	const timestamps: WrittenTimestamps = {};

	if (writes.length) {
		const expected = capturedTimestamps(writes);
		const bodies = writes.map(jsonBody);

		assert.equal(bodies[1].document, bodies[0].document);
		assert.ok(typeof bodies[0].document === "string");
		timestamps[documentKey(username, bodies[0].document)] = expected;
	}

	compareSnapshots(states[0], states[1], timestamps);
};

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const reference = JSON.parse(await readFile(join(root, "tests/contract/reference.json"), "utf8"));
const recipe = join(root, "tests/contract/reference.Dockerfile");
const fingerprint = createHash("sha256").update(JSON.stringify(reference)).update(await readFile(recipe)).digest("hex");
const referenceImage = `kosync-contract-reference:${fingerprint.slice(0, 20)}`;
const fingerprintLabel = "io.kosync.contract.fingerprint";
const referenceOnly = process.argv.includes("--reference-only");

const jestArgs = process.argv.slice(2).filter((arg) =>
	arg !== "--reference-only");

const project = `kosync-contract-${randomUUID().slice(0, 12)}`;

const env = {
	...process.env,
	CONTRACT_REFERENCE_IMAGE: referenceImage,
	CONTRACT_CANDIDATE_IMAGE: `${project}-candidate`,
	CONTRACT_REDIS_IMAGE: reference.redisImage
};

const composeArgs = ["compose", "--project-name", project, "--file", join(root, "tests/contract/compose.yml")];
const controller = new AbortController();

const interrupt = () =>
	controller.abort();

let started = false;
let candidateBuildAttempted = false;

process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

const run = (command, args, { capture = false, allowFailure = false, cleanup = false } = {}) =>
	new Promise((resolveRun, reject) => {
		const child = spawn(command, args, {
			cwd: root,
			env,
			signal: cleanup ? undefined : controller.signal,
			stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit"
		});

		let output = "";
		let failure;

		child.stdout?.on("data", (chunk) => {
			output += chunk;
		});
		child.on("error", (error) => {
			failure = error;
		});
		child.on("close", (code, exitSignal) => {
			if (failure)
				reject(failure);
			else if (code !== 0 && !allowFailure)
				reject(new Error(`${command} ${args.join(" ")} failed (${exitSignal ?? code})`));
			else
				resolveRun({ code: code ?? 1, output: output.trim() });
		});
	});

const compose = (args, options) =>
	run("docker", [...composeArgs, ...args], options);

const ensureReference = async () => {
	const redis = await run("docker", ["image", "inspect", reference.redisImage], { capture: true, allowFailure: true });

	if (redis.code !== 0)
		await run("docker", ["pull", reference.redisImage]);

	const image = await run("docker", ["image", "inspect", referenceImage, "--format", "{{json .Config.Labels}}"], { capture: true, allowFailure: true });

	if (image.code === 0 && JSON.parse(image.output)?.[fingerprintLabel] === fingerprint)
		return;

	console.log("Preparing the pinned upstream image; subsequent runs reuse it.");

	const directory = await mkdtemp(join(tmpdir(), "kosync-reference-"));

	try {
		await run("git", ["init", "--quiet", directory]);
		await run("git", ["-C", directory, "fetch", "--quiet", "--depth", "1", reference.serverRepository, reference.serverRevision]);
		await run("git", ["-C", directory, "checkout", "--quiet", "--detach", "FETCH_HEAD"]);

		const revision = await run("git", ["-C", directory, "rev-parse", "HEAD"], { capture: true });

		if (revision.output !== reference.serverRevision)
			throw new Error(`Unexpected upstream revision: ${revision.output}`);

		for (const [filename, url, checksum] of [
			["openresty.tar.gz", reference.openrestyArchive, reference.openrestySha256],
			["penlight-mirror.src.rock", reference.penlightArchive, reference.penlightSha256]
		]) {
			const path = join(directory, filename);

			await run("curl", ["--fail", "--location", "--silent", "--show-error", "--retry", "3", "--connect-timeout", "15", "--max-time", "120", url, "--output", path]);

			if (createHash("sha256").update(await readFile(path)).digest("hex") !== checksum)
				throw new Error(`Reference archive checksum mismatch: ${filename}`);
		}

		await run("docker", [
			"build", "--file", recipe, "--tag", referenceImage,
			"--label", `${fingerprintLabel}=${fingerprint}`,
			"--label", `org.opencontainers.image.revision=${reference.serverRevision}`,
			"--build-arg", `GIN_REVISION=${reference.ginRevision}`, directory
		]);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
};

const endpoint = async (service, port) => {
	const { output } = await compose(["port", service, String(port)], { capture: true });

	if (!/^127\.0\.0\.1:\d+$/.test(output))
		throw new Error(`Unexpected contract endpoint: ${output}`);

	return output;
};

const waitForHttp = async (url, referenceServer) => {
	const deadline = Date.now() + 30000;

	while (Date.now() < deadline) {
		controller.signal.throwIfAborted();

		try {
			const response = await fetch(url, {
				headers: { accept: "application/vnd.koreader.v1+json" },
				signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1000)])
			});

			const body = await response.text();

			// Missing candidate API routes must reach Jest rather than fail readiness.
			if (!referenceServer || (response.status === 200 && JSON.parse(body).state === "OK"))
				return;
		} catch {
			controller.signal.throwIfAborted();
		}

		await setTimeout(250, undefined, { signal: controller.signal });
	}

	throw new Error(`HTTP server did not start: ${url}`);
};

try {
	await run(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "--project", "tests/contract/tsconfig.json"]);
	await ensureReference();
	console.log(`Contract project: ${project}\nUpstream: ${reference.serverRevision}`);

	if (!referenceOnly) {
		candidateBuildAttempted = true;
		await compose(["build", "candidate"]);
	}

	const services = ["reference", "reference-disabled", "upstream-reader", ...(referenceOnly ? ["upstream-reader-disabled"] : ["candidate", "candidate-disabled"])];

	started = true;
	await compose(["up", "--detach", "--no-build", "--pull", "never", ...services]);

	const referenceBase = `http://${await endpoint("reference-redis", 17200)}`;
	const readerBase = `http://${await endpoint("candidate-redis", 17200)}`;
	const referenceDisabled = `http://${await endpoint("reference-redis", 17201)}`;
	const candidateBase = referenceOnly ? readerBase : `http://${await endpoint("candidate-redis", 3000)}`;
	const candidateDisabled = `http://${await endpoint("candidate-redis", referenceOnly ? 17201 : 3001)}`;

	await Promise.all([
		...[referenceBase, readerBase, referenceDisabled].map((url) =>
			waitForHttp(`${url}/healthcheck`, true)),
		...[candidateBase, candidateDisabled].map((url) =>
			waitForHttp(`${url}/healthcheck`, referenceOnly))
	]);

	env.KOSYNC_CONTRACT_TARGETS = JSON.stringify({
		project, referenceBase, candidateBase, referenceDisabled, candidateDisabled, readerBase,
		referenceRedis: `redis://${await endpoint("reference-redis", 6379)}`,
		candidateRedis: `redis://${await endpoint("candidate-redis", 6379)}`
	});
	console.log(referenceOnly ? "Mode: upstream vs upstream" : "Mode: upstream vs KoSync UI");

	const result = await run(process.execPath, [
		"--experimental-vm-modules", join(root, "node_modules/jest/bin/jest.js"),
		"--config", "tests/contract/jest.config.mjs", "--runInBand", ...jestArgs
	], { allowFailure: true });

	process.exitCode = result.code;
} catch (error) {
	console.error(error.message);
	process.exitCode = controller.signal.aborted ? 130 : 1;

	if (started && !controller.signal.aborted)
		await compose(["logs", "--no-color", "--tail", "20"], { allowFailure: true });
} finally {
	// Cleanup must still run after cancellation or partial startup.
	if (started) {
		const result = await compose(["down", "--volumes", "--remove-orphans", "--timeout", "5"], { allowFailure: true, cleanup: true });

		if (result.code !== 0) {
			console.error(`Cleanup failed for ${project}; remove its disposable resources manually`);
			process.exitCode = 1;
		}
	}

	if (candidateBuildAttempted) {
		const image = await run("docker", ["image", "inspect", env.CONTRACT_CANDIDATE_IMAGE], { allowFailure: true, capture: true, cleanup: true });

		if (image.code === 0)
			await run("docker", ["image", "rm", env.CONTRACT_CANDIDATE_IMAGE], { allowFailure: true, capture: true, cleanup: true });
	}
}

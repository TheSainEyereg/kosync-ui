export default {
	rootDir: "../..",
	testEnvironment: "node",
	testMatch: ["<rootDir>/tests/contract/api.test.ts"],
	extensionsToTreatAsEsm: [".ts"],
	transform: { "^.+\\.ts$": "<rootDir>/tests/contract/transform.mjs" },
	maxWorkers: 1,
	testTimeout: 20000
};

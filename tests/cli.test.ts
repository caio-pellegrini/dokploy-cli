import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "dist", "index.js");
const packageJson = JSON.parse(
	fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
) as { version: string };

function run(...args: string[]): string {
	return execFileSync("node", [CLI, ...args], {
		encoding: "utf8",
		env: { ...process.env, NO_COLOR: "1" },
	});
}

describe("CLI", () => {
	it("should show help with --help", () => {
		const output = run("--help");
		expect(output).toContain("Dokploy CLI");
		expect(output).toContain("auth");
		expect(output).toContain("application");
		expect(output).toContain("project");
	});

	it("should show version with --version", () => {
		const output = run("--version");
		expect(output.trim()).toBe(packageJson.version);
	});

	it("should show subcommands for application", () => {
		const output = run("application", "--help");
		expect(output).toContain("create");
		expect(output).toContain("deploy");
		expect(output).toContain("delete");
		expect(output).toContain("stop");
	});

	it("should show subcommands for postgres", () => {
		const output = run("postgres", "--help");
		expect(output).toContain("create");
		expect(output).toContain("deploy");
		expect(output).toContain("remove");
	});

	it("should show options for a specific command", () => {
		const output = run("application", "create", "--help");
		expect(output).toContain("--name");
		expect(output).toContain("--environmentId");
	});

	it("should show auth command options", () => {
		const output = run("auth", "--help");
		expect(output).toContain("--url");
		expect(output).toContain("--token");
		expect(output).toContain("--keychain-service");
		expect(output).toContain("--set-default");
		expect(output).toContain("--list");
		expect(output).toContain("--profile");
	});

	it("should show all expected command groups", () => {
		const output = run("--help");
		const expectedGroups = [
			"application",
			"postgres",
			"mysql",
			"redis",
			"mongo",
			"mariadb",
			"compose",
			"docker",
			"project",
			"server",
			"domain",
			"backup",
			"settings",
			"user",
			"environment",
		];
		for (const group of expectedGroups) {
			expect(output).toContain(group);
		}
	});

	it("should exit with 0 when no args provided", () => {
		const output = run();
		expect(output).toContain("Usage:");
	});
});

describe("CLI profiles", () => {
	const legacy = { url: "https://legacy.example.test", token: "legacy-secret" };
	const techUrl = "https://tech.example.test";
	const workUrl = "https://work.example.test";
	let dir: string;
	let configPath: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(tmpdir(), "dokploy-profiles-"));
		configPath = path.join(dir, "config.json");
		fs.cpSync(path.dirname(CLI), path.join(dir, "dist"), { recursive: true });
		fs.copyFileSync(
			path.join(ROOT, "package.json"),
			path.join(dir, "package.json"),
		);
		fs.symlinkSync(
			path.join(ROOT, "node_modules"),
			path.join(dir, "node_modules"),
			"junction",
		);
		fs.writeFileSync(
			path.join(dir, "mocks.mjs"),
			`
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import axios from "axios";

const response = (json) => ({ data: { result: { data: { json } } } });
axios.get = async (url, { headers }) => {
	if (url.includes("reject.example.test")) throw new Error("Rejected key: " + headers["x-api-key"]);
	if (url === "https://tech.example.test/api/trpc/user.get" && headers["x-api-key"] !== "mock-keychain-secret") {
		throw new Error("Wrong source for the API key");
	}
	return response({ email: "mock@example.test" });
};
axios.create = ({ baseURL, headers }) => ({
	get: async (endpoint) => response({
		baseURL, endpoint, usesTechKey: headers["x-api-key"] === "mock-keychain-secret"
	}),
});
os.platform = () => "darwin";
childProcess.execFile = (_file, _args, _options, callback) => {
	callback(null, "mock-keychain-secret\\n", "");
};
syncBuiltinESMExports();
`,
		);
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	function runIsolated(...args: string[]) {
		return spawnSync(
			process.execPath,
			[
				"--import",
				path.join(dir, "mocks.mjs"),
				path.join(dir, "dist", "index.js"),
				...args,
			],
			{ cwd: dir, encoding: "utf8", env: { NO_COLOR: "1" }, timeout: 5000 },
		);
	}

	it("keeps legacy config untouched when reading or listing it", () => {
		const original = JSON.stringify(legacy);
		fs.writeFileSync(configPath, original);
		const fetch = runIsolated("project", "all", "--json");
		expect(fetch.status, fetch.stderr).toBe(0);
		expect(JSON.parse(fetch.stdout).baseURL).toBe(`${legacy.url}/api`);
		const list = runIsolated("auth", "--list");
		expect(list.status, list.stderr).toBe(0);
		expect(list.stdout.trim()).toBe(`default\t${legacy.url}\ttext\t(default)`);
		expect(fs.readFileSync(configPath, "utf8")).toBe(original);
	});

	it("migrates on auth, sets a default, and writes the config with mode 0600", () => {
		fs.writeFileSync(configPath, JSON.stringify(legacy));
		if (process.platform !== "win32") fs.chmodSync(configPath, 0o644);
		const auth = runIsolated(
			"auth",
			"--profile",
			"work",
			"--url",
			`${workUrl}/`,
			"--token",
			"work-secret",
			"--set-default",
		);
		expect(auth.status, auth.stderr).toBe(0);
		if (process.platform !== "win32") {
			expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
		}
		expect(JSON.parse(fs.readFileSync(configPath, "utf8"))).toEqual({
			defaultProfile: "work",
			profiles: {
				default: legacy,
				work: { url: workUrl, token: "work-secret" },
			},
		});
	});

	it("replaces a stored token with a Keychain reference and keeps the existing default", () => {
		fs.writeFileSync(
			configPath,
			JSON.stringify({
				defaultProfile: "default",
				profiles: {
					default: legacy,
					tech: { url: techUrl, token: "old-tech-secret" },
				},
			}),
		);
		const auth = runIsolated(
			"--profile",
			"tech",
			"auth",
			"--url",
			techUrl,
			"--keychain-service",
			"dokploy-tech",
		);
		expect(auth.status, auth.stderr).toBe(0);
		const config = fs.readFileSync(configPath, "utf8");
		expect(JSON.parse(config)).toEqual({
			defaultProfile: "default",
			profiles: {
				default: legacy,
				tech: { url: techUrl, keychainService: "dokploy-tech" },
			},
		});
		expect(config).not.toContain("mock-keychain-secret");
		expect(auth.stdout + auth.stderr).not.toContain("mock-keychain-secret");
		const list = runIsolated("auth", "--list");
		expect(list.status, list.stderr).toBe(0);
		expect(list.stdout.trim()).toBe(
			`default\t${legacy.url}\ttext\t(default)\ntech\t${techUrl}\tkeychain`,
		);
	});

	it("uses the global profile in generated commands without including it in API parameters", () => {
		fs.writeFileSync(
			configPath,
			JSON.stringify({
				defaultProfile: "work",
				profiles: {
					work: { url: workUrl, token: "work-secret" },
					tech: { url: techUrl, keychainService: "dokploy-tech" },
				},
			}),
		);
		fs.writeFileSync(
			path.join(dir, ".env"),
			"DOKPLOY_PROFILE=work\nDOKPLOY_URL=https://env.example.test\nDOKPLOY_API_KEY=env-secret",
		);
		for (const args of [
			["--profile", "tech", "compose", "one", "--composeId", "abc"],
			["compose", "one", "--composeId", "abc", "--profile", "tech"],
		]) {
			const result = runIsolated(...args, "--json");
			expect(result.status, result.stderr).toBe(0);
			expect(result.stderr).toContain("ignoring DOKPLOY_URL");
			expect(result.stderr).not.toContain("env-secret");
			const { baseURL, endpoint, usesTechKey } = JSON.parse(result.stdout);
			expect(baseURL).toBe(`${techUrl}/api`);
			expect(usesTechKey).toBe(true);
			const request = new URL(endpoint, baseURL);
			expect(request.pathname).toBe("/trpc/compose.one");
			expect(JSON.parse(request.searchParams.get("input") ?? "")).toEqual({
				json: { composeId: "abc" },
			});
		}
		const missing = runIsolated(
			"--profile",
			"missing",
			"compose",
			"one",
			"--composeId",
			"abc",
		);
		expect(missing.status).toBe(1);
		expect(missing.stderr).toContain("Available profiles: tech, work");
		expect(missing.stdout).toBe("");
	});

	it("preserves unqualified auth and creates a new config with mode 0600", () => {
		const auth = runIsolated(
			"auth",
			"--url",
			workUrl,
			"--token",
			"work-secret",
		);
		expect(auth.status, auth.stderr).toBe(0);
		if (process.platform !== "win32") {
			expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
		}
		expect(JSON.parse(fs.readFileSync(configPath, "utf8"))).toEqual({
			defaultProfile: "default",
			profiles: { default: { url: workUrl, token: "work-secret" } },
		});
	});

	it("requires an explicit selection when a new named profile has no default", () => {
		const auth = runIsolated(
			"--profile",
			"work",
			"auth",
			"--url",
			workUrl,
			"--token",
			"work-secret",
		);
		expect(auth.status, auth.stderr).toBe(0);
		expect(JSON.parse(fs.readFileSync(configPath, "utf8"))).toEqual({
			profiles: { work: { url: workUrl, token: "work-secret" } },
		});
		const fetch = runIsolated("project", "all", "--json");
		expect(fetch.status).toBe(1);
		expect(fetch.stderr).toContain("No default Dokploy profile");
	});

	it("redacts a Keychain token echoed in an authentication error", () => {
		const auth = runIsolated(
			"--profile",
			"tech",
			"auth",
			"--url",
			"https://reject.example.test",
			"--keychain-service",
			"dokploy-tech",
		);
		expect(auth.status).toBe(1);
		expect(auth.stderr).toContain("Rejected key: [redacted]");
		expect(auth.stdout + auth.stderr).not.toContain("mock-keychain-secret");
		expect(fs.existsSync(configPath)).toBe(false);
	});
});

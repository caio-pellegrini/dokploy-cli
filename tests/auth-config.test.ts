import { platform, userInfo } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	getConfigPath,
	peekServerUrl,
	readAuthConfig,
} from "../src/auth-config.js";

const { readFileSync, execFile } = vi.hoisted(() => ({
	readFileSync: vi.fn(),
	execFile: vi.fn(),
}));
vi.mock("node:fs", () => ({ readFileSync }));
vi.mock("node:child_process", () => ({ execFile }));
vi.mock("node:os", () => ({ platform: vi.fn(), userInfo: vi.fn() }));

const first = { url: "https://first.example.test", token: "first-key" };
const second = { url: "https://second.example.test", token: "second-key" };
const keychain = { url: second.url, keychainService: "mock-service" };
const envUrl = "https://env.example.test";
let stored: unknown;
let dotenv: string | undefined;

beforeEach(() => {
	vi.stubEnv("DOKPLOY_CONFIG", "fixture/config.json");
	for (const key of [
		"DOKPLOY_PROFILE",
		"DOKPLOY_URL",
		"DOKPLOY_API_KEY",
		"DOKPLOY_AUTH_TOKEN",
	]) {
		vi.stubEnv(key, undefined);
	}
	stored = { defaultProfile: "first", profiles: { first, second } };
	dotenv = undefined;
	readFileSync.mockImplementation((file: string) => {
		const content = file === getConfigPath() ? JSON.stringify(stored) : dotenv;
		if (content !== undefined) return content;
		throw Object.assign(new Error("Fixture file missing"), { code: "ENOENT" });
	});
	vi.mocked(platform).mockReturnValue("darwin");
	vi.mocked(userInfo).mockReturnValue({
		username: "fixture-user",
	} as ReturnType<typeof userInfo>);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.resetAllMocks();
});

describe("profile selection", () => {
	it("uses --profile ahead of DOKPLOY_PROFILE and environment credentials", async () => {
		vi.stubEnv("DOKPLOY_PROFILE", "first");
		vi.stubEnv("DOKPLOY_URL", envUrl);
		vi.stubEnv("DOKPLOY_API_KEY", "environment-secret");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await expect(readAuthConfig("second")).resolves.toEqual(second);
		expect(peekServerUrl("second")).toBe(second.url);
		expect(warn).toHaveBeenCalledOnce();
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("ignoring DOKPLOY_URL"),
		);
		expect(warn).not.toHaveBeenCalledWith(
			expect.stringContaining("environment-secret"),
		);
	});

	it("uses DOKPLOY_PROFILE ahead of the environment credentials and default", async () => {
		vi.stubEnv("DOKPLOY_PROFILE", "second");
		vi.stubEnv("DOKPLOY_URL", envUrl);
		vi.stubEnv("DOKPLOY_AUTH_TOKEN", "env-token");
		vi.spyOn(console, "warn").mockImplementation(() => {});

		await expect(readAuthConfig()).resolves.toEqual(second);
		expect(peekServerUrl()).toBe(second.url);
	});

	it("uses a complete environment pair ahead of the default or legacy file", async () => {
		vi.stubEnv("DOKPLOY_URL", envUrl);
		vi.stubEnv("DOKPLOY_API_KEY", "env-key");
		vi.stubEnv("DOKPLOY_AUTH_TOKEN", "other-key");
		await expect(readAuthConfig()).resolves.toEqual({
			url: envUrl,
			token: "env-key",
		});
		stored = first;
		await expect(readAuthConfig()).resolves.toEqual({
			url: envUrl,
			token: "env-key",
		});
	});

	it("reads .env and keeps DOKPLOY_AUTH_TOKEN as a fallback", async () => {
		dotenv =
			'DOKPLOY_URL="https://dotenv.example.test"\nDOKPLOY_AUTH_TOKEN="dotenv-key"';
		vi.stubEnv("DOKPLOY_URL", envUrl);
		await expect(readAuthConfig()).resolves.toEqual({
			url: envUrl,
			token: "dotenv-key",
		});
	});

	it("uses DOKPLOY_PROFILE from .env unless the shell sets it", async () => {
		dotenv = "DOKPLOY_PROFILE=second";
		await expect(readAuthConfig()).resolves.toEqual(second);
		vi.stubEnv("DOKPLOY_PROFILE", "first");
		await expect(readAuthConfig()).resolves.toEqual(first);
	});

	it("uses the default without borrowing incomplete environment credentials", async () => {
		vi.stubEnv("DOKPLOY_URL", envUrl);
		await expect(readAuthConfig()).resolves.toEqual(first);
		expect(peekServerUrl()).toBe(first.url);
	});

	it("reads legacy auth both implicitly and by name", async () => {
		stored = first;
		await expect(readAuthConfig()).resolves.toEqual(first);
		await expect(readAuthConfig("default")).resolves.toEqual(first);
	});

	it("lists available names when an explicit or environment profile is unknown", async () => {
		vi.stubEnv("DOKPLOY_URL", envUrl);
		vi.stubEnv("DOKPLOY_API_KEY", "env-key");
		vi.stubEnv("DOKPLOY_PROFILE", "missing");
		vi.spyOn(console, "warn").mockImplementation(() => {});
		await expect(readAuthConfig()).rejects.toThrow(
			'Unknown Dokploy profile "missing". Available profiles: first, second.',
		);
		await expect(readAuthConfig("constructor")).rejects.toThrow(
			'Unknown Dokploy profile "constructor". Available profiles: first, second.',
		);
		expect(peekServerUrl("missing")).toBeNull();
		expect(execFile).not.toHaveBeenCalled();
	});

	it("requires a profile when there is no default and rejects a dangling default", async () => {
		stored = { profiles: { first } };
		await expect(readAuthConfig()).rejects.toThrow(
			"No default Dokploy profile",
		);
		stored = { defaultProfile: "missing", profiles: { first } };
		await expect(readAuthConfig()).rejects.toThrow(
			'Unknown Dokploy profile "missing"',
		);
	});
});

describe("Keychain credentials", () => {
	beforeEach(() => {
		stored = {
			defaultProfile: "second",
			profiles: { first, second: keychain },
		};
	});

	it("reads the token with execFile and peeks at the URL without a lookup", async () => {
		execFile.mockImplementation((_file, _args, _options, callback) => {
			callback(null, "mock-keychain-secret\n", "");
		});

		expect(peekServerUrl()).toBe(second.url);
		expect(execFile).not.toHaveBeenCalled();
		await expect(readAuthConfig()).resolves.toEqual({
			url: second.url,
			token: "mock-keychain-secret",
		});
		expect(execFile).toHaveBeenCalledExactlyOnceWith(
			"/usr/bin/security",
			[
				"find-generic-password",
				"-a",
				"fixture-user",
				"-s",
				"mock-service",
				"-w",
			],
			{ encoding: "utf8" },
			expect.any(Function),
		);
	});

	it("discards secrets in subprocess failures without falling back to a text token", async () => {
		stored = {
			defaultProfile: "second",
			profiles: { second: { ...keychain, token: "unused-key" } },
		};
		execFile.mockImplementation((_file, _args, _options, callback) => {
			callback(new Error("leaked-secret"), "leaked-secret", "leaked-secret");
		});
		await expect(readAuthConfig()).rejects.toStrictEqual(
			new Error(
				"Não foi possível ler o token do perfil second no Acesso às Chaves (serviço mock-service)",
			),
		);
	});

	it("rejects empty Keychain output", async () => {
		execFile.mockImplementation((_file, _args, _options, callback) => {
			callback(null, "\n", "");
		});
		await expect(readAuthConfig()).rejects.toThrow(
			"Não foi possível ler o token do perfil second",
		);
	});

	it("rejects Keychain profiles on other operating systems", async () => {
		vi.mocked(platform).mockReturnValue("linux");
		await expect(readAuthConfig()).rejects.toThrow("só funciona no macOS");
		expect(execFile).not.toHaveBeenCalled();
	});
});

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const legacyConfigPath = fileURLToPath(
	new URL("../config.json", import.meta.url),
);
const legacyProfile = "default";

export interface AuthConfig {
	token: string;
	url: string;
}

export interface Profile {
	url: string;
	token?: string;
	keychainService?: string;
}

interface ProfilesConfig {
	defaultProfile?: string;
	profiles: Record<string, Profile>;
}

function readOptionalFile(file: string): string | undefined {
	try {
		return fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

function readEnvFile(): Map<string, string> {
	const env = new Map<string, string>();
	const content = readOptionalFile(path.resolve(".env"));
	for (const line of content?.split("\n") ?? []) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eqIndex = trimmed.indexOf("=");
		if (eqIndex === -1) continue;
		const key = trimmed.slice(0, eqIndex).trim();
		const value = trimmed
			.slice(eqIndex + 1)
			.trim()
			.replace(/^["']|["']$/g, "");
		if (!env.get(key)) env.set(key, value);
	}
	return env;
}

export function getRequestedProfile(
	profile?: string,
	dotenv?: ReadonlyMap<string, string>,
): string | undefined {
	return (
		profile ??
		process.env.DOKPLOY_PROFILE ??
		(dotenv ?? readEnvFile()).get("DOKPLOY_PROFILE")
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProfile(value: unknown): value is Profile {
	return (
		isRecord(value) &&
		typeof value.url === "string" &&
		(value.token === undefined || typeof value.token === "string") &&
		(value.keychainService === undefined ||
			typeof value.keychainService === "string")
	);
}

function isProfileMap(value: unknown): value is Record<string, Profile> {
	return isRecord(value) && Object.values(value).every(isProfile);
}

function readProfiles(configPath = getConfigPath()): ProfilesConfig {
	const content =
		readOptionalFile(configPath) ?? readOptionalFile(legacyConfigPath);
	if (content === undefined) return { profiles: {} };

	let stored: unknown;
	try {
		stored = JSON.parse(content);
	} catch {
		throw new Error("Invalid JSON in Dokploy config.json.");
	}
	if (isRecord(stored) && Object.hasOwn(stored, "profiles")) {
		const { defaultProfile, profiles } = stored;
		if (
			isProfileMap(profiles) &&
			(defaultProfile === undefined || typeof defaultProfile === "string")
		) {
			return { defaultProfile, profiles };
		}
	} else if (isProfile(stored)) {
		return {
			defaultProfile: legacyProfile,
			profiles: { [legacyProfile]: stored },
		};
	}
	throw new Error(
		"Invalid Dokploy config.json. Run 'dokploy auth' after correcting the file.",
	);
}

function selectProfile(
	profile?: string,
	warn = false,
): { name?: string; entry: Profile } {
	const dotenv = readEnvFile();
	const requested = getRequestedProfile(profile, dotenv);
	const envValue = (key: string) =>
		process.env[key] || (dotenv.get(key) ?? process.env[key]);
	const url = envValue("DOKPLOY_URL");
	const apiKey = envValue("DOKPLOY_API_KEY");
	const authToken = envValue("DOKPLOY_AUTH_TOKEN");
	const token = apiKey ?? authToken;

	if (requested === undefined && url && token) return { entry: { url, token } };
	if (requested !== undefined && warn && (url || apiKey || authToken)) {
		console.warn(
			"Warning: ignoring DOKPLOY_URL and API key environment settings because a profile was selected.",
		);
	}

	const { defaultProfile, profiles } = readProfiles();
	const name = requested ?? defaultProfile;
	const available = Object.keys(profiles).sort().join(", ") || "(none)";
	if (name === undefined) {
		throw new Error(
			`No default Dokploy profile. Run 'dokploy auth' or choose --profile. Available profiles: ${available}.`,
		);
	}
	if (!name || !Object.hasOwn(profiles, name)) {
		throw new Error(
			`Unknown Dokploy profile ${JSON.stringify(name)}. Available profiles: ${available}.`,
		);
	}
	return { name, entry: profiles[name] };
}

export async function getProfileToken(
	entry: Profile,
	name?: string,
): Promise<string> {
	const { keychainService } = entry;
	if (keychainService === undefined) {
		if (entry.token) return entry.token;
		throw new Error(
			`Saved credentials are incomplete for profile ${JSON.stringify(name)}. Run 'dokploy auth'.`,
		);
	}
	if (platform() !== "darwin") {
		throw new Error(
			`O Acesso às Chaves do perfil ${name} só funciona no macOS.`,
		);
	}
	try {
		const token = await new Promise<string>((resolve) => {
			execFile(
				"/usr/bin/security",
				[
					"find-generic-password",
					"-a",
					userInfo().username,
					"-s",
					keychainService,
					"-w",
				],
				{ encoding: "utf8" },
				(error, stdout) => resolve(error ? "" : stdout.trim()),
			);
		});
		if (token) return token;
	} catch {
		// Keep subprocess errors and output out of the CLI error.
	}
	throw new Error(
		`Não foi possível ler o token do perfil ${name} no Acesso às Chaves (serviço ${keychainService})`,
	);
}

export async function readAuthConfig(profile?: string): Promise<AuthConfig> {
	const { name, entry } = selectProfile(profile, true);
	if (!entry.url) {
		throw new Error(
			`Saved credentials are incomplete for profile ${JSON.stringify(name)}. Run 'dokploy auth'.`,
		);
	}
	return { url: entry.url, token: await getProfileToken(entry, name) };
}

export function peekServerUrl(profile?: string): string | null {
	try {
		const { entry } = selectProfile(profile);
		return entry.url && (entry.keychainService !== undefined || entry.token)
			? entry.url
			: null;
	} catch {
		return null;
	}
}

export function getConfigPath(): string {
	const { DOKPLOY_CONFIG, XDG_CONFIG_HOME } = process.env;
	if (DOKPLOY_CONFIG) return path.resolve(DOKPLOY_CONFIG);
	return path.resolve(
		XDG_CONFIG_HOME || path.join(homedir(), ".config"),
		"dokploy",
		"config.json",
	);
}

export function listProfiles() {
	const { defaultProfile, profiles } = readProfiles();
	return Object.keys(profiles)
		.sort()
		.map((name) => {
			const { url, keychainService, token } = profiles[name];
			return {
				name,
				url,
				source:
					keychainService !== undefined ? "keychain" : token ? "text" : "none",
				isDefault: name === defaultProfile,
			};
		});
}

export function saveAuthConfig(
	entry: Profile,
	profile?: string,
	setDefault = false,
): void {
	const name = profile ?? legacyProfile;
	const configPath = getConfigPath();
	const lock = `${configPath}.lock`;
	fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
	try {
		fs.mkdirSync(lock, { mode: 0o700 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		throw new Error(
			`Dokploy config is locked at ${lock}. Retry once the other auth command finishes.`,
		);
	}

	try {
		const stored = readProfiles(configPath);
		const defaultProfile =
			setDefault ||
			(profile === undefined && stored.defaultProfile === undefined)
				? name
				: stored.defaultProfile;
		const config = {
			defaultProfile,
			profiles: { ...stored.profiles, [name]: entry },
		};
		const temp = path.join(lock, "config.json");
		fs.writeFileSync(temp, JSON.stringify(config, null, 2), {
			mode: 0o600,
			flag: "wx",
		});
		fs.chmodSync(temp, 0o600);
		fs.renameSync(temp, configPath);
	} finally {
		fs.rmSync(lock, { recursive: true, force: true });
	}
}

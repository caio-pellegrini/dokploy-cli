import axios from "axios";
import chalk from "chalk";
import type { Command } from "commander";
import {
	getConfigPath,
	getProfileToken,
	getRequestedProfile,
	listProfiles,
	type Profile,
	saveAuthConfig,
} from "../auth-config.js";
import { describeError, printFriendlyError } from "../ui/errors.js";
import { withSpinner } from "../ui/spinner.js";
import { canAnimate, color, symbols } from "../ui/style.js";

function describeUser(body: any): string | undefined {
	const member = body?.result?.data?.json;
	const email = member?.user?.email ?? member?.email;
	if (typeof email !== "string") return undefined;
	return typeof member?.role === "string" ? `${email} (${member.role})` : email;
}

interface AuthOptions {
	url?: string;
	token?: string;
	keychainService?: string;
	setDefault?: boolean;
	list?: boolean;
}

export function registerAuthCommand(program: Command) {
	program
		.command("auth")
		.description("Authenticate with your Dokploy server")
		.option("-u, --url <url>", "Server URL (e.g., https://panel.dokploy.com)")
		.option("-t, --token <token>", "API key from your Dokploy dashboard")
		.option(
			"--keychain-service <service>",
			"Read the API key from the macOS Keychain",
		)
		.option("--set-default", "Make the saved profile the default")
		.option("--list", "List saved profiles and their credential sources")
		.action(async (opts: AuthOptions) => {
			if (opts.list) {
				const profiles = listProfiles();
				if (profiles.length === 0) console.log("No Dokploy profiles saved.");
				for (const { name, url, source, isDefault } of profiles) {
					console.log(
						`${name}\t${url}\t${source}${isDefault ? "\t(default)" : ""}`,
					);
				}
				return;
			}

			const profile = getRequestedProfile(program.opts().profile);
			if (profile !== undefined && !profile.trim()) {
				throw new Error("Dokploy profile name cannot be empty.");
			}
			const url = opts.url?.replace(/\/+$/, "");
			if (!url)
				throw new Error("Required option '-u, --url <url>' not specified.");
			if (
				(!opts.token && !opts.keychainService) ||
				(opts.token !== undefined && opts.keychainService !== undefined)
			) {
				throw new Error(
					"Specify exactly one of --token or --keychain-service.",
				);
			}
			const entry: Profile = opts.keychainService
				? { url, keychainService: opts.keychainService }
				: { url, token: opts.token };
			const token = await getProfileToken(entry, profile ?? "default");
			const pretty = canAnimate();

			if (!pretty) {
				console.log(chalk.blue("Validating credentials..."));
			}

			try {
				const response = await withSpinner(
					`Verifying credentials with ${url}`,
					() =>
						axios.get(`${url}/api/trpc/user.get`, {
							headers: {
								"x-api-key": token,
								"Content-Type": "application/json",
							},
						}),
				);

				saveAuthConfig(entry, profile, opts.setDefault);

				if (!pretty) {
					console.log(chalk.green("Authenticated successfully."));
					console.log(`  Saved to     ${getConfigPath()}`);
					return;
				}
				const who = describeUser(response.data);
				console.log(
					`${color.success(symbols.success)} ${color.strong("Authenticated")}${who ? ` as ${who}` : ""}`,
				);
				console.log(color.muted(`  Server       ${url}`));
				console.log(color.muted(`  Saved to     ${getConfigPath()}`));
			} catch (error: any) {
				const write = (message: string) =>
					console.error(message.replaceAll(token, "[redacted]"));
				if (!pretty) {
					write(chalk.red(`Authentication failed: ${error.message}`));
					process.exit(1);
				}
				const friendly = describeError(error);
				printFriendlyError(
					{
						...friendly,
						title: `Authentication failed: ${friendly.title}`,
						hints:
							friendly.status === 401
								? [
										"Check the API key. You can create one in the Dokploy dashboard.",
									]
								: friendly.hints,
					},
					write,
				);
				process.exit(1);
			}
		});
}

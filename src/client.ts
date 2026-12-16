import axios, { type AxiosInstance } from "axios";
import { readAuthConfig } from "./auth-config.js";
import { setCurrentEndpoint, spinnerLabel } from "./ui/presenters.js";
import { withSpinner } from "./ui/spinner.js";

let commandProfile: string | undefined;

export function setCommandProfile(profile?: string): void {
	commandProfile = profile;
}

function activityLabel(endpoint: string): string {
	setCurrentEndpoint(endpoint);
	const custom = spinnerLabel(endpoint);
	if (custom) return custom;
	const kebab = (s: string) =>
		s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
	const [group = "", ...rest] = endpoint.split(".");
	return `${kebab(group)} ${kebab(rest.join("."))}`.trim();
}

export async function createClient(): Promise<AxiosInstance> {
	const auth = await readAuthConfig(commandProfile);
	return axios.create({
		baseURL: `${auth.url}/api`,
		headers: {
			"x-api-key": auth.token,
			"Content-Type": "application/json",
		},
	});
}

export function getApiErrorMessage(error: unknown): string {
	if (axios.isAxiosError(error)) {
		const body = error.response?.data?.error?.json;
		const zodError = body?.data?.zodError;
		const validationMessages: string[] = zodError
			? [
					...(zodError.formErrors ?? []),
					...Object.values<string[]>(zodError.fieldErrors ?? {}).flat(),
				]
			: [];
		if (validationMessages.length > 0) {
			return validationMessages.join("\n");
		}
		if (typeof body?.message === "string" && body.message !== body.data?.code) {
			return body.message;
		}
	}
	return error instanceof Error ? error.message : String(error);
}

export async function apiPost(
	endpoint: string,
	data?: Record<string, unknown>,
) {
	const client = await createClient();
	const response = await withSpinner(activityLabel(endpoint), () =>
		client.post(`/trpc/${endpoint}`, data ? { json: data } : undefined),
	);
	return response.data?.result?.data?.json ?? response.data;
}

export async function apiGet(
	endpoint: string,
	params?: Record<string, unknown>,
) {
	const client = await createClient();
	const query = params
		? `?input=${encodeURIComponent(JSON.stringify({ json: params }))}`
		: "";
	const response = await withSpinner(activityLabel(endpoint), () =>
		client.get(`/trpc/${endpoint}${query}`),
	);
	return response.data?.result?.data?.json ?? response.data;
}

import { afterEach, describe, expect, it, vi } from "vitest";

describe("getApiErrorMessage", () => {
	const makeAxiosError = async (data: unknown) => {
		const { AxiosError } = await import("axios");
		return new AxiosError(
			"Request failed with status code 400",
			"ERR_BAD_REQUEST",
			undefined,
			undefined,
			{
				data,
				status: 400,
				statusText: "Bad Request",
				headers: {},
				config: {} as never,
			},
		);
	};

	it("should show the server's validation message", async () => {
		const { getApiErrorMessage } = await import("../src/client.js");
		const error = await makeAxiosError({
			error: {
				json: {
					message: "[]",
					data: {
						zodError: {
							formErrors: [],
							fieldErrors: {
								password: [
									"Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number and a special character",
								],
							},
						},
					},
				},
			},
		});

		expect(getApiErrorMessage(error)).toBe(
			"Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number and a special character",
		);
	});

	it("should show the server's error message", async () => {
		const { getApiErrorMessage } = await import("../src/client.js");
		const error = await makeAxiosError({
			error: {
				json: {
					message: "Current password is incorrect",
					data: { zodError: null },
				},
			},
		});

		expect(getApiErrorMessage(error)).toBe("Current password is incorrect");
	});

	it("should not show a bare error code as the message", async () => {
		const { getApiErrorMessage } = await import("../src/client.js");
		const error = await makeAxiosError({
			error: {
				json: {
					message: "UNAUTHORIZED",
					data: { code: "UNAUTHORIZED", zodError: null },
				},
			},
		});

		expect(getApiErrorMessage(error)).toBe(
			"Request failed with status code 400",
		);
	});

	it("should fall back to the original message", async () => {
		const { getApiErrorMessage } = await import("../src/client.js");

		expect(getApiErrorMessage(await makeAxiosError("<html>"))).toBe(
			"Request failed with status code 400",
		);
		expect(getApiErrorMessage(new Error("Network Error"))).toBe(
			"Network Error",
		);
	});
});

describe("apiGet", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.resetModules();
	});

	it("wraps GET params in the tRPC { json } input envelope (Dokploy/cli#46)", async () => {
		const urls: string[] = [];
		vi.resetModules();
		vi.doMock("../src/auth-config.js", () => ({
			readAuthConfig: async () => ({
				url: "https://test.example.test",
				token: "test-key-123",
			}),
		}));
		vi.doMock("axios", () => ({
			default: {
				create: () => ({
					get: async (url: string) => {
						urls.push(url);
						return { data: { result: { data: { json: { ok: true } } } } };
					},
				}),
			},
		}));
		const { apiGet } = await import("../src/client.js");

		expect(await apiGet("compose.one", { composeId: "abc" })).toEqual({
			ok: true,
		});
		const input = new URL(`https://x${urls[0]}`).searchParams.get("input");
		expect(urls[0].startsWith("/trpc/compose.one?input=")).toBe(true);
		expect(JSON.parse(input ?? "")).toEqual({ json: { composeId: "abc" } });
	});
});

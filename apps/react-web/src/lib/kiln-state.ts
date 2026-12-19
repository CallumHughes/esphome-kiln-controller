import type { KilnState } from "@esphome-kiln-controller/contract";
import { useQuery } from "@tanstack/react-query";

interface Reading {
	etag: string | null;
	state: KilnState;
}

async function readState(
	signal: AbortSignal,
	previous?: Reading
): Promise<Reading> {
	const response = await fetch(`${import.meta.env.VITE_KILN_URL}kiln/state`, {
		cache: "no-store",
		headers: previous?.etag ? { "If-None-Match": previous.etag } : {},
		signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
	});
	if (response.status === 304 && previous) {
		return previous;
	}
	if (!response.ok) {
		throw new Error(`Kiln returned HTTP ${response.status}`);
	}
	return { state: await response.json(), etag: response.headers.get("ETag") };
}

export function useKilnState() {
	return useQuery({
		queryKey: ["kiln", "state"],
		queryFn: ({ client, queryKey, signal }) =>
			readState(signal, client.getQueryData<Reading>(queryKey)),
		retry: false,
		refetchInterval: 5000,
		networkMode: "always",
	});
}

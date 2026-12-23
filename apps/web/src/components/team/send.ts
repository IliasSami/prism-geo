import { ConflictError, request } from "@/components/request";

/** Sends JSON and returns the answer; throws the server's own sentence when it refuses. */
export async function send<T = Record<string, unknown>>(method: "POST" | "PATCH" | "DELETE", url: string, body: object): Promise<T> {
  const res = await request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new (res.status === 409 ? ConflictError : Error)(data?.error || `That did not work (error ${res.status}). Try again.`);
  return data;
}

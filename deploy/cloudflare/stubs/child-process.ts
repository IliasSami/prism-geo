/** Cloudflare runs no other programs. */
export function spawn(): never {
  throw new Error("Not available on Cloudflare");
}
export const spawnSync = spawn, execFile = spawn, execFileSync = spawn;
export default { spawn, spawnSync, execFile, execFileSync };

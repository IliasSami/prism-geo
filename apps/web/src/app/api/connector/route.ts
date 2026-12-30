import { NextResponse } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { getDbPath } from "@prismgeo/db";
import { getConnectorToken } from "@prismgeo/mcp";
import { route } from "../_lib/http";
import { accessConfig, isLocalRequest } from "../../../lib/team/access";
import { claudeAddress } from "../../../lib/claude";

export const dynamic = "force-dynamic";

/** The workspace root (where node_modules/tsx lives), found from the server's working directory. */
function workspaceRoot(): string {
  let dir = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
}

/** Where Claude Desktop keeps its settings on the system PrismGEO runs on. */
const CONFIG_PATH: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "~/Library/Application Support/Claude/claude_desktop_config.json",
  win32: "%APPDATA%\\Claude\\claude_desktop_config.json",
};

/**
 * How to connect Claude. The team address is for everybody, with their own sign-in. The setup for
 * the PrismGEO computer contains the shared token and local paths, so only that computer gets it.
 */
export const GET = route("connector", async (request: Request) => {
  const teamLogin = accessConfig().enabled;
  const address = claudeAddress(teamLogin);
  if (teamLogin && !isLocalRequest(request.headers)) return NextResponse.json({ teamLogin, address, computer: null });

  // Not derived from the database path: PRISMGEO_DB_PATH may point anywhere
  const root = workspaceRoot();
  // Absolute node + tsx paths: Claude Desktop launches connectors without the shell's PATH
  const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const stdioEntry = path.join(root, "packages", "mcp", "src", "stdio.ts");
  const origin = new URL(request.url).origin.replace("0.0.0.0", "localhost");
  const token = getConnectorToken();
  // Prefer a stable node symlink over the versioned binary, which moves on every upgrade
  const node = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].find((p) => fs.existsSync(p)) || process.execPath;

  return NextResponse.json({
    teamLogin,
    address,
    computer: {
      claudeDesktop: {
        configPath: CONFIG_PATH[process.platform] ?? "~/.config/Claude/claude_desktop_config.json",
        config: { mcpServers: { prismgeo: { command: node, args: [tsx, stdioEntry], env: { PRISMGEO_DB_PATH: getDbPath(), PRISMGEO_URL: origin } } } },
      },
      claudeCode: `claude mcp add --transport http prismgeo ${origin}/api/mcp --header "Authorization: Bearer ${token}"`,
      httpUrl: `${origin}/api/mcp`,
      token,
    },
  });
});

import { ROLES, ROLE_IDS, roleCan, type Permission, type Role } from "@prismgeo/core";

/**
 * What Claude can do through the connector, in plain words. Settings and the Guide both use it.
 * test/claude.test.ts checks that every tool is listed once, with the permission the server asks for.
 */
export interface ClaudeAbility {
  title: string;
  what: string;
  tools: string[];
  needs: Permission;
}

export const CLAUDE_ABILITIES: ClaudeAbility[] = [
  { title: "Client and audits", what: "The brand, its competitors and the latest audits.", tools: ["get_workspace_overview"], needs: "view.summary" },
  { title: "Results and questions", what: "How often each company is named and cited, per engine and question, and which sites are cited most.", tools: ["get_visibility_report", "list_prompts"], needs: "view.insights" },
  { title: "Real answers", what: "What an engine said, whom it named and what it cited.", tools: ["list_runs", "get_run"], needs: "view.answers" },
  { title: "Engine status", what: "How the last audit went, what failed and why, and where questions are asked from.", tools: ["get_crawl_status", "get_search_location"], needs: "view.engines" },
  { title: "Any other analysis", what: "A day, a week, a trend: read-only queries on the stored data, never on keys. Not for people limited to some clients.", tools: ["query_database", "describe_database"], needs: "data.export" },
  { title: "Change what is tracked", what: "Add questions and competitors, pause or resume a question.", tools: ["add_prompts", "set_prompt_active", "add_competitor"], needs: "tracking.manage" },
  { title: "Run an audit", what: "Start one and follow it. More than 50 answers need a second yes.", tools: ["start_crawl"], needs: "crawl.run" },
  { title: "Check the search location", what: "Compare local answers with answers from the chosen country. This uses searches of your plan.", tools: ["calibrate_location"], needs: "settings.manage" },
];

/** Tools that change something or use an allowance: worth an approval in Claude each time. */
export const CLAUDE_CHANGES = CLAUDE_ABILITIES.filter((a) => ["tracking.manage", "crawl.run", "settings.manage"].includes(a.needs)).flatMap((a) => a.tools);

export function whoCan(permission: Permission): string {
  const roles = ROLE_IDS.filter((r: Role) => roleCan(r, permission));
  if (roles.length === ROLE_IDS.length) return "Everyone";
  return roles.map((r) => ROLES[r].label).join(", ");
}

/** The address Claude connects to when people sign in through the team address; null when there is none. */
export function claudeAddress(teamLogin: boolean, url: string | undefined = process.env.PRISMGEO_URL): string | null {
  if (!teamLogin || !url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? `${u.origin}/api/mcp` : null;
  } catch {
    return null;
  }
}

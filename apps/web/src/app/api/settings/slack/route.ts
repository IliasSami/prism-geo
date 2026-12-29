import { NextResponse } from "next/server";
import { z } from "zod";
import { connectSlack, disconnectSlack, isSlackWebhook, SLACK_CHANNELS, slackSettings, slackState, switchSlack, testSlack } from "@prismgeo/crawler";
import { jsonError, parseBody, route } from "../../_lib/http";
import { maskKey } from "../../_lib/secrets";
import { noteDetail } from "../../../../lib/team/actor";

export const dynamic = "force-dynamic";

/** What Settings → Slack shows. The addresses themselves never leave the server. */
function view() {
  const settings = slackSettings();
  const { last } = slackState();
  const channel = (id: (typeof SLACK_CHANNELS)[number]) => {
    const saved = settings[id];
    return saved ? { id: maskKey(saved.webhook), connectedAt: saved.connectedAt, lastAt: last?.[id]?.at ?? null, error: last?.[id]?.error ?? null } : null;
  };
  return { alerts: channel("alerts"), team: channel("team"), problems: settings.problems !== false, dailySummary: settings.dailySummary === true };
}

export const GET = route("settings slack GET", () => NextResponse.json(view()));

const channel = z.enum(SLACK_CHANNELS);
const bodySchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("connect"),
    channel,
    webhook: z.string().trim().max(300).refine(isSlackWebhook, "Paste the whole address from Slack. It starts with https://hooks.slack.com/services/"),
  }),
  z.strictObject({ action: z.literal("test"), channel }),
  z.strictObject({ action: z.literal("disconnect"), channel }),
  z.strictObject({ action: z.literal("switch"), problems: z.boolean().optional(), dailySummary: z.boolean().optional() }),
]);

/** Connects (after a test message Slack accepted), tests or disconnects a channel, or changes what is sent. */
export const POST = route("settings slack POST", async (request: Request) => {
  const parsed = await parseBody(request, bodySchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  noteDetail(body.action === "switch" ? "switch" : `${body.action}: ${body.channel}`);
  let error: string | null = null;
  if (body.action === "connect") error = await connectSlack(body.channel, body.webhook);
  else if (body.action === "test") error = await testSlack(body.channel);
  else if (body.action === "disconnect") disconnectSlack(body.channel);
  else {
    const { problems, dailySummary } = body;
    switchSlack({ ...(problems !== undefined && { problems }), ...(dailySummary !== undefined && { dailySummary }) });
  }
  return error ? jsonError(error, 422, view()) : NextResponse.json(view());
});

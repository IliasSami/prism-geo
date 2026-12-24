import { NextResponse } from "next/server";
import { route } from "../../_lib/http";
import { getCaptureToken, rotateCaptureToken } from "../../_lib/capture-auth";

export const dynamic = "force-dynamic";

/** The capture extension token and the address it works against on the PrismGEO computer, for Settings. Same-origin only (see middleware). */
export const GET = route("capture token", async () => NextResponse.json({ token: getCaptureToken(), localAddress: `http://localhost:${process.env.PRISMGEO_PORT || 3333}` }));

/** A new token; installed extensions must be given the new one. */
export const POST = route("capture token rotate", async () => NextResponse.json({ token: rotateCaptureToken() }));

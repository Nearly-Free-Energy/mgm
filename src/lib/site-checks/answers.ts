import "server-only";

/**
 * The site checks routes' answers as responses: `{ error, code, field? }`
 * with the refusal's status (./refusals.ts), as the other plugins' routes
 * answer.
 */
import { NextResponse } from "next/server";
import { refusalBody, refusalOf, type Refusal } from "./refusals";

export const reply = (r: Refusal) => NextResponse.json(refusalBody(r), { status: r.status });

/** The answer for an error from one of the plugin's database functions. */
export const replyToDatabase = (error: { details?: string | null; message?: string }) => reply(refusalOf(error));

import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyScanAccess } from "@launchlens/database";

const UuidSchema = z.string().uuid();

export function isValidUuid(value: string): boolean {
  return UuidSchema.safeParse(value).success;
}

export function extractAccessToken(req: NextRequest): string | null {
  const queryToken = req.nextUrl.searchParams.get("token");
  if (queryToken) return queryToken;
  const auth = req.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return null;
}

export async function authorizeScanRequest(
  req: NextRequest,
  jobId: string,
): Promise<boolean> {
  const token = extractAccessToken(req);
  if (!token) return false;
  return verifyScanAccess(jobId, token);
}

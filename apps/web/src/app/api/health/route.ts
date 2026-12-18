import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@launchlens/database";
import { SCANNER_VERSION } from "@launchlens/shared";

export async function GET() {
  try {
    const db = getDb();
    await db.execute(sql`SELECT 1`);
    return NextResponse.json({
      status: "ok",
      version: SCANNER_VERSION,
      database: "connected",
      timestamp: new Date().toISOString(),
    });
  } catch {
    return NextResponse.json(
      {
        status: "degraded",
        version: SCANNER_VERSION,
        database: "unreachable",
        timestamp: new Date().toISOString(),
      },
      { status: 503 },
    );
  }
}

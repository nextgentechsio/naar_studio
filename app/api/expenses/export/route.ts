import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/auth";
import { canManageUsers } from "@/lib/auth/roles";
import { readExpenseFilters } from "@/lib/spend/expenses";
import { EXPORT_KINDS, exportSpendCsv, type ExportKind } from "@/lib/spend/export";

export const runtime = "nodejs";

// Spend as a CSV file, for admins and the super admin:
// ?by=breakdown|project|user|model|entries with the same filters
// as /api/expenses (&project=&user=&model=&provider=
// &from=&to=). &label= names the period in the file name.
export async function GET(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;

  if (!canManageUsers(auth.user)) {
    return NextResponse.json({ error: "Only admins can download spend" }, { status: 403 });
  }

  const params = new URL(request.url).searchParams;
  const kind = EXPORT_KINDS.find((value) => value === params.get("by")) as ExportKind | undefined;

  if (!kind) {
    return NextResponse.json({ error: "by must be breakdown, project, user, model or entries" }, { status: 400 });
  }

  try {
    const { csv, truncated } = await exportSpendCsv(auth.user, kind, readExpenseFilters(params));

    const label =
      (params.get("label") ?? "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) ||
      "all-time";
    const name = kind === "entries" || kind === "breakdown" ? kind : `by-${kind}`;

    // The BOM lets Excel read names in any language
    return new NextResponse(`﻿${csv}`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="naar-studio-spend-${name}-${label}.csv"`,
        "Cache-Control": "no-store",
        "X-Export-Truncated": truncated ? "true" : "false",
      },
    });
  } catch (error) {
    console.error("Spend export error:", error);
    return NextResponse.json({ error: "Couldn't build the download" }, { status: 500 });
  }
}

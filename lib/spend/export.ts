import type { Filter } from "mongodb";
import { expensesCollection, type ExpenseDoc } from "@/lib/db/mongodb";
import { toCsv } from "@/lib/csv";
import { currentNames } from "@/lib/names";
import type { StoredUser } from "@/lib/auth/users";
import {
  dateFilter,
  dimensionFilter,
  groupStages,
  readGroups,
  refreshLedgerInBackground,
  type ExpenseFilters,
} from "@/lib/spend/expenses";

// --------------------------------------------------
// SPEND EXPORT (CSV)
//
// What the Expenses page shows, as a file: spend by
// project, by user or by model, or every entry. Same
// filters as the page (date range included) and the
// same visibility (the route only lets managers in).
// --------------------------------------------------

export const EXPORT_KINDS = ["project", "user", "model", "entries"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

// Enough for years of runs; the file says if it stopped
export const EXPORT_MAX_ENTRIES = 50_000;

const money = (value: number | null) => (value === null ? null : value.toFixed(4));

export async function exportSpendCsv(
  actor: StoredUser,
  kind: ExportKind,
  filters: ExpenseFilters
): Promise<{ csv: string; truncated: boolean }> {
  refreshLedgerInBackground();

  const match: Filter<ExpenseDoc> = {
    ...dimensionFilter(actor, filters),
    ...dateFilter(filters),
  };
  const expenses = await expensesCollection();

  if (kind === "entries") {
    const docs = await expenses
      .find(match)
      .sort({ incurredAt: -1, _id: -1 })
      .limit(EXPORT_MAX_ENTRIES + 1)
      .toArray();
    const truncated = docs.length > EXPORT_MAX_ENTRIES;
    const rows = docs.slice(0, EXPORT_MAX_ENTRIES);

    // Today's names after a rename
    const names = await currentNames(
      rows.map((doc) => doc.projectId),
      rows.map((doc) => doc.userId)
    );

    return {
      truncated,
      csv: toCsv(
        ["incurred_at", "project", "user", "platform", "model", "amount_usd", "priced", "generation_id", "project_id", "user_id"],
        rows.map((doc) => [
          doc.incurredAt.toISOString(),
          names.projects.get(doc.projectId) ?? doc.projectName,
          names.users.get(doc.userId) ?? doc.userName,
          doc.provider ?? "replicate",
          doc.model,
          money(doc.amountUsd),
          doc.amountUsd === null ? "no" : "yes",
          doc.generationId,
          doc.projectId,
          doc.userId,
        ])
      ),
    };
  }

  if (kind === "model") {
    const rows = await expenses
      .aggregate<{ _id: string; platform: string; amountUsd: number; count: number; unpriced: number }>([
        { $match: match },
        {
          $group: {
            _id: "$model",
            // Older entries have no provider: Replicate's
            platform: { $first: { $ifNull: ["$provider", "replicate"] } },
            amountUsd: { $sum: { $ifNull: ["$amountUsd", 0] } },
            count: { $sum: 1 },
            unpriced: { $sum: { $cond: [{ $eq: ["$amountUsd", null] }, 1, 0] } },
          },
        },
        { $sort: { amountUsd: -1, _id: 1 } },
      ])
      .toArray();

    return {
      truncated: false,
      csv: toCsv(
        ["model", "platform", "amount_usd", "runs", "unpriced_runs"],
        rows.map((row) => [row._id, row.platform, money(row.amountUsd), row.count, row.unpriced])
      ),
    };
  }

  const idField = kind === "project" ? "projectId" : "userId";
  const nameField = kind === "project" ? "projectName" : "userName";
  const groups = readGroups(
    await expenses.aggregate([{ $match: match }, ...groupStages(idField, nameField)]).toArray()
  );
  const ids = groups.map((group) => group.id);
  const names = await currentNames(kind === "project" ? ids : [], kind === "user" ? ids : []);
  const renamed = kind === "project" ? names.projects : names.users;

  return {
    truncated: false,
    csv: toCsv(
      [kind, "amount_usd", "runs", "unpriced_runs", `${kind}_id`],
      groups.map((group) => [
        renamed.get(group.id) ?? group.name,
        money(group.amountUsd),
        group.count,
        group.unpriced,
        group.id,
      ])
    ),
  };
}

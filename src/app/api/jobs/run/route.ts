import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import type { Database } from "@/lib/database.types";
import { serverEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { runReadReceipt } from "@/lib/receipts/job";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/jobs/run. Called every minute by the database tick (app.tick)
 * when work that touches the outside world is due. It claims jobs, runs
 * each one and records how it ended. Delivery is "at least once".
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Job = Database["public"]["Tables"]["jobs"]["Row"];
type JobHandler = (job: Job) => Promise<void>;

/** One handler per job kind. Features add theirs here (notices in feature 9). */
const handlers: Record<string, JobHandler> = {
  // Reads a receipt picture with the Claude API (spec 0008, child 4).
  read_receipt: runReadReceipt,
};

/** Compares in constant time, so the reply time tells an attacker nothing. */
function secretMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ")
    ? header.slice("Bearer ".length)
    : "";

  if (!secretMatches(given, serverEnv().JOBS_SECRET)) {
    logger.warn("jobs.run.refused");
    return NextResponse.json({ error: "not_allowed" }, { status: 401 });
  }

  const supabase = createSupabaseAdminClient().schema("api");
  const { data: jobs, error } = await supabase.rpc("system_claim_jobs", {
    max_jobs: 20,
  });

  if (error) {
    logger.error("jobs.claim.failed", {
      code: error.code,
      message: error.message,
    });
    return NextResponse.json({ error: "claim_failed" }, { status: 500 });
  }

  let done = 0;
  let failed = 0;

  for (const job of jobs ?? []) {
    let problem: string | null = null;
    try {
      const handler = handlers[job.kind];
      if (!handler) {
        throw new Error("unknown_job_kind");
      }
      await handler(job);
    } catch (caught) {
      problem = caught instanceof Error ? caught.message : "unknown_error";
    }

    const { error: finishError } = await supabase.rpc("system_finish_job", {
      job_id: job.id,
      ok: problem === null,
      error: problem ?? undefined,
    });

    if (finishError) {
      // The lease will pass and the job becomes due again.
      logger.error("jobs.finish.failed", {
        job_id: job.id,
        kind: job.kind,
        message: finishError.message,
      });
    }
    if (problem === null) {
      done += 1;
    } else {
      failed += 1;
      logger.warn("jobs.job.failed", {
        job_id: job.id,
        kind: job.kind,
        tries: job.tries,
        message: problem,
      });
    }
  }

  logger.info("jobs.run.finished", {
    claimed: jobs?.length ?? 0,
    done,
    failed,
  });
  return NextResponse.json({ claimed: jobs?.length ?? 0, done, failed });
}

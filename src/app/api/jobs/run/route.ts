import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import type { Database } from "@/lib/database.types";
import { serverEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { runSendNotice } from "@/lib/notify/job";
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

/** One handler per job kind. Features add theirs here. */
const handlers: Record<string, JobHandler> = {
  // Reads a receipt picture with the Claude API (spec 0008, child 4).
  read_receipt: runReadReceipt,
  // Sends one notice by WhatsApp (spec 0009).
  send_notice: runSendNotice,
};

/**
 * Jobs claimed per call, and how many run at once. A burst (a cancel, or the
 * 08:00 release of held notices) finishes well inside the 5 minute lease.
 */
const CLAIM_SIZE = 25;
const AT_ONCE = 5;

type Outcome = { readonly job: Job; readonly problem: string | undefined };

/** Runs one job and says how it ended. Never throws. */
async function runOne(job: Job): Promise<Outcome> {
  try {
    const handler = handlers[job.kind];
    if (!handler) {
      throw new Error("unknown_job_kind");
    }
    await handler(job);
    return { job, problem: undefined };
  } catch (caught) {
    return {
      job,
      problem: caught instanceof Error ? caught.message : "unknown_error",
    };
  }
}

/** Runs the jobs at most AT_ONCE at a time, in order of claim. */
async function runAll(jobs: readonly Job[]): Promise<readonly Outcome[]> {
  const batches = Array.from(
    { length: Math.ceil(jobs.length / AT_ONCE) },
    (_, index) => jobs.slice(index * AT_ONCE, (index + 1) * AT_ONCE),
  );
  return batches.reduce<Promise<readonly Outcome[]>>(
    async (done, batch) => [
      ...(await done),
      ...(await Promise.all(batch.map(runOne))),
    ],
    Promise.resolve([]),
  );
}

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
    max_jobs: CLAIM_SIZE,
  });

  if (error) {
    logger.error("jobs.claim.failed", {
      code: error.code,
      message: error.message,
    });
    return NextResponse.json({ error: "claim_failed" }, { status: 500 });
  }

  const outcomes = await runAll(jobs ?? []);

  for (const { job, problem } of outcomes) {
    const { error: finishError } = await supabase.rpc("system_finish_job", {
      job_id: job.id,
      ok: problem === undefined,
      error: problem,
    });

    if (finishError) {
      // The lease will pass and the job becomes due again.
      logger.error("jobs.finish.failed", {
        job_id: job.id,
        kind: job.kind,
        message: finishError.message,
      });
    }
    if (problem !== undefined) {
      logger.warn("jobs.job.failed", {
        job_id: job.id,
        kind: job.kind,
        tries: job.tries,
        message: problem,
      });
    }
  }

  const failed = outcomes.filter(({ problem }) => problem !== undefined).length;
  const done = outcomes.length - failed;

  logger.info("jobs.run.finished", {
    claimed: jobs?.length ?? 0,
    done,
    failed,
  });
  return NextResponse.json({ claimed: jobs?.length ?? 0, done, failed });
}

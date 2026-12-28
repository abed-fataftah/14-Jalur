import { afterAll, describe, expect, it } from "vitest";
import { personClient, systemClient, visitorClient } from "./clients";

const system = systemClient();
const createdJobIds: string[] = [];

afterAll(async () => {
  if (createdJobIds.length > 0) {
    await system.from("jobs").delete().in("id", createdJobIds);
  }
});

describe("access", () => {
  it("a visitor cannot read a table", async () => {
    const { data, error } = await visitorClient()
      .from("jobs")
      .select("id")
      .limit(1);
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });

  it("a visitor cannot run a system action", async () => {
    const { error } = await visitorClient()
      .schema("api")
      .rpc("system_claim_jobs", { max_jobs: 1 });
    expect(error).not.toBeNull();
  });

  it("a signed in person cannot read a table or run a system action", async () => {
    const person = await personClient();

    const read = await person.from("jobs").select("id").limit(1);
    expect(read.data).toBeNull();
    expect(read.error).not.toBeNull();

    const run = await person
      .schema("api")
      .rpc("system_claim_jobs", { max_jobs: 1 });
    expect(run.error).not.toBeNull();
  });
});

// Claims take the oldest due jobs first. Other suites leave due send_notice
// jobs behind, so these jobs are made the oldest to be in the claimed batch.
const OLDEST_DUE = "2000-01-01T00:00:00Z";

describe("jobs queue", () => {
  it("hands a due job to one claimer only, then records how it ended", async () => {
    const kind = `test_${crypto.randomUUID()}`;
    const inserted = await system
      .from("jobs")
      .insert({ kind, runner: "app", due_at: OLDEST_DUE })
      .select("id")
      .single();
    expect(inserted.error).toBeNull();
    const jobId = inserted.data!.id;
    createdJobIds.push(jobId);

    const [first, second] = await Promise.all([
      system.schema("api").rpc("system_claim_jobs", { max_jobs: 100 }),
      system.schema("api").rpc("system_claim_jobs", { max_jobs: 100 }),
    ]);
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();

    const claims = [...(first.data ?? []), ...(second.data ?? [])].filter(
      (job) => job.id === jobId,
    );
    expect(claims).toHaveLength(1);
    expect(claims[0].status).toBe("running");
    expect(claims[0].tries).toBe(1);
    expect(claims[0].lease_until).not.toBeNull();

    const finished = await system
      .schema("api")
      .rpc("system_finish_job", { job_id: jobId, ok: true });
    expect(finished.error).toBeNull();
    expect(finished.data).toBe("done");

    const again = await system
      .schema("api")
      .rpc("system_finish_job", { job_id: jobId, ok: true });
    expect(again.error?.message).toBe("job_not_running");
  });

  it("makes a failed try due again", async () => {
    const kind = `test_${crypto.randomUUID()}`;
    const inserted = await system
      .from("jobs")
      .insert({ kind, runner: "app", due_at: OLDEST_DUE })
      .select("id")
      .single();
    const jobId = inserted.data!.id;
    createdJobIds.push(jobId);

    await system.schema("api").rpc("system_claim_jobs", { max_jobs: 100 });
    const finished = await system
      .schema("api")
      .rpc("system_finish_job", { job_id: jobId, ok: false, error: "boom" });
    expect(finished.data).toBe("due");

    const row = await system
      .from("jobs")
      .select("status, tries, last_error")
      .eq("id", jobId)
      .single();
    expect(row.data).toEqual({ status: "due", tries: 1, last_error: "boom" });
  });
});

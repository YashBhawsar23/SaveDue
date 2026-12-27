/**
 * Verifies that a requested deployment commit SHA has a completed, successful
 * run of `.github/workflows/ci.yml` on `main` (handling pagination and reruns),
 * including successful completion of the exact required CI verification job.
 *
 * Pure, testable helper invoked by `.github/workflows/deploy-approval.yml` so
 * deployment-gate logic never matches unrelated workflows, its own check run,
 * or a run where the required CI job was skipped or missing.
 */

export const REQUIRED_CI_WORKFLOW_PATH = ".github/workflows/ci.yml";
export const REQUIRED_CI_JOB_NAME = "Format, Lint, Typecheck, Unit, PostgreSQL Integration & Build";

/**
 * Validates the GitHub Actions workflow execution context and selects the
 * authoritative CI run for `deploySha`.
 *
 * @param {object} params
 * @param {string} params.deploySha - Exact 40-char hex commit SHA being verified.
 * @param {string} params.eventName - Triggering workflow event (`workflow_dispatch`).
 * @param {string} params.executionRef - Triggering workflow ref (`refs/heads/main`).
 * @param {Array<object>} params.workflowRuns - Paginated list of runs from GitHub Actions API.
 * @param {(runId: number) => Promise<Array<object>>} params.listJobsForRun - Paginated job fetcher.
 * @returns {Promise<{ ok: true; runId: number; runNumber: number; runAttempt: number; jobCount: number; requiredJobName: string } | { ok: false; reason: string }>}
 */
export async function verifyApprovedCiRun({
  deploySha,
  eventName,
  executionRef,
  workflowRuns,
  listJobsForRun,
}) {
  if (typeof deploySha !== "string" || !/^[0-9a-f]{40}$/i.test(deploySha)) {
    return { ok: false, reason: "Invalid deploySha: expected exact 40-character commit SHA." };
  }
  const normalizedSha = deploySha.toLowerCase();

  if (eventName !== "workflow_dispatch") {
    return {
      ok: false,
      reason: `Untrusted trigger event "${eventName}": deployment approval must run via workflow_dispatch.`,
    };
  }
  if (executionRef !== "refs/heads/main") {
    return {
      ok: false,
      reason: `Untrusted execution ref "${executionRef}": deployment approval must execute from refs/heads/main.`,
    };
  }

  // Strictly match ONLY `.github/workflows/ci.yml` runs on `main` for the exact SHA.
  // Never accept PR runs, unrelated workflows, or the deploy-approval workflow itself.
  const matchingRuns = (Array.isArray(workflowRuns) ? workflowRuns : []).filter((run) => {
    if (!run || typeof run !== "object") return false;
    const runPath = typeof run.path === "string" ? run.path : "";
    const headSha = typeof run.head_sha === "string" ? run.head_sha.toLowerCase() : "";
    const headBranch = typeof run.head_branch === "string" ? run.head_branch : "";
    const event = typeof run.event === "string" ? run.event : "";
    return (
      runPath === REQUIRED_CI_WORKFLOW_PATH &&
      headSha === normalizedSha &&
      headBranch === "main" &&
      (event === "push" || event === "workflow_dispatch")
    );
  });

  if (matchingRuns.length === 0) {
    return {
      ok: false,
      reason: `No ${REQUIRED_CI_WORKFLOW_PATH} run found on main for exact commit ${normalizedSha}.`,
    };
  }

  // Pick the latest run (highest run_number, then highest run_attempt) to handle reruns accurately.
  matchingRuns.sort((a, b) => {
    const numDiff = (Number(b.run_number) || 0) - (Number(a.run_number) || 0);
    if (numDiff !== 0) return numDiff;
    return (Number(b.run_attempt) || 0) - (Number(a.run_attempt) || 0);
  });
  const latest = matchingRuns[0];

  if (latest.status !== "completed") {
    return {
      ok: false,
      reason: `Latest CI run #${latest.run_number} (attempt ${latest.run_attempt ?? 1}) is not completed (status=${latest.status}).`,
    };
  }
  if (latest.conclusion !== "success") {
    return {
      ok: false,
      reason: `Latest CI run #${latest.run_number} (attempt ${latest.run_attempt ?? 1}) did not succeed (conclusion=${latest.conclusion}).`,
    };
  }

  const jobs = await listJobsForRun(latest.id);
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return {
      ok: false,
      reason: `Latest CI run #${latest.run_number} returned zero jobs; refusing unverified commit.`,
    };
  }

  // Explicitly require the actual CI verification job to exist and conclude with "success".
  // Reject skipped, missing, or non-successful matches even when the workflow conclusion is "success".
  const requiredJobs = jobs.filter(
    (j) => j && typeof j === "object" && j.name === REQUIRED_CI_JOB_NAME,
  );
  if (requiredJobs.length === 0) {
    return {
      ok: false,
      reason: `Latest CI run #${latest.run_number} is missing required job "${REQUIRED_CI_JOB_NAME}".`,
    };
  }
  const badRequiredJobs = requiredJobs.filter(
    (j) => j.status !== "completed" || j.conclusion !== "success",
  );
  if (badRequiredJobs.length > 0) {
    const summary = badRequiredJobs
      .map((j) => `${j.name} (${j.status}/${j.conclusion})`)
      .join(", ");
    return {
      ok: false,
      reason: `Latest CI run #${latest.run_number} required job did not succeed: ${summary}.`,
    };
  }

  const badJobs = jobs.filter(
    (j) =>
      !j ||
      typeof j !== "object" ||
      j.status !== "completed" ||
      (j.conclusion !== "success" && j.conclusion !== "skipped"),
  );
  if (badJobs.length > 0) {
    const summary = badJobs
      .map((j) => `${j?.name ?? "unknown"} (${j?.status}/${j?.conclusion})`)
      .join(", ");
    return {
      ok: false,
      reason: `Latest CI run #${latest.run_number} has non-passing jobs: ${summary}.`,
    };
  }

  return {
    ok: true,
    runId: latest.id,
    runNumber: latest.run_number,
    runAttempt: latest.run_attempt ?? 1,
    jobCount: jobs.length,
    requiredJobName: REQUIRED_CI_JOB_NAME,
  };
}

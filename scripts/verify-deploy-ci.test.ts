import { describe, expect, it, vi } from "vitest";
import {
  REQUIRED_CI_JOB_NAME,
  REQUIRED_CI_WORKFLOW_PATH,
  verifyApprovedCiRun,
} from "./verify-deploy-ci.mjs";

const SHA = "3ea9a07e6aeb82d64b9ac57e926fd837a2459084";
const OTHER_SHA = "1111111111111111111111111111111111111111";

function baseRun(overrides = {}) {
  return {
    id: 1001,
    run_number: 42,
    run_attempt: 1,
    path: REQUIRED_CI_WORKFLOW_PATH,
    head_sha: SHA,
    head_branch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
    ...overrides,
  };
}

describe("FIX-S19R2-01 — verifyApprovedCiRun deployment gate", () => {
  it("accepts a completed successful ci.yml run on main for exact SHA and ignores deploy-approval's own run", async () => {
    const res = await verifyApprovedCiRun({
      deploySha: SHA,
      eventName: "workflow_dispatch",
      executionRef: "refs/heads/main",
      workflowRuns: [
        baseRun({
          id: 9999,
          path: ".github/workflows/deploy-approval.yml",
          status: "in_progress",
          conclusion: null,
        }),
        baseRun({ id: 1001 }),
      ],
      listJobsForRun: vi.fn().mockResolvedValue([
        {
          name: REQUIRED_CI_JOB_NAME,
          status: "completed",
          conclusion: "success",
        },
      ]),
    });
    expect(res).toEqual({
      ok: true,
      runId: 1001,
      runNumber: 42,
      runAttempt: 1,
      jobCount: 1,
      requiredJobName: REQUIRED_CI_JOB_NAME,
    });
  });

  it("rejects failed CI, pending CI, cancelled CI, and latest failed rerun over older success", async () => {
    expect(
      (
        await verifyApprovedCiRun({
          deploySha: SHA,
          eventName: "workflow_dispatch",
          executionRef: "refs/heads/main",
          workflowRuns: [baseRun({ conclusion: "failure" })],
          listJobsForRun: vi.fn(),
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await verifyApprovedCiRun({
          deploySha: SHA,
          eventName: "workflow_dispatch",
          executionRef: "refs/heads/main",
          workflowRuns: [baseRun({ status: "in_progress", conclusion: null })],
          listJobsForRun: vi.fn(),
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await verifyApprovedCiRun({
          deploySha: SHA,
          eventName: "workflow_dispatch",
          executionRef: "refs/heads/main",
          workflowRuns: [baseRun({ conclusion: "cancelled" })],
          listJobsForRun: vi.fn(),
        })
      ).ok,
    ).toBe(false);

    const rerunFail = await verifyApprovedCiRun({
      deploySha: SHA,
      eventName: "workflow_dispatch",
      executionRef: "refs/heads/main",
      workflowRuns: [
        baseRun({ id: 1001, run_number: 42, run_attempt: 1, conclusion: "success" }),
        baseRun({ id: 1002, run_number: 42, run_attempt: 2, conclusion: "failure" }),
      ],
      listJobsForRun: vi.fn(),
    });
    expect(rerunFail.ok).toBe(false);

    const rerunSuccess = await verifyApprovedCiRun({
      deploySha: SHA,
      eventName: "workflow_dispatch",
      executionRef: "refs/heads/main",
      workflowRuns: [
        baseRun({ id: 1001, run_number: 42, run_attempt: 1, conclusion: "failure" }),
        baseRun({ id: 1002, run_number: 42, run_attempt: 2, conclusion: "success" }),
      ],
      listJobsForRun: vi.fn().mockResolvedValue([
        {
          name: REQUIRED_CI_JOB_NAME,
          status: "completed",
          conclusion: "success",
        },
      ]),
    });
    expect(rerunSuccess).toEqual({
      ok: true,
      runId: 1002,
      runNumber: 42,
      runAttempt: 2,
      jobCount: 1,
      requiredJobName: REQUIRED_CI_JOB_NAME,
    });
  });

  it("rejects skipped or missing required CI job even when the overall workflow succeeded", async () => {
    const skippedRequired = await verifyApprovedCiRun({
      deploySha: SHA,
      eventName: "workflow_dispatch",
      executionRef: "refs/heads/main",
      workflowRuns: [baseRun()],
      listJobsForRun: vi.fn().mockResolvedValue([
        {
          name: REQUIRED_CI_JOB_NAME,
          status: "completed",
          conclusion: "skipped",
        },
      ]),
    });
    expect(skippedRequired.ok).toBe(false);
    if (!skippedRequired.ok) {
      expect(skippedRequired.reason).toContain("did not succeed");
    }

    const missingRequired = await verifyApprovedCiRun({
      deploySha: SHA,
      eventName: "workflow_dispatch",
      executionRef: "refs/heads/main",
      workflowRuns: [baseRun()],
      listJobsForRun: vi.fn().mockResolvedValue([
        {
          name: "Unrelated helper job",
          status: "completed",
          conclusion: "success",
        },
      ]),
    });
    expect(missingRequired.ok).toBe(false);
    if (!missingRequired.ok) {
      expect(missingRequired.reason).toContain("missing required job");
    }

    const mixedSkippedDuplicate = await verifyApprovedCiRun({
      deploySha: SHA,
      eventName: "workflow_dispatch",
      executionRef: "refs/heads/main",
      workflowRuns: [baseRun()],
      listJobsForRun: vi.fn().mockResolvedValue([
        { name: REQUIRED_CI_JOB_NAME, status: "completed", conclusion: "success" },
        { name: REQUIRED_CI_JOB_NAME, status: "completed", conclusion: "skipped" },
      ]),
    });
    expect(mixedSkippedDuplicate.ok).toBe(false);
  });

  it("rejects unrelated successful workflows, wrong commit SHA, PR branch runs, and untrusted trigger context", async () => {
    expect(
      (
        await verifyApprovedCiRun({
          deploySha: SHA,
          eventName: "workflow_dispatch",
          executionRef: "refs/heads/main",
          workflowRuns: [baseRun({ path: ".github/workflows/unrelated.yml" })],
          listJobsForRun: vi.fn(),
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await verifyApprovedCiRun({
          deploySha: SHA,
          eventName: "workflow_dispatch",
          executionRef: "refs/heads/main",
          workflowRuns: [baseRun({ head_sha: OTHER_SHA })],
          listJobsForRun: vi.fn(),
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await verifyApprovedCiRun({
          deploySha: SHA,
          eventName: "workflow_dispatch",
          executionRef: "refs/heads/main",
          workflowRuns: [baseRun({ head_branch: "feature-testing" })],
          listJobsForRun: vi.fn(),
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await verifyApprovedCiRun({
          deploySha: SHA,
          eventName: "workflow_dispatch",
          executionRef: "refs/heads/feature-testing",
          workflowRuns: [baseRun()],
          listJobsForRun: vi.fn(),
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await verifyApprovedCiRun({
          deploySha: SHA,
          eventName: "push",
          executionRef: "refs/heads/main",
          workflowRuns: [baseRun()],
          listJobsForRun: vi.fn(),
        })
      ).ok,
    ).toBe(false);
  });
});

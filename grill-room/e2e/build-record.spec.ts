import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { callAction, createSessionWithRound, submitOpenRound } from "./support";

/** The output page of a session broken into tickets, with ticket 1's build record open. */
async function openBuildRecord(
  page: Page,
  request: APIRequestContext,
  title: string,
) {
  const sessionId = await createSessionWithRound(request, {
    title,
    scenario: "canned-interview",
  });
  // The scenario expects one loose end, answered after the interviewer is done.
  const { decisionIds } = await submitOpenRound(request, sessionId, [
    { answerKind: "accepted-recommendation" },
    { answerKind: "unknown" },
  ]);
  await callAction(request, "answer-decision", {
    decisionId: decisionIds[1],
    answer: "On disk.",
  });
  await callAction(request, "confirm-session", { sessionId });
  await callAction(request, "synthesize-spec", { sessionId });
  await callAction(request, "break-into-tickets", { sessionId });
  await callAction(request, "set-build-record", {
    sessionId,
    ticketNumber: 1,
    model: "sonnet",
    firstAttemptPassed: false,
    escalated: true,
    promptMissing: "The file boundaries.",
    notes: "First notes.",
    ticketStatus: "in-progress",
  });

  await page.goto(`/sessions/${sessionId}/output`);
  await page.getByTestId("build-record-trigger-1").click();
  const form = {
    model: page.getByLabel("Model", { exact: true }),
    status: page.getByLabel("Ticket status"),
    passed: page.getByLabel("First attempt passed"),
    escalated: page.getByLabel("Escalated to a stronger model"),
    promptMissing: page.getByLabel("What the delegation prompt was missing"),
    notes: page.getByLabel("Notes"),
  };
  await expect(form.model).toHaveValue("sonnet");
  return { sessionId, form };
}

test("a record changed from outside fills every field, and the panel stays open", async ({
  page,
  request,
}) => {
  const { sessionId, form } = await openBuildRecord(
    page,
    request,
    "Build record changed outside",
  );
  await expect(form.status).toHaveText("In progress");
  await expect(form.passed).not.toBeChecked();
  await expect(form.escalated).toBeChecked();
  await expect(form.promptMissing).toHaveValue("The file boundaries.");
  await expect(form.notes).toHaveValue("First notes.");

  // The ticket status stays as it is, so the record alone has to fill the form.
  const outside = {
    sessionId,
    ticketNumber: 1,
    model: "opus",
    firstAttemptPassed: true,
    escalated: false,
    promptMissing: "The verify command.",
    notes: "Second notes.",
  };
  await callAction(request, "set-build-record", outside);

  // The closed row names the stored model too: the page has read the change.
  const trigger = page.getByTestId("build-record-trigger-1");
  await expect(trigger).toContainText("opus");
  await expect(form.model).toBeVisible();
  await expect(form.model).toHaveValue("opus");
  await expect(form.status).toHaveText("In progress");
  await expect(form.passed).toBeChecked();
  await expect(form.escalated).not.toBeChecked();
  await expect(form.promptMissing).toHaveValue("The verify command.");
  await expect(form.notes).toHaveValue("Second notes.");

  await callAction(request, "set-build-record", {
    ...outside,
    ticketStatus: "done",
  });
  await expect(trigger).toContainText("Done");
  await expect(form.status).toHaveText("Done");
  await expect(form.model).toBeVisible();
});

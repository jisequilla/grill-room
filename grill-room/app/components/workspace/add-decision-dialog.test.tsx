import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AddDecisionDialog } from "@/components/workspace/add-decision-dialog";

vi.mock("@agent-native/core/client/hooks", () => ({
  useActionMutation: () => ({ mutate: vi.fn(), isPending: false }),
  actionErrorMessage: () => null,
}));
vi.mock("@agent-native/core/client/i18n", () => ({
  useT: () => (key: string) => key,
}));
// The real dialog renders in a portal, which a static render leaves out.
vi.mock("@/components/ui/dialog", () => {
  const Plain = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    Dialog: Plain,
    DialogContent: Plain,
    DialogDescription: Plain,
    DialogFooter: Plain,
    DialogHeader: Plain,
    DialogTitle: Plain,
    DialogTrigger: Plain,
  };
});

function fields(initial?: { title: string; body: string }) {
  const html = renderToStaticMarkup(
    <AddDecisionDialog
      sessionId="session-1"
      open
      onOpenChange={() => {}}
      initial={initial}
    />,
  );
  return {
    title: /<input[^>]* value="([^"]*)"/.exec(html)?.[1],
    body: /<textarea[^>]*>([^<]*)<\/textarea>/.exec(html)?.[1],
  };
}

describe("AddDecisionDialog, mounted already open", () => {
  it("holds the title and body it starts from", () => {
    expect(
      fields({ title: "Who backs up the data?", body: "A nightly copy." }),
    ).toEqual({ title: "Who backs up the data?", body: "A nightly copy." });
  });

  it("is empty without them", () => {
    expect(fields()).toEqual({ title: "", body: "" });
  });
});

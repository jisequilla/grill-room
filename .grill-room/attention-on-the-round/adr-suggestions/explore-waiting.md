# What the owner can do while an exploration runs

Suggested by Grill Room from the session "Attention on the round card". Copy it into the repo's own ADR folder, in its own convention and numbering, then set its status there. This file is a working file: it is deleted with the rest of this folder.

- **Status:** Proposed
- **Decision key:** `explore-waiting`

## Context

Today the interviewer does one job at a time in a session: while it works, nothing else can be sent to it. An exploration is such a job and takes a while.

What can the owner do in the meantime?

## Decision

Exploring means digging deeper into that one question, so the conversation in the side panel is where the focus goes and the round waits for it. The owner can still mark other cards as answered meanwhile, but submitting the round waits until the exploration is done.

## Alternatives

- Keep answering other cards; submitting waits: The owner fills in other cards while the exploration runs, and only the round's submit button waits until it finishes. Only one exploration runs at a time, so a second one has to wait for the first.
- Everything waits until it finishes: The simplest and safest to build, with no way for two things to collide. The owner stares at a spinner each time they explore, which discourages using it.
- Explorations run alongside everything else: The owner can explore several cards at once and submit whenever they like. It is the most work to build and opens awkward cases, such as submitting a round while an exploration of one of its cards is still running.

## Consequences

The one-job-at-a-time rule per session stays, and exploring becomes one more job under it. Running several explorations at once, or submitting during one, is ruled out unless that rule is redesigned later.

## Tickets

- [08 Exploration lifecycle: open, converse, done, and the submit block](../issues/08-exploration-lifecycle-server.md)
- [10 Explore button, side panel and the open-exploration marker](../issues/10-explore-side-panel-ui.md)

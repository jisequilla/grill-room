# Typed results

A `throw` does not appear in a signature. A typed result does, so a caller can see what can go wrong. The choice and its alternatives are in [ADR 3](../adr/0003-plain-typed-results-no-effect.md), and the evidence is in the [Effect spike](../spikes/effect-v4.md).

## When

- New code that can fail in ways a caller must tell apart returns a typed result.
- Existing code changes when it is rewritten for another reason. There is no mass conversion.

A `throw` stays right in two places:

- A bug or a broken assumption that no caller can act on.
- The edge of an action, where `fail(…)` sets the response.

## Shape

There is one failure type, with a union in `code`. It is not one object type per code: with one type per code, the `satisfies never` line below does not compile.

```ts
export type Failure = { code: "rate-limited" | "timed-out"; message: string };
export type Result<T> = { ok: true; value: T } | { ok: false; failure: Failure };

export function parseReply(reply: { status: number; text: string }): Result<string> {
  if (reply.status === 429) {
    return { ok: false, failure: { code: "rate-limited", message: "Too many calls." } };
  }
  if (reply.status === 408) {
    return { ok: false, failure: { code: "timed-out", message: "No reply in time." } };
  }
  if (reply.status !== 200) {
    // No caller can act on this one, so it throws.
    throw new Error(`Unexpected status ${reply.status}`);
  }
  return { ok: true, value: reply.text };
}
```

## Every code handled

A `switch` over the code ends with `default: return failure.code satisfies never;`, so a new code is a compile error that names it.

```ts
export function describeReply(reply: { status: number; text: string }): string {
  const result = parseReply(reply);
  if (result.ok) return result.value;

  const { failure } = result;
  switch (failure.code) {
    case "rate-limited":
      return `Wait, then try again. ${failure.message}`;
    case "timed-out":
      return `Try again. ${failure.message}`;
    default: return failure.code satisfies never;
  }
}
```

## Nobody uses the success value

A write is the usual case: nothing leads the caller to look at the result. The function takes a required failure handler, `(failure: Failure) => void | Promise<void>`, and awaits it. Or it keeps throwing.

## Never dropped

A result is checked, returned or passed on. TypeScript and the linter do not report a dropped one, so the reviewer does.

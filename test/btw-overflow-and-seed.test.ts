import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSessionEvent, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  buildScopedBtwContextMessages,
  createBtwPromptResultTracker,
} from "../extensions/btw.ts";

function makeAssistantMessage(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    provider: "openai-codex",
    model: "gpt-6.3-astra",
    api: "openai-codex-responses",
    usage: {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 120,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

function makeUserEntry(id: string, parentId: string | null, text: string, ts = 1000): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp: new Date(ts).toISOString(),
    message: {
      role: "user",
      content: [{ type: "text", text }],
      timestamp: ts,
    },
  } as SessionEntry;
}

function makeAssistantEntry(
  id: string,
  parentId: string | null,
  content: AssistantMessage["content"],
  ts = 2000,
  stopReason: AssistantMessage["stopReason"] = "stop",
): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp: new Date(ts).toISOString(),
    message: makeAssistantMessage({ content, timestamp: ts, stopReason }),
  } as SessionEntry;
}

function makeToolResultEntry(
  id: string,
  parentId: string | null,
  toolCallId: string,
  toolName: string,
  text: string,
  ts = 2500,
): SessionEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp: new Date(ts).toISOString(),
    message: {
      role: "toolResult",
      toolCallId,
      toolName,
      content: [{ type: "text", text }],
      isError: false,
      timestamp: ts,
    },
  } as SessionEntry;
}

function makeAgyCompactionEntry(
  id: string,
  parentId: string | null,
  summary: string | undefined,
  ts = 3000,
): SessionEntry {
  return {
    type: "custom",
    id,
    parentId,
    timestamp: new Date(ts).toISOString(),
    customType: "pi-agy-compaction",
    data: {
      version: 1,
      beforeTokens: 200_000,
      ...(summary !== undefined ? { summary } : {}),
      detectedAt: new Date(ts).toISOString(),
    },
  } as SessionEntry;
}

test("createBtwPromptResultTracker: captures normal successful assistant response", () => {
  const tracker = createBtwPromptResultTracker();
  const msg = makeAssistantMessage({ content: [{ type: "text", text: "Valid answer" }] });

  tracker.onEvent({ type: "message_end", message: msg } as AgentSessionEvent);
  tracker.onEvent({ type: "turn_end", message: msg, toolResults: [] } as AgentSessionEvent);

  const result = tracker.resolve();
  assert.equal(result.aborted, false);
  assert.equal(result.errorMessage, undefined);
  assert.equal(result.response, msg);
});

test("createBtwPromptResultTracker: surfaces overflow + failed compaction instead of succeeding silently", () => {
  const tracker = createBtwPromptResultTracker();
  const failedMsg = makeAssistantMessage({
    content: [],
    stopReason: "error",
    errorMessage: "Context length exceeded",
  });

  tracker.onEvent({ type: "message_end", message: failedMsg } as AgentSessionEvent);
  tracker.onEvent({ type: "turn_end", message: failedMsg, toolResults: [] } as AgentSessionEvent);
  tracker.onEvent({
    type: "compaction_end",
    reason: "overflow",
    result: undefined,
    aborted: false,
    willRetry: false,
    errorMessage: "Context overflow recovery failed after compaction error",
  } as AgentSessionEvent);

  const result = tracker.resolve();
  assert.equal(result.aborted, false);
  assert.ok(result.errorMessage);
  assert.match(result.errorMessage, /Context length exceeded/);
  assert.match(result.errorMessage, /Context overflow recovery failed/);
});

test("createBtwPromptResultTracker: clears earlier overflow error when compaction retry succeeds", () => {
  const tracker = createBtwPromptResultTracker();
  const failedMsg = makeAssistantMessage({
    content: [],
    stopReason: "error",
    errorMessage: "Context length exceeded",
  });
  const retryMsg = makeAssistantMessage({
    content: [{ type: "text", text: "Recovered answer" }],
    stopReason: "stop",
  });

  tracker.onEvent({ type: "turn_end", message: failedMsg, toolResults: [] } as AgentSessionEvent);
  tracker.onEvent({
    type: "compaction_end",
    reason: "overflow",
    result: { summary: "compacted", firstKeptEntryId: "a1", tokensBefore: 250_000 },
    aborted: false,
    willRetry: true,
  } as AgentSessionEvent);
  tracker.onEvent({ type: "message_end", message: retryMsg } as AgentSessionEvent);
  tracker.onEvent({ type: "turn_end", message: retryMsg, toolResults: [] } as AgentSessionEvent);

  const result = tracker.resolve();
  assert.equal(result.aborted, false);
  assert.equal(result.errorMessage, undefined);
  assert.equal(result.response, retryMsg);
});

test("createBtwPromptResultTracker: treats aborted overflow compaction as aborted", () => {
  const tracker = createBtwPromptResultTracker();
  const failedMsg = makeAssistantMessage({
    content: [],
    stopReason: "error",
    errorMessage: "Context length exceeded",
  });

  tracker.onEvent({ type: "turn_end", message: failedMsg, toolResults: [] } as AgentSessionEvent);
  tracker.onEvent({
    type: "compaction_end",
    reason: "overflow",
    result: undefined,
    aborted: true,
    willRetry: false,
  } as AgentSessionEvent);

  const result = tracker.resolve();
  assert.equal(result.aborted, true);
});

test("createBtwPromptResultTracker: ignores failed post-success threshold compaction", () => {
  const tracker = createBtwPromptResultTracker();
  const validMsg = makeAssistantMessage({
    content: [{ type: "text", text: "Done!" }],
    stopReason: "stop",
  });

  tracker.onEvent({ type: "turn_end", message: validMsg, toolResults: [] } as AgentSessionEvent);
  tracker.onEvent({
    type: "compaction_end",
    reason: "threshold",
    result: undefined,
    aborted: false,
    willRetry: false,
    errorMessage: "Background compaction failed",
  } as AgentSessionEvent);

  const result = tracker.resolve();
  assert.equal(result.aborted, false);
  assert.equal(result.errorMessage, undefined);
  assert.equal(result.response, validMsg);
});

test("createBtwPromptResultTracker: deduplicates identical retry error and handles zero-event prompt", () => {
  const retryTracker = createBtwPromptResultTracker();
  const failedMsg = makeAssistantMessage({
    content: [],
    stopReason: "error",
    errorMessage: "429 Too Many Requests",
  });
  retryTracker.onEvent({ type: "turn_end", message: failedMsg, toolResults: [] } as AgentSessionEvent);
  retryTracker.onEvent({
    type: "auto_retry_end",
    success: false,
    attempt: 3,
    finalError: "429 Too Many Requests",
  } as AgentSessionEvent);
  assert.equal(retryTracker.resolve().errorMessage, "429 Too Many Requests");

  const emptyTracker = createBtwPromptResultTracker();
  const emptyResult = emptyTracker.resolve();
  assert.equal(emptyResult.response, null);
  assert.equal(emptyResult.aborted, false);
  assert.equal(emptyResult.errorMessage, "BTW request finished without a response.");
});

test("buildScopedBtwContextMessages: scopes long history to latest pi-agy-compaction summary and keeps post-checkpoint turn", () => {
  const entries: SessionEntry[] = [
    makeUserEntry("u1", null, "Very old question 1", 1000),
    makeAssistantEntry("a1", "u1", [{ type: "text", text: "Very old answer 1" }], 1100),
    makeUserEntry("u2", "a1", "Triggering request right before checkpoint", 2000),
    makeAgyCompactionEntry("c1", "u2", "<summary>\n## Summary\nRecent task state.\n</summary>", 3000),
    makeAssistantEntry(
      "a2",
      "c1",
      [{ type: "toolCall", id: "call-after-1", name: "read", arguments: { path: "README.md" } }],
      3100,
      "toolUse",
    ),
    makeToolResultEntry("tr2", "a2", "call-after-1", "read", "file contents", 3200),
    {
      type: "custom_message",
      id: "btw1",
      parentId: "tr2",
      timestamp: new Date(3250).toISOString(),
      customType: "btw-note",
      content: "visible btw note should be filtered",
      display: true,
    } as SessionEntry,
    makeAssistantEntry("a3", "btw1", [{ type: "text", text: "Finished the task." }], 3300, "stop"),
  ];

  const messages = buildScopedBtwContextMessages(entries, "a3");
  assert.equal(messages.length, 4);
  assert.equal(messages[0]?.role, "user");
  const summaryText = (messages[0] as { content: Array<{ text: string }> }).content[0]?.text ?? "";
  assert.match(summaryText, /<summary>\n## Summary\nRecent task state\.\n<\/summary>/);
  assert.doesNotMatch(summaryText, /<summary>[\s\S]*<summary>/);
  assert.doesNotMatch(summaryText, /Very old question 1/);
  assert.equal(messages[1]?.role, "assistant");
  assert.equal(messages[2]?.role, "toolResult");
  assert.equal(messages[3]?.role, "assistant");
});

test("buildScopedBtwContextMessages: drops orphaned toolResult whose toolCall happened before checkpoint", () => {
  const entries: SessionEntry[] = [
    makeUserEntry("u1", null, "Old turn", 1000),
    makeAssistantEntry(
      "a1",
      "u1",
      [{ type: "toolCall", id: "call-before", name: "bash", arguments: { command: "ls" } }],
      1100,
      "toolUse",
    ),
    makeAgyCompactionEntry("c1", "a1", "Compacted before toolResult landed", 2000),
    makeToolResultEntry("tr-orphan", "c1", "call-before", "bash", "orphan output", 2100),
    makeAssistantEntry(
      "a2",
      "tr-orphan",
      [{ type: "toolCall", id: "call-after", name: "read", arguments: { path: "a.ts" } }],
      2200,
      "toolUse",
    ),
    makeToolResultEntry("tr-valid", "a2", "call-after", "read", "valid output", 2300),
    makeAssistantEntry("a3", "tr-valid", [{ type: "text", text: "All good" }], 2400, "stop"),
  ];

  const messages = buildScopedBtwContextMessages(entries, "a3");
  assert.deepEqual(
    messages.map((m) => m.role),
    ["user", "assistant", "toolResult", "assistant"],
  );
  assert.equal((messages[2] as { toolCallId: string }).toolCallId, "call-after");
});

test("buildScopedBtwContextMessages: falls back to standard buildSessionContext when native compaction is newer or no summary exists", () => {
  const withNewerNativeCompaction: SessionEntry[] = [
    makeUserEntry("u1", null, "Old", 1000),
    makeAgyCompactionEntry("c1", "u1", "Older agy summary", 2000),
    makeUserEntry("u2", "c1", "Middle", 2500),
    {
      type: "compaction",
      id: "nc1",
      parentId: "u2",
      timestamp: new Date(3000).toISOString(),
      summary: "Newer Pi native summary",
      firstKeptEntryId: "u2",
      tokensBefore: 100_000,
    } as SessionEntry,
    makeAssistantEntry("a2", "nc1", [{ type: "text", text: "After native" }], 3500, "stop"),
  ];

  const nativeMessages = buildScopedBtwContextMessages(withNewerNativeCompaction, "a2");
  assert.equal((nativeMessages[0] as { role: string }).role, "compactionSummary");
  assert.equal((nativeMessages[0] as unknown as { summary: string }).summary, "Newer Pi native summary");

  const withoutSummary: SessionEntry[] = [
    makeUserEntry("u1", null, "Keep me", 1000),
    makeAgyCompactionEntry("c1", "u1", undefined, 2000),
    makeAssistantEntry("a1", "c1", [{ type: "text", text: "Reply" }], 2500, "stop"),
  ];
  const fallbackMessages = buildScopedBtwContextMessages(withoutSummary, "a1");
  assert.deepEqual(
    fallbackMessages.map((m) => m.role),
    ["user", "assistant"],
  );
});

test("buildScopedBtwContextMessages: ignores pi-agy-compaction on inactive sibling branches and handles compaction at leaf", () => {
  const branched: SessionEntry[] = [
    makeUserEntry("u1", null, "Root prompt", 1000),
    makeAgyCompactionEntry("c-other", "u1", "Other branch summary", 2000),
    makeAssistantEntry("a-active", "u1", [{ type: "text", text: "Active branch reply" }], 2500, "stop"),
  ];

  const activeMessages = buildScopedBtwContextMessages(branched, "a-active");
  assert.deepEqual(
    activeMessages.map((m) => m.role),
    ["user", "assistant"],
  );

  const leafCompaction: SessionEntry[] = [
    makeUserEntry("u1", null, "Old prompt", 1000),
    makeAgyCompactionEntry("c-leaf", "u1", "Leaf checkpoint summary", 2000),
  ];
  const leafMessages = buildScopedBtwContextMessages(leafCompaction, "c-leaf");
  assert.equal(leafMessages.length, 1);
  assert.equal(leafMessages[0]?.role, "user");
  assert.match(
    (leafMessages[0] as { content: Array<{ text: string }> }).content[0]?.text ?? "",
    /Leaf checkpoint summary/,
  );
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractLastUserText, lastUserText } from "../dist/src/harness.js";

describe("extractLastUserText", () => {
  it("supports OpenCode v2 { type: 'user', text } messages", () => {
    const messages = [{ id: "msg_1", type: "user", text: "  refactor src/routing.ts  " }];
    assert.equal(extractLastUserText(messages), "refactor src/routing.ts");
  });

  it("returns the latest user message in mixed v2 assistant/tool/system transcripts", () => {
    const messages = [
      { id: "msg_1", type: "user", text: "first question" },
      { id: "msg_2", type: "assistant", text: "first answer" },
      { id: "msg_3", type: "tool", name: "read", text: "ignored tool text" },
      { id: "msg_4", type: "system", text: "ignored system prompt" },
      { id: "msg_5", type: "user", text: "second question" },
      { id: "msg_6", type: "assistant", parts: [{ type: "text", text: "thinking..." }] },
      { id: "msg_7", type: "tool", status: "completed" },
    ];
    assert.equal(extractLastUserText(messages), "second question");
  });

  it("keeps full backward compatibility with v1 { role: 'user', parts } transcripts", () => {
    const messages = [
      { role: "user", parts: [{ type: "text", text: "old prompt" }] },
      { role: "assistant", parts: [{ type: "text", text: "ok" }] },
      {
        role: "user",
        parts: [
          { type: "text", text: "line one" },
          { type: "file", text: "skip non-text part" },
          { type: "text", text: "line two" },
        ],
      },
    ];
    assert.equal(extractLastUserText(messages), "line one\nline two");
  });

  it("supports v1 info.role / info.parts and v2 info.type / info.text shapes", () => {
    assert.equal(
      extractLastUserText([{ info: { role: "user", parts: [{ type: "text", text: "via info.parts" }] } }]),
      "via info.parts"
    );
    assert.equal(
      extractLastUserText([{ type: "message", info: { role: "user" }, parts: [{ type: "text", text: "wrapped v1" }] }]),
      "wrapped v1"
    );
    assert.equal(
      extractLastUserText([{ info: { type: "user", text: "via info.text" } }]),
      "via info.text"
    );
  });

  it("supports string and array content fields", () => {
    assert.equal(extractLastUserText([{ role: "user", content: "string content" }]), "string content");
    assert.equal(
      extractLastUserText([{ type: "user", content: [{ type: "text", text: "part 1" }, { type: "text", text: "part 2" }] }]),
      "part 1\npart 2"
    );
  });

  it("ignores non-arrays, null entries, and whitespace-only user messages", () => {
    assert.equal(extractLastUserText(null), undefined);
    assert.equal(extractLastUserText({}), undefined);
    assert.equal(
      extractLastUserText([
        null,
        { type: "user", text: "earlier valid" },
        { type: "user", text: "   \n\t  " },
      ]),
      "earlier valid"
    );
  });
});

describe("lastUserText", () => {
  it("unwraps OpenCode v2 { messages: [...] } transcript objects", async () => {
    const session = {
      async context() {
        return {
          messages: [
            { id: "u1", type: "user", text: "check git status" },
            { id: "a1", type: "assistant", text: "running..." },
          ],
        };
      },
    };
    assert.equal(await lastUserText(session, "ses_1"), "check git status");
  });

  it("supports { data: { messages: [...] } }, { data: [...] }, and raw arrays", async () => {
    const v1Data = { context: async () => ({ data: [{ role: "user", parts: [{ type: "text", text: "v1 data" }] }] }) };
    const nested = { context: async () => ({ data: { messages: [{ type: "user", text: "nested messages" }] } }) };
    const rawArr = { context: async () => [{ type: "user", text: "raw array" }] };

    assert.equal(await lastUserText(v1Data, "ses_1"), "v1 data");
    assert.equal(await lastUserText(nested, "ses_1"), "nested messages");
    assert.equal(await lastUserText(rawArr, "ses_1"), "raw array");
  });

  it("never throws when session.context rejects", async () => {
    const broken = {
      async context() {
        throw new Error("session unavailable");
      },
    };
    assert.equal(await lastUserText(broken, "ses_1"), undefined);
  });
});

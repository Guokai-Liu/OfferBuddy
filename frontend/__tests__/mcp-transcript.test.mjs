import assert from "node:assert/strict";
import test from "node:test";

import {
  MCP_TOOL_RESULT_MESSAGES,
  classifyMcpToolResult,
  countTranscriptCharacters,
  isTranscriptLongEnough,
} from "../lib/mcp-transcript.ts";

const VALID = "面试官问，如何防止重复建单？候选人答，先校验请求标识，再检查记录。";

function result(overrides = {}) {
  return {
    tool_name: "get_transcript",
    is_error: false,
    text: VALID,
    raw: { content: [{ type: "text", text: VALID }] },
    ...overrides,
  };
}

test("有效文本块成为候选，并保留字数与预览正文", () => {
  const classified = classifyMcpToolResult(result());
  assert.equal(classified.status, "candidate");
  if (classified.status !== "candidate") return;
  assert.equal(classified.toolName, "get_transcript");
  assert.equal(classified.text, VALID);
  assert.equal(classified.charCount, countTranscriptCharacters(VALID));
  assert.equal(classified.textBlockCount, 1);
  assert.equal(classified.ignoredBlockCount, 0);
});

test("只从 raw.content 的 text 块拼正文；顶层 text 与 metadata 不混入", () => {
  const classified = classifyMcpToolResult(
    result({
      text: '{"image":{"data":"should-not-leak"}}',
      structuredContent: { answer: 42 },
      raw: {
        isError: false,
        content: [
          { type: "text", text: "  面试官问，怎么保证幂等？  ", annotations: { audience: ["user"] }, _meta: { trace: "x" } },
          { type: "text", text: "候选人答，先校验请求标识再检查记录。" },
        ],
        _meta: { server: "synthetic" },
      },
    }),
  );
  assert.equal(classified.status, "candidate");
  if (classified.status !== "candidate") return;
  assert.equal(classified.text, "面试官问，怎么保证幂等？\n\n候选人答，先校验请求标识再检查记录。");
  assert.equal(classified.textBlockCount, 2);
  assert.equal(classified.text.includes("should-not-leak"), false);
  assert.equal(classified.text.includes("annotations"), false);
});

test("混入图片/资源时只采用清楚的文本块并报告忽略数", () => {
  const classified = classifyMcpToolResult(
    result({
      raw: {
        content: [
          { type: "image", data: "synthetic-base64", mimeType: "image/png" },
          { type: "text", text: VALID },
          { type: "resource", resource: { uri: "file:///synthetic.txt", text: "不应混入" } },
          { type: "resource_link", uri: "file:///synthetic" },
        ],
      },
    }),
  );
  assert.equal(classified.status, "candidate");
  if (classified.status !== "candidate") return;
  assert.equal(classified.text, VALID);
  assert.equal(classified.ignoredBlockCount, 3);
  assert.equal(classified.text.includes("不应混入"), false);
});

test("只有非文本块时拒绝为 non-text", () => {
  for (const block of [
    { type: "image", data: "synthetic" },
    { type: "resource", resource: { uri: "file:///synthetic" } },
    { type: "audio", data: "synthetic" },
  ]) {
    const classified = classifyMcpToolResult(result({ raw: { content: [block] } }));
    assert.equal(classified.status, "non-text");
  }
});

test("顶层 is_error=true 即使文本非空也拒绝为工具失败", () => {
  assert.equal(classifyMcpToolResult(result({ is_error: true })).status, "tool-error");
});

test("raw.isError=true、标记冲突或 is_error 不明确都拒绝", () => {
  const conflicted = result({ raw: { isError: true, content: [{ type: "text", text: VALID }] } });
  assert.equal(classifyMcpToolResult(conflicted).status, "tool-error");
  assert.equal(
    classifyMcpToolResult(result({ is_error: true, raw: { isError: false, content: [{ type: "text", text: VALID }] } })).status,
    "tool-error",
  );
  for (const is_error of [undefined, null, "false", 0]) {
    assert.equal(classifyMcpToolResult(result({ is_error })).status, "invalid-structure");
  }
  assert.equal(
    classifyMcpToolResult(result({ raw: { isError: "false", content: [{ type: "text", text: VALID }] } })).status,
    "invalid-structure",
  );
});

test("缺失或类型异常的结构返回 invalid-structure", () => {
  for (const value of [null, undefined, "text", 1, [], { is_error: false, text: VALID }]) {
    assert.equal(classifyMcpToolResult(value).status, "invalid-structure");
  }
  assert.equal(classifyMcpToolResult(result({ tool_name: "" })).status, "invalid-structure");
  assert.equal(classifyMcpToolResult(result({ raw: null })).status, "invalid-structure");
  assert.equal(classifyMcpToolResult(result({ raw: { content: "not-an-array" } })).status, "invalid-structure");
  for (const content of [
    [null],
    ["text"],
    [{}],
    [{ type: "text" }],
    [{ type: "text", text: 42 }],
    [{ type: "text", text: VALID }, { type: "text", text: { bad: true } }],
  ]) {
    assert.equal(classifyMcpToolResult(result({ raw: { content } })).status, "invalid-structure");
  }
});

test("只有扁平 text 而没有 raw.content 时明确拒绝，不把 text 当作可采信正文", () => {
  assert.equal(classifyMcpToolResult(result({ raw: {} })).status, "invalid-structure");
  assert.equal(classifyMcpToolResult(result({ raw: { content: undefined } })).status, "invalid-structure");
});

test("空、空白和不足 10 字被拒绝；边界值 10 字通过", () => {
  assert.equal(classifyMcpToolResult(result({ raw: { content: [] } })).status, "empty");
  assert.equal(classifyMcpToolResult(result({ raw: { content: [{ type: "text", text: "  \n  " }] } })).status, "empty");
  assert.equal(classifyMcpToolResult(result({ raw: { content: [{ type: "text", text: "一二三四五六七八九" }] } })).status, "too-short");
  assert.equal(classifyMcpToolResult(result({ raw: { content: [{ type: "text", text: "一二三四五六七八九十" }] } })).status, "candidate");
  assert.equal(classifyMcpToolResult(result({ raw: { content: [{ type: "text", text: "0123456789" }] } })).status, "candidate");
  assert.equal(isTranscriptLongEnough("  一二三四五六七八九十  "), true);
  assert.equal(isTranscriptLongEnough("  一二三四五六七八九  "), false);
  assert.equal(countTranscriptCharacters("  一二三  "), 3);
  assert.equal(countTranscriptCharacters("😀😀😀😀😀"), 5);
});

test("完整 JSON 对象或数组的 text 是结构化数据，不成为逐字稿候选", () => {
  for (const text of ['{"transcript":"not trusted"}', '[{"question":"x"}]', ' {\n "tools": [] \n} ']) {
    assert.equal(classifyMcpToolResult(result({ raw: { content: [{ type: "text", text }] } })).status, "structured-json");
  }
  const sentence = "候选人答，接口返回的是 {\"ok\":true} 这样的 JSON 对象，应先看业务字段。";
  assert.equal(classifyMcpToolResult(result({ raw: { content: [{ type: "text", text: sentence }] } })).status, "candidate");
});

test("逐块拒绝 JSON 对象/数组：两个独立 JSON、与正文混排、跨块单 JSON 均拒绝", () => {
  const recordA = '{"meeting_id":"SYN-101","title":"记录一"}';
  const recordB = '  {"meeting_id":"SYN-102","title":"记录二"}\n';
  const blocks = (texts) =>
    classifyMcpToolResult(result({ raw: { content: texts.map((text) => ({ type: "text", text })) } }));

  assert.equal(blocks([recordA, recordB]).status, "structured-json", "两个独立 JSON 块");
  assert.equal(blocks([recordA, VALID]).status, "structured-json", "JSON 在正常正文前");
  assert.equal(blocks([VALID, recordB]).status, "structured-json", "JSON 在正常正文后");
  assert.equal(blocks(['{"meetings":', "[1,2]}"]).status, "structured-json", "跨块拼成一个完整 JSON");

  const normal = blocks(["面试官问，第一段普通正文。", "候选人答，第二段普通正文。"]);
  assert.equal(normal.status, "candidate");
  if (normal.status === "candidate") {
    assert.equal(normal.text, "面试官问，第一段普通正文。\n\n候选人答，第二段普通正文。");
    assert.equal(normal.textBlockCount, 2);
  }
  assert.equal(
    classifyMcpToolResult(
      result({ is_error: true, raw: { isError: true, content: [{ type: "text", text: recordA }, { type: "text", text: recordB }] } }),
    ).status,
    "tool-error",
    "工具错误优先于 JSON 判定",
  );
});

test("失败提示是脱敏的固定文案，并给出保留草稿与重试/手动粘贴的下一步", () => {
  for (const [status, message] of Object.entries(MCP_TOOL_RESULT_MESSAGES)) {
    assert.ok(message.length > 0, status);
    assert.match(message, /原草稿已保留/);
    assert.match(message, /重试|手动粘贴/);
    assert.equal(message.includes("synthetic-secret-token"), false);
  }
});

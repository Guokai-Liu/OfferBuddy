import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

import {
  MCP_TOOL_ARGS_INVALID_MESSAGE,
  MCP_TOOL_CALL_FAILED_MESSAGE,
  MCP_TOOL_RESULT_MESSAGES,
  MIN_TRANSCRIPT_CHARACTERS,
  countTranscriptCharacters,
} from "../lib/mcp-transcript.ts";

const BASE_URL = (process.env.OFFERBUDDY_BASE_URL || "http://127.0.0.1:18731").replace(/\/$/, "");
const BASE_ORIGIN = new URL(BASE_URL).origin;
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(BASE_URL).hostname)) {
  throw new Error("OFFERBUDDY_BASE_URL 必须指向本机回环地址");
}
const CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const SAMPLE_DRAFT = "原草稿：请先核验请求标识，再检查幂等记录。";
const ERROR_TEXT = "授权已失效，无法读取这份会议记录。";
const NORMAL_TEXT = "面试官问，如何防止重复建单？候选人答，先校验请求标识，再检查记录。";
const SECOND_CANDIDATE = "第二份合成候选：先查幂等表，再写入新记录，并返回请求标识。";
const MANUAL_TEXT = "手动粘贴的合成逐字稿：先校准请求标识，再查询已有记录。";
const DRAFT_A = "草稿A：先核验请求标识，再检查幂等记录。";
const DRAFT_B = "草稿B：编辑发生在慢响应期间，旧结果不得覆盖这段文字。";
const FIRST_SUBMIT_TEXT = "慢保存请求在途时提交的合成逐字稿，随后编辑应当被保留。";
const LATER_EDIT_TEXT = "保存在途时新编辑的合成逐字稿，旧请求成功后不得清空。";
const SAVE_FAIL_TEXT = "首次保存失败的合成逐字稿，应保留原草稿并无缝重试。";
const DOUBLE_CLICK_TEXT = "同一事件循环连续点击测试：只允许创建一条导入记录。";
const SENSITIVE = "synthetic-secret-DO-NOT-LEAK-9f3a / stack: synthetic-frame:42";
const JSON_RECORD_A = '{"meeting_id":"SYN-101","title":"记录一"}';
const JSON_RECORD_B = '{"meeting_id":"SYN-102","title":"记录二"}';
const SLOW_SUBMIT_TITLE = "慢保存提交的合成标题";
const LATER_TITLE = "保存期间新输入的合成标题";
const NORMAL_CLEAR_TITLE = "正常完成后清空的合成标题";
const A02_EXISTING_TITLE = "历史记录 1";
const A02_EXISTING_TEXT = "历史记录 1 的合成逐字稿：先核验请求标识，再查询已有记录。";
const A02_IMPORT_TEXT = "导入并复盘互斥验证：保存返回新记录 2 后，只应对它分析一次。";

const defaultConfig = () => ({
  mcp_url: "http://127.0.0.1:18999/mcp",
  auth_mode: "bearer",
  has_token: true,
  connected: true,
  last_status: "connected",
  last_error: "",
  last_tested_at: null,
  token_expires_at: null,
  tools: [
    { name: "get_transcript", description: "合成演示工具：拉取会议逐字稿", inputSchema: {} },
    { name: "get_notes", description: "合成演示工具：拉取会议笔记", inputSchema: {} },
  ],
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 20000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      if (await predicate()) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(25);
  }
  throw new Error(`等待超时：${description}${lastError ? ` (${String(lastError)})` : ""}`);
}

function deferred() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function jsonSpec(data, status = 200) {
  return { status, body: JSON.stringify(data), contentType: "application/json; charset=utf-8" };
}

function validResult(toolName, text = NORMAL_TEXT) {
  return {
    tool_name: toolName,
    is_error: false,
    text,
    raw: { content: [{ type: "text", text }] },
  };
}

function errorResult(toolName, text = ERROR_TEXT) {
  return {
    tool_name: toolName,
    is_error: true,
    text,
    raw: { isError: true, content: [{ type: "text", text }] },
  };
}

function makeRecord(body, id) {
  return {
    id,
    title: body.title || "合成面试复盘",
    company: body.company || "",
    target_role: body.target_role || "",
    interview_round: body.interview_round || "一面",
    source: body.source || "transcript_paste",
    has_audio: false,
    audio_mime: "",
    audio_size_bytes: 0,
    duration_seconds: 0,
    mcp_note_id: "",
    status: "transcribed",
    error_message: "",
    overall_score: null,
    grade: null,
    transcript_preview: String(body.transcript || "").slice(0, 180),
    transcript: String(body.transcript || ""),
    analysis: null,
    created_at: "2026-12-22T14:00:00.000Z",
  };
}

function makeAnalysis() {
  return {
    overall_score: 82,
    grade: "B+",
    summary: "合成复盘报告：只用于验证先保存后分析的请求顺序。",
    interviewer_style: "合成面试官",
    dimensions: [],
    qa_items: [],
    highlights: [],
    gaps: [],
    followup_risks: [],
    next_actions: [],
  };
}

function makeState() {
  const state = {
    config: defaultConfig(),
    recordings: [],
    nextId: 100,
    requests: [],
    handlerErrors: [],
    unexpectedApis: [],
    externalRequests: [],
    completed: { mcp: 0, fromText: 0, analyze: 0 },
    mcpResponder: ({ body }) => jsonSpec(validResult(body.tool_name)),
    fromTextMode: "success",
    fromTextDelayMs: 0,
    fromTextHold: null,
    analyzeMode: "success",
    analyzeDelayMs: 0,
  };
  return state;
}

const syntheticToken = `synthetic.${Buffer.from(JSON.stringify({ sub: "1" })).toString("base64url")}.local`;
const jobCatalog = {
  categories: [{ name: "后端开发", roles: [{ id: "synthetic-backend", name: "后端开发工程师" }] }],
  companies: [{ id: "synthetic-company", name: "合成公司" }],
};

async function fulfillSpec(route, spec) {
  await route.fulfill({
    status: spec.status ?? 200,
    headers: { "content-type": spec.contentType ?? "application/json; charset=utf-8" },
    body: spec.body,
  });
}

async function openCase(browser) {
  const state = makeState();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, locale: "zh-CN" });
  await context.addInitScript((token) => {
    localStorage.setItem("token", token);
    localStorage.setItem("username", "合成测试用户");
    localStorage.setItem("is_admin", "0");
    localStorage.setItem("fa_onboarding_done:user:1", "1");
  }, syntheticToken);

  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== BASE_ORIGIN) {
      state.externalRequests.push(req.url());
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    let body = null;
    const rawBody = req.postData();
    if (rawBody) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    }
    const method = req.method();
    const pathname = url.pathname;
    state.requests.push({ method, path: pathname, body });

    try {
      if (method === "GET" && pathname === "/api/auth/me") {
        return fulfillSpec(route, jsonSpec({ username: "合成测试用户", is_admin: false, platform_quota: 3 }));
      }
      if (method === "GET" && pathname === "/api/resume") {
        return fulfillSpec(route, jsonSpec([]));
      }
      if (method === "GET" && pathname === "/api/meta/job-catalog") {
        return fulfillSpec(route, jsonSpec(jobCatalog));
      }
      if (method === "GET" && pathname === "/api/minutes/config") {
        return fulfillSpec(route, jsonSpec(state.config));
      }
      if (method === "PUT" && pathname === "/api/minutes/config") {
        if (body?.clear_token) {
          state.config = {
            ...state.config,
            has_token: false,
            connected: false,
            last_status: "unconfigured",
            last_error: "",
            token_expires_at: null,
          };
        }
        return fulfillSpec(route, jsonSpec(state.config));
      }
      if (method === "GET" && pathname === "/api/minutes/recordings") {
        return fulfillSpec(route, jsonSpec(state.recordings));
      }
      const detail = pathname.match(/^\/api\/minutes\/recordings\/(\d+)$/);
      if (method === "GET" && detail) {
        const found = state.recordings.find((row) => row.id === Number(detail[1]));
        return found
          ? fulfillSpec(route, jsonSpec(found))
          : fulfillSpec(route, jsonSpec({ detail: "合成记录不存在" }, 404));
      }
      if (method === "PUT" && detail) {
        const found = state.recordings.find((row) => row.id === Number(detail[1]));
        if (!found) return fulfillSpec(route, jsonSpec({ detail: "合成记录不存在" }, 404));
        if (body?.transcript !== undefined) found.transcript = String(body.transcript);
        return fulfillSpec(route, jsonSpec(found));
      }
      if (method === "POST" && pathname === "/api/minutes/mcp/call") {
        const spec = await state.mcpResponder({ body, entry: state.requests.at(-1) });
        await fulfillSpec(route, spec);
        state.completed.mcp += 1;
        return;
      }
      if (method === "POST" && pathname === "/api/minutes/recordings/from-text") {
        if (state.fromTextHold) await state.fromTextHold.promise;
        if (state.fromTextDelayMs) await sleep(state.fromTextDelayMs);
        if (state.fromTextMode === "fail") {
          await fulfillSpec(route, jsonSpec({ detail: SENSITIVE }, 500));
          state.completed.fromText += 1;
          return;
        }
        const created = makeRecord(body || {}, ++state.nextId);
        state.recordings.unshift(created);
        await fulfillSpec(route, jsonSpec(created));
        state.completed.fromText += 1;
        return;
      }
      const analyze = pathname.match(/^\/api\/minutes\/recordings\/(\d+)\/analyze$/);
      if (method === "POST" && analyze) {
        if (state.analyzeDelayMs) await sleep(state.analyzeDelayMs);
        if (state.analyzeMode === "fail") {
          await fulfillSpec(route, jsonSpec({ detail: SENSITIVE }, 500));
          state.completed.analyze += 1;
          return;
        }
        const found = state.recordings.find((row) => row.id === Number(analyze[1]));
        if (!found) return fulfillSpec(route, jsonSpec({ detail: "合成记录不存在" }, 404));
        const analysis = makeAnalysis();
        found.analysis = analysis;
        found.overall_score = analysis.overall_score;
        found.grade = analysis.grade;
        found.status = "analyzed";
        await fulfillSpec(route, jsonSpec(found));
        state.completed.analyze += 1;
        return;
      }
      state.unexpectedApis.push(`${method} ${pathname}`);
      return fulfillSpec(route, jsonSpec({ detail: "未匹配的合成路径" }, 404));
    } catch (error) {
      state.handlerErrors.push(String(error));
      await route.abort();
    }
  });

  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.goto(`${BASE_URL}/minutes`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "实战面试录音与复盘中心" }).waitFor();
  await page.getByText("钉钉闪记 MCP 已连接（2 个工具）").waitFor();

  return {
    state,
    context,
    page,
    pageErrors,
    async close() {
      await context.close();
    },
  };
}

const draftLocator = (page) => page.locator('textarea[placeholder^="在此粘贴"]');
const titleLocator = (page) => page.locator('input[placeholder^="复盘标题"]');
const previewLocator = (page) => page.getByTestId("tool-preview");
const callButton = (page) => page.getByRole("button", { name: "调用 MCP 工具" });
const mcpTab = (page) => page.getByRole("button", { name: /钉钉闪记同步/ });
const saveOnlyButton = (page) => page.getByRole("button", { name: "仅导入保存" });
const analyzeImportButton = (page) => page.getByRole("button", { name: "导入并立即 AI 复盘" });

async function openMcpTab(page) {
  await mcpTab(page).click();
  await page.getByTestId("minutes-mcp-panel").waitFor();
}

async function draftValue(page) {
  return draftLocator(page).inputValue();
}

async function draftSource(page) {
  return page.getByTestId("draft-source").getAttribute("data-draft-source");
}

async function noticeText(page) {
  const notice = page.getByTestId("minutes-notice");
  if ((await notice.count()) === 0) return null;
  return ((await notice.locator("span").first().textContent()) || "").trim();
}

async function errorText(page) {
  const banner = page.getByTestId("minutes-error");
  if ((await banner.count()) === 0) return null;
  return ((await banner.locator("span").first().textContent()) || "").trim();
}

async function waitForError(page, expected) {
  await waitFor(async () => (await errorText(page)) === expected, `错误提示：${expected}`);
}

async function waitForNotice(page, expectedPart) {
  await waitFor(async () => {
    const text = await noticeText(page);
    return text !== null && text.includes(expectedPart);
  }, `成功提示包含：${expectedPart}`);
}

async function waitForDraftValue(page, expected) {
  await waitFor(async () => (await draftValue(page)) === expected, `草稿值：${expected.slice(0, 30)}`);
}

async function waitForPreviewText(page, expected) {
  await previewLocator(page).waitFor();
  await waitFor(async () => (await previewLocator(page).getByTestId("tool-preview-text").textContent()) === expected, "预览文本");
}

async function waitForNoPreview(page) {
  await waitFor(async () => (await previewLocator(page).count()) === 0, "预览消失");
}

async function clickCallAndWait(page, state) {
  const before = state.completed.mcp;
  await callButton(page).click();
  await waitFor(() => state.completed.mcp === before + 1, "MCP 响应完成");
  await callButton(page).waitFor();
}

function fromTextPosts(state) {
  return state.requests.filter((entry) => entry.method === "POST" && entry.path === "/api/minutes/recordings/from-text");
}

function analyzePosts(state) {
  return state.requests.filter((entry) => entry.method === "POST" && /\/analyze$/.test(entry.path));
}

function summarize(state) {
  const saves = fromTextPosts(state);
  const analyses = analyzePosts(state);
  const mutating = state.requests.filter(
    (entry) =>
      entry.method !== "GET" &&
      (entry.path === "/api/minutes/recordings/from-text" || /\/api\/minutes\/recordings\/\d+\/analyze$/.test(entry.path) || /\/api\/minutes\/recordings\/\d+$/.test(entry.path)),
  );
  return {
    mcpCallPosts: state.requests.filter((entry) => entry.method === "POST" && entry.path === "/api/minutes/mcp/call").length,
    savePosts: saves.length,
    analyzePosts: analyses.length,
    savedSources: saves.map((entry) => entry.body?.source ?? null),
    savedIds: analyses.map((entry) => Number(entry.path.match(/(\d+)\/analyze$/)?.[1])),
    mutatingRequestsOrdered: mutating.map((entry) => `${entry.method} ${entry.path}${entry.body?.source ? ` source=${entry.body.source}` : ""}`),
  };
}

function assertCleanNetwork(state, pageErrors) {
  assert.deepEqual(state.externalRequests, [], "不应有未预期外部请求");
  assert.deepEqual(state.handlerErrors, [], "Mock 路由处理不应抛错");
  assert.deepEqual(pageErrors, [], "页面不应有未捕获异常");
}

async function screenshotPanel(page, filename) {
  await page.getByTestId("minutes-mcp-panel").screenshot({
    path: path.join(proofDir, filename),
    animations: "disabled",
  });
}

async function scenario1(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(SAMPLE_DRAFT);
    state.mcpResponder = ({ body }) => jsonSpec(validResult(body.tool_name));

    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.equal(await draftValue(page), SAMPLE_DRAFT, "拉取成功后不得自动回填");
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(await previewLocator(page).getByTestId("replace-warning").count(), 1);
    const previewText = await previewLocator(page).innerText();
    assert.ok(previewText.includes("get_transcript"));
    assert.ok(previewText.includes(`${countTranscriptCharacters(NORMAL_TEXT)} 字`));
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);
    await page.waitForTimeout(180);
    await screenshotPanel(page, "01-new-preview-replace-warning.png");

    await previewLocator(page).getByRole("button", { name: "取消" }).click();
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), SAMPLE_DRAFT, "取消后应保持原草稿");
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);

    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    await previewLocator(page).getByRole("button", { name: "替换现有草稿并采用" }).click();
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), NORMAL_TEXT);
    assert.equal(await draftSource(page), "mcp_import");
    assert.equal(fromTextPosts(state).length, 0, "仅采用不得保存");
    assert.equal(analyzePosts(state).length, 0, "仅采用不得分析");
    await page.waitForTimeout(180);
    await screenshotPanel(page, "02-new-adopted-source.png");

    await saveOnlyButton(page).click();
    await waitFor(() => fromTextPosts(state).length === 1, "第一次 from-text 保存");
    await waitFor(async () => (await draftValue(page)) === "", "保存成功后清空原草稿");
    const [saved] = fromTextPosts(state);
    assert.equal(saved.body.source, "mcp_import");
    assert.equal(saved.body.transcript, NORMAL_TEXT);
    assert.equal(analyzePosts(state).length, 0);
    assert.equal(state.recordings.length, 1);
    assertCleanNetwork(state, c.pageErrors);

    return {
      id: "A3-1",
      title: "成功预览 → 取消 → 重新拉取 → 明确采用 → 仅导入保存",
      input: { existingDraft: SAMPLE_DRAFT, candidate: NORMAL_TEXT },
      expected: [
        "预览未采用时草稿不变，取消保持草稿；保存/分析 POST 都为 0",
        "采用后草稿替换为候选、来源 mcp_import、保存前仍为 0 POST",
        "仅导入保存 1 次，source=mcp_import，analyze 0 次",
      ],
      actual: {
        previewKeptExistingDraft: true,
        cancelledDraftUnchanged: true,
        explicitReplacement: true,
        adoptedSource: "mcp_import",
        savedTranscriptMatchesCandidate: saved.body.transcript === NORMAL_TEXT,
        countsBeforeAdoption: { savePosts: 0, analyzePosts: 0 },
      },
      unexpectedBackfillCount: 0,
      draftOverwrittenByUserAdoption: true,
      ...summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenario2(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(SAMPLE_DRAFT);

    state.mcpResponder = ({ body }) => jsonSpec(errorResult(body.tool_name));
    await clickCallAndWait(page, state);
    await waitForError(page, MCP_TOOL_RESULT_MESSAGES["tool-error"]);
    assert.equal(await draftValue(page), SAMPLE_DRAFT);
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(await previewLocator(page).count(), 0);
    assert.equal(await noticeText(page), null, "工具失败不得出现成功提示");
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);

    state.mcpResponder = ({ body }) => jsonSpec(validResult(body.tool_name));
    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    await previewLocator(page).getByRole("button", { name: "替换现有草稿并采用" }).click();
    assert.equal(await draftValue(page), NORMAL_TEXT);
    assert.equal(await draftSource(page), "mcp_import");

    state.mcpResponder = ({ body }) => jsonSpec(errorResult(body.tool_name));
    await clickCallAndWait(page, state);
    await waitForError(page, MCP_TOOL_RESULT_MESSAGES["tool-error"]);
    assert.equal(await draftValue(page), NORMAL_TEXT, "失败回包不得覆盖已采用草稿");
    assert.equal(await draftSource(page), "mcp_import", "失败回包不得改变已确认来源");
    assert.equal(await previewLocator(page).count(), 0);
    assert.equal(await noticeText(page), null);
    assert.equal(fromTextPosts(state).length, 0);

    await saveOnlyButton(page).click();
    await waitFor(() => fromTextPosts(state).length === 1, "保存已采用稿");
    const [saved] = fromTextPosts(state);
    assert.equal(saved.body.source, "mcp_import");
    assert.equal(saved.body.transcript, NORMAL_TEXT);
    assert.notEqual(saved.body.transcript, ERROR_TEXT);
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);

    return {
      id: "A3-2",
      title: "HTTP 200 + is_error=true 且文本非空；失败不覆盖草稿、不篡改来源",
      input: { existingDraft: SAMPLE_DRAFT, validText: NORMAL_TEXT, errorText: ERROR_TEXT },
      expected: ["错误文本不得回填", "错误不得改变已采用草稿的 mcp_import 来源", "保存 source=mcp_import 且正文不是错误文本"],
      actual: {
        errorTextWasNonEmpty: ERROR_TEXT.length > 0,
        draftAfterFirstError: SAMPLE_DRAFT,
        draftAfterSecondError: NORMAL_TEXT,
        sourceAfterSecondError: "mcp_import",
        successNoticeAfterError: false,
        errorMessageIsSanitized: true,
        savedTranscriptMatchesCandidate: saved.body.transcript === NORMAL_TEXT,
        errorTextWasNeverImported: saved.body.transcript !== ERROR_TEXT,
      },
      unexpectedBackfillCount: 0,
      draftOverwrittenByError: false,
      ...summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenario3(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(SAMPLE_DRAFT);

    state.mcpResponder = () =>
      jsonSpec({ detail: SENSITIVE, trace: "synthetic-stack-frame", echo: ERROR_TEXT }, 500);
    await clickCallAndWait(page, state);
    await waitForError(page, MCP_TOOL_CALL_FAILED_MESSAGE);
    const httpError = await errorText(page);
    assert.equal(httpError, MCP_TOOL_CALL_FAILED_MESSAGE);
    assert.equal(httpError.includes("synthetic-secret"), false);
    assert.equal(httpError.includes("synthetic-stack"), false);
    assert.equal(httpError.includes(ERROR_TEXT), false);
    assert.equal(await draftValue(page), SAMPLE_DRAFT);
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(await previewLocator(page).count(), 0);

    state.mcpResponder = () => ({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: '{"tool_name":"get_transcript","is_error":false,',
    });
    await clickCallAndWait(page, state);
    await waitForError(page, MCP_TOOL_CALL_FAILED_MESSAGE);
    const protocolError = await errorText(page);
    assert.equal(protocolError, MCP_TOOL_CALL_FAILED_MESSAGE);
    assert.equal(await draftValue(page), SAMPLE_DRAFT);
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(await previewLocator(page).count(), 0);
    assert.equal(await noticeText(page), null);
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);

    const argsInput = page.getByPlaceholder(/JSON 参数/);
    const callsBeforeBadArgs = state.completed.mcp;
    await argsInput.fill("<not-json>");
    await callButton(page).click();
    await waitForError(page, MCP_TOOL_ARGS_INVALID_MESSAGE);
    await page.waitForTimeout(120);
    assert.equal(state.completed.mcp, callsBeforeBadArgs, "非法 JSON 不得发起工具请求");
    assert.equal(await draftValue(page), SAMPLE_DRAFT);

    await argsInput.fill("[]");
    await callButton(page).click();
    await page.waitForTimeout(180);
    assert.equal(await errorText(page), MCP_TOOL_ARGS_INVALID_MESSAGE, "数组不是 JSON 对象");
    assert.equal(state.completed.mcp, callsBeforeBadArgs, "非对象参数不得发起工具请求");
    assert.equal(await draftValue(page), SAMPLE_DRAFT);
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);

    return {
      id: "A3-3",
      title: "HTTP 500、协议 JSON 解析失败、本地非法 JSON 参数",
      input: { existingDraft: SAMPLE_DRAFT, httpErrorDetail: SENSITIVE, invalidArgs: ["<not-json>", "[]"] },
      expected: ["固定脱敏提示，不透传服务端 detail/堆栈", "草稿与来源保持", "参数非法时本地拦截，不发工具请求"],
      actual: {
        httpError: { displayed: httpError, leakedSecret: false, draftKept: true, sourceKept: "transcript_paste", previews: 0 },
        protocolError: { displayed: protocolError, draftKept: true, sourceKept: "transcript_paste", previews: 0 },
        invalidArgsBlockedLocally: true,
        toolRequestsDuringBadArgs: state.completed.mcp - callsBeforeBadArgs,
        successNoticeShown: false,
      },
      unexpectedBackfillCount: 0,
      draftOverwrittenByError: false,
      ...summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenario4(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(SAMPLE_DRAFT);
    const checks = [];

    async function expectRejected(label, responder, expectedMessage) {
      state.mcpResponder = responder;
      await clickCallAndWait(page, state);
      await waitForError(page, expectedMessage);
      assert.equal(await errorText(page), expectedMessage, label);
      assert.equal(await draftValue(page), SAMPLE_DRAFT, `${label}：不得覆盖草稿`);
      assert.equal(await draftSource(page), "transcript_paste", `${label}：不得改变来源`);
      assert.equal(await previewLocator(page).count(), 0, `${label}：不得生成预览`);
      assert.equal(await noticeText(page), null, `${label}：不得出现成功提示`);
      checks.push({ label, expectedMessage, draftKept: true, previewCount: 0 });
    }

    await expectRejected(
      "空白正文",
      () => jsonSpec({ tool_name: "get_transcript", is_error: false, text: "  \n ", raw: { content: [{ type: "text", text: "  \n " }] } }),
      MCP_TOOL_RESULT_MESSAGES.empty,
    );
    await expectRejected(
      "少于 10 字（9 字）",
      () => jsonSpec({ tool_name: "get_transcript", is_error: false, text: "一二三四五六七八九", raw: { content: [{ type: "text", text: "一二三四五六七八九" }] } }),
      MCP_TOOL_RESULT_MESSAGES["too-short"],
    );
    await expectRejected(
      "只有扁平 text、缺少 raw.content",
      () => jsonSpec({ tool_name: "get_transcript", is_error: false, text: NORMAL_TEXT }),
      MCP_TOOL_RESULT_MESSAGES["invalid-structure"],
    );
    await expectRejected(
      "text 块正文类型异常（number）",
      () => jsonSpec({ tool_name: "get_transcript", is_error: false, text: NORMAL_TEXT, raw: { content: [{ type: "text", text: 42 }] } }),
      MCP_TOOL_RESULT_MESSAGES["invalid-structure"],
    );
    await expectRejected(
      "完整 JSON 文本（结构化非正文）",
      () =>
        jsonSpec({
          tool_name: "get_transcript",
          is_error: false,
          text: '{"tools":[{"name":"get_transcript"}]}',
          raw: { content: [{ type: "text", text: '{"tools":[{"name":"get_transcript"}]}' }] },
        }),
      MCP_TOOL_RESULT_MESSAGES["structured-json"],
    );
    await expectRejected(
      "只有 image/resource 非文本块",
      () =>
        jsonSpec({
          tool_name: "get_transcript",
          is_error: false,
          text: '[{"type":"image","data":"IMAGE_DATA_DO_NOT_SHOW"}]',
          raw: {
            content: [
              { type: "image", data: "IMAGE_DATA_DO_NOT_SHOW", mimeType: "image/png" },
              { type: "resource", resource: { uri: "file:///synthetic.txt", text: "RESOURCE_DATA_DO_NOT_SHOW" } },
            ],
          },
        }),
      MCP_TOOL_RESULT_MESSAGES["non-text"],
    );

    state.mcpResponder = () =>
      jsonSpec({
        tool_name: "get_transcript",
        is_error: false,
        text: '{"type":"image","data":"IMAGE_DATA_DO_NOT_SHOW"}',
        raw: {
          content: [
            { type: "image", data: "IMAGE_DATA_DO_NOT_SHOW", mimeType: "image/png" },
            { type: "text", text: NORMAL_TEXT },
            { type: "resource", resource: { uri: "file:///synthetic.txt", text: "RESOURCE_DATA_DO_NOT_SHOW" } },
          ],
        },
      });
    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    const mixedPreview = await previewLocator(page).innerText();
    assert.ok(mixedPreview.includes("已忽略 2 个非文本块"));
    assert.equal(mixedPreview.includes("IMAGE_DATA_DO_NOT_SHOW"), false);
    assert.equal(mixedPreview.includes("RESOURCE_DATA_DO_NOT_SHOW"), false);
    assert.equal(await draftValue(page), SAMPLE_DRAFT);
    assert.equal(await draftSource(page), "transcript_paste");
    checks.push({ label: "混合块（image + text + resource）", decision: "candidate", previewText: NORMAL_TEXT, ignoredNonTextBlocks: 2, draftKept: true });
    await previewLocator(page).getByRole("button", { name: "取消" }).click();
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), SAMPLE_DRAFT);

    await expectRejected(
      "标记冲突：is_error=false 但 raw.isError=true",
      () =>
        jsonSpec({
          tool_name: "get_transcript",
          is_error: false,
          text: NORMAL_TEXT,
          raw: { isError: true, content: [{ type: "text", text: NORMAL_TEXT }] },
        }),
      MCP_TOOL_RESULT_MESSAGES["tool-error"],
    );

    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);

    return {
      id: "A3-4",
      title: "空白、过短、结构异常、JSON 正文、非文本块、混合块与冲突标记",
      input: { existingDraft: SAMPLE_DRAFT, minimumCharacters: MIN_TRANSCRIPT_CHARACTERS },
      expected: [
        "空白/9 字/扁平 text/类型异常/纯 JSON/仅非文本/冲突标记全部拒绝，不预览不保存",
        "混合块只采用 text 块，说明忽略 2 个非文本块，不把 image/resource 的字符串混入",
      ],
      actual: { checks, allRejectedChecksKeptDraft: true, candidateNeverAutoAdopted: true },
      unexpectedBackfillCount: 0,
      draftOverwrittenByAnyRejectedResult: false,
      ...summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenario5(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(MANUAL_TEXT);
    assert.equal(await draftSource(page), "transcript_paste");
    await saveOnlyButton(page).click();
    await waitFor(() => fromTextPosts(state).length === 1, "手动粘贴保存");
    await waitForDraftValue(page, "");
    const [manualSave] = fromTextPosts(state);
    assert.equal(manualSave.body.source, "transcript_paste");
    assert.equal(manualSave.body.transcript, MANUAL_TEXT);
    assert.equal(analyzePosts(state).length, 0);

    state.mcpResponder = ({ body }) => jsonSpec(validResult(body.tool_name));
    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.equal(await previewLocator(page).getByTestId("replace-warning").count(), 0);
    await previewLocator(page).getByRole("button", { name: "采用为草稿" }).click();
    await waitForNoPreview(page);
    assert.equal(await draftSource(page), "mcp_import");

    const edited = `${NORMAL_TEXT}（人工改写）`;
    await draftLocator(page).fill(edited);
    assert.equal(await draftValue(page), edited);
    assert.equal(await draftSource(page), "transcript_paste");
    await waitForNotice(page, "已手动改写");
    await page.waitForTimeout(150);
    await screenshotPanel(page, "03-new-manual-rewrite-paste-source.png");

    await draftLocator(page).fill(NORMAL_TEXT);
    assert.equal(await draftValue(page), NORMAL_TEXT);
    assert.equal(await draftSource(page), "transcript_paste", "改回与候选完全相同的文字也必须仍是 transcript_paste");

    await saveOnlyButton(page).click();
    await waitFor(() => fromTextPosts(state).length === 2, "人工改写后的保存");
    await waitForDraftValue(page, "");
    const secondSave = fromTextPosts(state)[1];
    assert.equal(secondSave.body.source, "transcript_paste");
    assert.equal(secondSave.body.transcript, NORMAL_TEXT);
    assert.equal(analyzePosts(state).length, 0);
    assert.deepEqual(fromTextPosts(state).map((entry) => entry.body.source), ["transcript_paste", "transcript_paste"]);
    assertCleanNetwork(state, c.pageErrors);

    return {
      id: "A3-5",
      title: "手动粘贴与采用后人工改写（再改回相同文字）的 source",
      input: { manualText: MANUAL_TEXT, adoptedText: NORMAL_TEXT, firstEdit: edited, revertedText: NORMAL_TEXT },
      expected: ["手动粘贴保存 source=transcript_paste", "采用后改写再改回同文仍 source=transcript_paste", "两次保存均不调用 analyze"],
      actual: {
        manualPasteSource: manualSave.body.source,
        afterAdoptSource: "mcp_import",
        afterManualRewriteSource: "transcript_paste",
        afterRevertToSameTextSource: "transcript_paste",
        twoSavesUsedPasteSource: true,
      },
      unexpectedBackfillCount: 0,
      draftOverwrittenByUserAdoption: true,
      ...summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenario6a(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  let gate;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(DRAFT_A);
    gate = deferred();
    state.mcpResponder = async ({ body }) => {
      await gate.promise;
      return jsonSpec(validResult(body.tool_name, NORMAL_TEXT));
    };
    const mcpBefore = state.requests.filter((entry) => entry.method === "POST" && entry.path === "/api/minutes/mcp/call").length;
    const completedBefore = state.completed.mcp;
    await callButton(page).click();
    await waitFor(
      () => state.requests.filter((entry) => entry.method === "POST" && entry.path === "/api/minutes/mcp/call").length === mcpBefore + 1,
      "慢 MCP 请求已发出",
    );
    await page.getByRole("button", { name: "拉取中…" }).waitFor();
    await draftLocator(page).fill(DRAFT_B);
    assert.equal(await draftValue(page), DRAFT_B);
    assert.equal(await draftSource(page), "transcript_paste");
    await page.waitForTimeout(80);
    assert.equal(await previewLocator(page).count(), 0, "响应尚未返回，不应有预览");
    await page.getByRole("button", { name: "拉取中…" }).waitFor();
    gate.release();
    await waitFor(() => state.completed.mcp === completedBefore + 1, "慢 MCP 响应返回");
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.equal(await draftValue(page), DRAFT_B, "慢响应返回时不得覆盖等待期间的新草稿");
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(await previewLocator(page).getByTestId("replace-warning").count(), 1, "应按当前草稿提示会替换");
    assert.equal(await previewLocator(page).getByRole("button", { name: "替换现有草稿并采用" }).count(), 1);
    assert.equal(await noticeText(page), null);
    assert.equal(await errorText(page), null);
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);
    await previewLocator(page).getByRole("button", { name: "取消" }).click();
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), DRAFT_B);
    assert.equal(await draftSource(page), "transcript_paste");
    assertCleanNetwork(state, c.pageErrors);
    return {
      label: "慢响应期间编辑草稿：返回只预览，不覆盖新草稿；采用前按当前草稿提示替换",
      actual: {
        draftWhilePending: DRAFT_B,
        draftAfterSlowResponse: DRAFT_B,
        sourceAfter: "transcript_paste",
        automaticOverwrite: false,
        previewOfferedWithReplaceWarning: true,
        draftStillKeptAfterCancel: true,
        mcpRequests: 1,
      },
      counts: summarize(state),
    };
  } finally {
    gate?.release();
    await c.close();
  }
}

async function scenario6b(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  let gate;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(DRAFT_A);
    state.mcpResponder = ({ body }) => jsonSpec(validResult(body.tool_name, NORMAL_TEXT));
    const select = page.locator('select:has(option[value="get_notes"])');
    const argsInput = page.getByPlaceholder(/JSON 参数/);

    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    await select.selectOption("get_notes");
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), DRAFT_A);
    assert.equal(await draftSource(page), "transcript_paste");

    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.ok((await previewLocator(page).innerText()).includes("get_notes"));
    await argsInput.fill('{"limit":2}');
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), DRAFT_A);

    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    await page.getByRole("button", { name: /上传实战音频/ }).click();
    await page.getByText("拖拽实战面试音频到这里，或点击选择文件").waitFor();
    assert.equal(await previewLocator(page).count(), 0);
    await mcpTab(page).click();
    await page.getByTestId("minutes-mcp-panel").waitFor();
    assert.equal(await previewLocator(page).count(), 0);
    assert.equal(await draftValue(page), DRAFT_A);

    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    gate = deferred();
    state.mcpResponder = async ({ body }) => {
      await gate.promise;
      return jsonSpec(validResult(body.tool_name, SECOND_CANDIDATE));
    };
    const completedBeforeNewRequest = state.completed.mcp;
    await callButton(page).click();
    await waitForNoPreview(page);
    gate.release();
    await waitFor(() => state.completed.mcp === completedBeforeNewRequest + 1, "新请求返回");
    await waitForPreviewText(page, SECOND_CANDIDATE);
    assert.equal(await draftValue(page), DRAFT_A, "新候选只能预览，不能自动覆盖草稿");
    assert.equal(await draftSource(page), "transcript_paste");

    const switchGate = deferred();
    gate = switchGate;
    state.mcpResponder = async ({ body }) => {
      await switchGate.promise;
      return jsonSpec(validResult(body.tool_name, SECOND_CANDIDATE));
    };
    const completedBeforeSwitch = state.completed.mcp;
    await callButton(page).click();
    await waitForNoPreview(page);
    await select.selectOption("get_transcript");
    await callButton(page).waitFor();
    switchGate.release();
    await waitFor(() => state.completed.mcp === completedBeforeSwitch + 1, "切换工具后的旧响应返回");
    await page.waitForTimeout(220);
    assert.equal(await previewLocator(page).count(), 0, "在途工具被切换后，旧响应必须作废");
    assert.equal(await draftValue(page), DRAFT_A);
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);

    return {
      label: "工具切换 / 修改参数 / 切换页签 / 发起新请求：旧候选均作废",
      actual: {
        previewInvalidatedByToolSwitch: true,
        previewInvalidatedByArgsEdit: true,
        previewInvalidatedByTabSwitch: true,
        oldPreviewHiddenAtNewRequestStart: true,
        newCandidatePreview: SECOND_CANDIDATE,
        inFlightResultInvalidatedByToolSwitch: true,
        draftAlwaysKept: DRAFT_A,
        source: "transcript_paste",
      },
      counts: summarize(state),
    };
  } finally {
    gate?.release();
    await c.close();
  }
}

async function scenario6c(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await titleLocator(page).fill(SLOW_SUBMIT_TITLE);
    await draftLocator(page).fill(FIRST_SUBMIT_TEXT);
    state.fromTextHold = deferred();
    const gate = state.fromTextHold;
    await saveOnlyButton(page).click();
    await waitFor(() => fromTextPosts(state).length === 1, "慢保存请求已发出");
    const submittedBody = fromTextPosts(state)[0].body;
    await titleLocator(page).fill(LATER_TITLE);
    await draftLocator(page).fill(LATER_EDIT_TEXT);
    assert.equal(await draftValue(page), LATER_EDIT_TEXT);
    gate.release();
    state.fromTextHold = null;
    await waitFor(() => state.completed.fromText === 1, "慢保存成功返回");
    await waitForNotice(page, "新草稿已保留");
    await page.waitForTimeout(180);
    assert.equal(await draftValue(page), LATER_EDIT_TEXT, "旧保存成功不得清空后来输入");
    assert.equal(await titleLocator(page).inputValue(), LATER_TITLE, "旧保存成功不得清空后来输入的标题");
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(submittedBody.transcript, FIRST_SUBMIT_TEXT, "请求发送的是点击时快照");
    assert.equal(submittedBody.source, "transcript_paste");
    assert.equal(submittedBody.title, SLOW_SUBMIT_TITLE, "请求发送的是点击时标题快照");
    assert.equal(fromTextPosts(state).length, 1);
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);

    return {
      label: "保存请求在途时继续编辑：旧成功不得清空新草稿与新标题",
      actual: {
        submittedSnapshot: FIRST_SUBMIT_TEXT,
        submittedTitleSnapshot: submittedBody.title,
        laterEditorText: await draftValue(page),
        laterEditorTitle: await titleLocator(page).inputValue(),
        notice: await noticeText(page),
        savePosts: 1,
        analyzePosts: 0,
      },
      counts: summarize(state),
    };
  } finally {
    state.fromTextHold?.release();
    await c.close();
  }
}

async function scenario6d(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(DOUBLE_CLICK_TEXT);
    state.mcpResponder = async ({ body }) => {
      await sleep(120);
      return jsonSpec(validResult(body.tool_name));
    };
    const mcpBefore = state.completed.mcp;
    await callButton(page).evaluate((element) => {
      element.click();
      element.click();
      element.click();
    });
    await waitFor(() => state.completed.mcp === mcpBefore + 1, "三次工具点击只完成一次");
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.equal(state.requests.filter((entry) => entry.method === "POST" && entry.path === "/api/minutes/mcp/call").length, 1);
    await previewLocator(page).getByRole("button", { name: "替换现有草稿并采用" }).click();

    state.fromTextDelayMs = 120;
    const savesBefore = fromTextPosts(state).length;
    await saveOnlyButton(page).evaluate((element) => {
      element.click();
      element.click();
      element.click();
    });
    await waitFor(() => state.completed.fromText === 1, "三次保存点击只完成一次");
    await waitForDraftValue(page, "");
    await page.waitForTimeout(250);
    assert.equal(fromTextPosts(state).length, savesBefore + 1, "重复点击不得多提交 from-text");
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);
    return {
      label: "连续三次 click：工具调用与仅导入保存都各一次",
      actual: { programmaticClicksPerButton: 3, mcpCallPosts: 1, fromTextPosts: 1, analyzePosts: 0 },
      counts: summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenario6e(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(DRAFT_A);
    state.mcpResponder = ({ body }) => jsonSpec(validResult(body.tool_name));
    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.equal(await previewLocator(page).count(), 1);

    await page.getByRole("button", { name: "MCP 连接配置" }).click();
    await page.getByRole("button", { name: "清除授权" }).waitFor();
    await page.getByRole("button", { name: "清除授权" }).click();
    await page.getByText("钉钉闪记 MCP 未授权").waitFor();
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), DRAFT_A, "断开配置不得改动草稿");
    assert.equal(await draftSource(page), "transcript_paste");
    const configPuts = state.requests.filter((entry) => entry.method === "PUT" && entry.path === "/api/minutes/config");
    assert.equal(configPuts.length, 1);
    assert.equal(configPuts[0].body.clear_token, true);
    assert.equal(state.config.connected, false);
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);
    return {
      label: "清除授权/断开配置：已有预览作废，草稿与来源保持",
      actual: {
        configPutWithClearToken: true,
        serverConfigConnectedAfter: false,
        previewsAfterDisconnect: 0,
        draftAfterDisconnect: DRAFT_A,
        sourceAfterDisconnect: "transcript_paste",
      },
      counts: summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenario6(browser) {
  const subcases = [];
  subcases.push(await scenario6a(browser));
  subcases.push(await scenario6b(browser));
  subcases.push(await scenario6c(browser));
  subcases.push(await scenario6d(browser));
  subcases.push(await scenario6e(browser));
  return {
    id: "A3-6",
    title: "慢响应/切换/断开配置作废、保存在途编辑保护、重复点击互斥",
    subcases,
    unexpectedBackfillCount: 0,
    draftOverwrittenByStaleResponse: false,
    totalCounts: subcases.reduce(
      (total, subcase) => ({
        savePosts: total.savePosts + subcase.counts.savePosts,
        analyzePosts: total.analyzePosts + subcase.counts.analyzePosts,
      }),
      { savePosts: 0, analyzePosts: 0 },
    ),
  };
}

async function scenario7(browser) {
  const orderCase = await openCase(browser);
  let orderEvidence;
  try {
    const { page, state } = orderCase;
    await openMcpTab(page);
    state.mcpResponder = ({ body }) => jsonSpec(validResult(body.tool_name));
    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.equal(await previewLocator(page).getByTestId("replace-warning").count(), 0);
    await previewLocator(page).getByRole("button", { name: "采用为草稿" }).click();
    assert.equal(await draftSource(page), "mcp_import");
    await titleLocator(page).fill(NORMAL_CLEAR_TITLE);
    state.fromTextDelayMs = 70;
    state.analyzeDelayMs = 100;
    await analyzeImportButton(page).click();
    await waitFor(() => state.completed.fromText === 1, "导入并复盘的保存阶段");
    await waitFor(() => state.completed.analyze === 1, "导入并复盘的分析阶段");
    await waitForNotice(page, "AI 实战复盘报告已生成");
    assert.equal(fromTextPosts(state).length, 1);
    assert.equal(analyzePosts(state).length, 1);
    const fromTextIndex = state.requests.findIndex((entry) => entry.method === "POST" && entry.path === "/api/minutes/recordings/from-text");
    const analyzeIndex = state.requests.findIndex((entry) => entry.method === "POST" && /\/analyze$/.test(entry.path));
    assert.ok(fromTextIndex >= 0 && analyzeIndex > fromTextIndex, "必须先保存成功再分析");
    assert.equal(state.requests.filter((entry) => entry.method === "PUT" && /^\/api\/minutes\/recordings\/\d+$/.test(entry.path)).length, 0);
    assert.equal(state.recordings.length, 1);
    assert.equal(state.recordings[0].status, "analyzed");
    assert.equal(await draftValue(page), "");
    await waitFor(async () => (await titleLocator(page).inputValue()) === "", "正常完成后清空标题");
    assert.equal(state.recordings[0].title, NORMAL_CLEAR_TITLE);
    assertCleanNetwork(state, orderCase.pageErrors);
    orderEvidence = {
      label: "导入并立即 AI 复盘",
      input: { transcript: NORMAL_TEXT, source: "mcp_import", title: NORMAL_CLEAR_TITLE },
      expected: ["保存成功 1 次后分析 1 次", "没有额外 PUT", "未修改时分析完成后清空已提交草稿与标题"],
      actual: {
        saveBeforeAnalyze: true,
        order: state.requests
          .filter((entry) => entry.method !== "GET" && (entry.path.includes("from-text") || entry.path.includes("/analyze")))
          .map((entry) => entry.path),
        draftClearedAfterAnalyze: true,
        titleClearedWhenUnchanged: true,
        notice: await noticeText(page),
      },
      counts: summarize(state),
    };
  } finally {
    await orderCase.close();
  }

  const failureCase = await openCase(browser);
  let failureEvidence;
  try {
    const { page, state } = failureCase;
    await openMcpTab(page);
    await draftLocator(page).fill(SAVE_FAIL_TEXT);
    state.fromTextMode = "fail";
    await analyzeImportButton(page).click();
    await waitFor(() => state.completed.fromText === 1, "首次保存失败");
    const failureMessage = "逐字稿导入失败，原草稿已保留，请重试。";
    await waitForError(page, failureMessage);
    assert.equal(await draftValue(page), SAVE_FAIL_TEXT, "保存失败后草稿必须仍在");
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(analyzePosts(state).length, 0, "保存失败不得调用 analyze");
    assert.equal(fromTextPosts(state).length, 1);
    assert.equal((await errorText(page)).includes("synthetic-secret"), false);
    assert.equal(await noticeText(page), null);

    state.fromTextMode = "success";
    await analyzeImportButton(page).click();
    await waitFor(() => state.completed.fromText === 2, "重试保存成功");
    await waitFor(() => state.completed.analyze === 1, "重试后分析成功");
    await waitForNotice(page, "AI 实战复盘报告已生成");
    const saves = fromTextPosts(state);
    assert.equal(saves.length, 2);
    assert.equal(saves[1].body.transcript, SAVE_FAIL_TEXT);
    assert.equal(saves[1].body.source, "transcript_paste");
    assert.equal(analyzePosts(state).length, 1);
    assert.ok(state.requests.indexOf(saves[1]) < state.requests.indexOf(analyzePosts(state)[0]), "重试应先保存后分析");
    assert.equal(state.recordings.length, 1);
    assert.equal(await draftValue(page), "");
    assertCleanNetwork(state, failureCase.pageErrors);
    failureEvidence = {
      label: "保存失败保留草稿，零 analyze；重试后按顺序成功",
      input: { transcript: SAVE_FAIL_TEXT, injectedFailure: "POST from-text -> HTTP 500 with synthetic secret" },
      expected: ["失败时 from-text=1、analyze=0、草稿仍在", "重试后 from-text=2（累计）、analyze=1、顺序保存→分析"],
      actual: {
        firstFailureMessage: failureMessage,
        firstFailureDraftKept: true,
        firstFailureAnalyzePosts: 0,
        retryDraftCleared: true,
        retriedBodyMatches: saves[1].body.transcript === SAVE_FAIL_TEXT,
        retryOrderedSaveBeforeAnalyze: true,
      },
      counts: summarize(state),
    };
  } finally {
    await failureCase.close();
  }

  return {
    id: "A3-7",
    title: "导入并复盘顺序、保存失败重试、仅导入不分析",
    subcases: [orderEvidence, failureEvidence],
    unexpectedBackfillCount: 0,
    noteForImportOnly: "仅导入保存 analyze=0 的实测见 A3-1（savePosts=1, analyzePosts=0）。",
  };
}

async function scenario8(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await page.getByRole("button", { name: /开始实战录音/ }).waitFor();
    await page.getByRole("button", { name: /上传实战音频/ }).click();
    await page.getByText("拖拽实战面试音频到这里，或点击选择文件").waitFor();
    await page.getByRole("button", { name: /钉钉闪记同步/ }).click();
    await page.getByTestId("minutes-mcp-panel").waitFor();
    await callButton(page).waitFor();
    await page.getByRole("button", { name: /网页实时录音/ }).click();
    await page.getByRole("button", { name: /开始实战录音/ }).waitFor();
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);
    return {
      id: "A3-8",
      title: "三种原输入页签可按序切换",
      actual: {
        recordTabHadStartButton: true,
        uploadTabShown: true,
        mcpTabShown: true,
        returnedToRecordTab: true,
        requests: summarize(state),
      },
      unexpectedBackfillCount: 0,
    };
  } finally {
    await c.close();
  }
}

async function scenarioExtraPreviewSave(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(SAMPLE_DRAFT);
    state.mcpResponder = ({ body }) => jsonSpec(validResult(body.tool_name));
    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    const previewText = await previewLocator(page).innerText();
    assert.ok(previewText.includes("预览尚未采用；下方保存只提交编辑框里的当前草稿。"));
    assert.equal(await previewLocator(page).getByTestId("replace-warning").count(), 1);
    assert.equal(await draftValue(page), SAMPLE_DRAFT);

    await saveOnlyButton(page).click();
    await waitFor(() => fromTextPosts(state).length === 1, "预览未采用时保存已有草稿");
    await waitForDraftValue(page, "");
    const [saved] = fromTextPosts(state);
    assert.equal(saved.body.transcript, SAMPLE_DRAFT, "未采用预览时保存的必须是编辑框里的旧草稿");
    assert.notEqual(saved.body.transcript, NORMAL_TEXT);
    assert.equal(saved.body.source, "transcript_paste");
    assert.equal(analyzePosts(state).length, 0);
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.equal(await previewLocator(page).getByTestId("replace-warning").count(), 0);
    assert.equal(await previewLocator(page).getByRole("button", { name: "采用为草稿" }).count(), 1);
    await previewLocator(page).getByRole("button", { name: "采用为草稿" }).click();
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), NORMAL_TEXT);
    assert.equal(await draftSource(page), "mcp_import");
    assert.equal(fromTextPosts(state).length, 1, "采用未采用的预览后不自动保存");
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);
    return {
      id: "A2-extra-preview-save",
      title: "预览尚未采用时：保存只提交已有草稿，不把候选误提交；预览仍可显式采用",
      input: { existingDraft: SAMPLE_DRAFT, unadoptedCandidate: NORMAL_TEXT },
      expected: ["from-text 提交旧草稿且 source=transcript_paste", "预览仍保留但未自动保存；采用后只改草稿，不再 POST"],
      actual: {
        savedExistingDraftNotCandidate: saved.body.transcript === SAMPLE_DRAFT,
        savedSource: saved.body.source,
        previewPersistedAfterSave: true,
        adoptAfterSaveDidNotPost: true,
      },
      unexpectedBackfillCount: 0,
      draftOverwrittenByUnadoptedPreview: false,
      ...summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenarioStructuredJsonBlocks(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    await openMcpTab(page);
    await draftLocator(page).fill(SAMPLE_DRAFT);
    state.mcpResponder = () =>
      jsonSpec({
        tool_name: "get_transcript",
        is_error: false,
        text: `${JSON_RECORD_A}\n\n${JSON_RECORD_B}`,
        raw: {
          content: [
            { type: "text", text: JSON_RECORD_A },
            { type: "text", text: JSON_RECORD_B },
          ],
        },
    });
    await clickCallAndWait(page, state);
    await waitForError(page, MCP_TOOL_RESULT_MESSAGES["structured-json"]);
    const structuredJsonMessage = await errorText(page);
    assert.equal(structuredJsonMessage, MCP_TOOL_RESULT_MESSAGES["structured-json"]);
    assert.equal(await previewLocator(page).count(), 0, "两条 JSON 文本记录不得产生预览");
    assert.equal(await page.getByRole("button", { name: /采用/ }).count(), 0, "不得出现可采用的候选");
    assert.equal(await draftValue(page), SAMPLE_DRAFT);
    assert.equal(await draftSource(page), "transcript_paste");
    assert.equal(await noticeText(page), null);
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);

    state.mcpResponder = ({ body }) => jsonSpec(validResult(body.tool_name));
    await clickCallAndWait(page, state);
    await waitForPreviewText(page, NORMAL_TEXT);
    assert.equal(await draftValue(page), SAMPLE_DRAFT, "正常文本块仍走原预览路径，不自动回填");
    await previewLocator(page).getByRole("button", { name: "取消" }).click();
    await waitForNoPreview(page);
    assert.equal(await draftValue(page), SAMPLE_DRAFT);
    assert.equal(fromTextPosts(state).length, 0);
    assert.equal(analyzePosts(state).length, 0);
    assertCleanNetwork(state, c.pageErrors);

    return {
      id: "A-01-json-blocks",
      title: "两个独立 JSON 文本块被拒绝；正常文本块仍能生成预览",
      input: { jsonBlocks: [JSON_RECORD_A, JSON_RECORD_B], existingDraft: SAMPLE_DRAFT, normalText: NORMAL_TEXT },
      expected: ["逐块 JSON 或跨块单 JSON 整次拒绝为 structured-json", "不产生可采用预览、不改草稿/来源、不保存/分析", "普通文本块仍成功预览"],
      actual: {
        rejectedMessage: structuredJsonMessage,
        previewAfterJsonPair: 0,
        draftAfterJsonPair: SAMPLE_DRAFT,
        sourceAfterJsonPair: "transcript_paste",
        normalPreviewStillWorks: true,
        candidateCannotBeAdoptedFromJsonPair: true,
      },
      unexpectedBackfillCount: 0,
      draftOverwrittenByJsonBlocks: false,
      ...summarize(state),
    };
  } finally {
    await c.close();
  }
}

async function scenarioAnalysisMutex(browser) {
  const c = await openCase(browser);
  const { page, state } = c;
  try {
    const existing = makeRecord(
      { title: A02_EXISTING_TITLE, transcript: A02_EXISTING_TEXT, source: "transcript_paste" },
      1,
    );
    state.recordings.unshift(existing);
    state.nextId = 1;
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "实战面试录音与复盘中心" }).waitFor();
    await page.getByText("钉钉闪记 MCP 已连接（2 个工具）").waitFor();
    await page.getByRole("heading", { name: A02_EXISTING_TITLE }).waitFor();
    await openMcpTab(page);

    const historyAnalyze = page.getByRole("button", { name: "生成 AI 实战复盘" });
    await waitFor(async () => await historyAnalyze.isEnabled(), "历史记录 1 分析按钮就绪");
    state.analyzeDelayMs = 1000;
    await historyAnalyze.click();
    await waitFor(() => analyzePosts(state).length === 1, "历史记录 1 分析请求开始");
    assert.equal(analyzePosts(state)[0].path, "/api/minutes/recordings/1/analyze");

    await draftLocator(page).fill(A02_IMPORT_TEXT);
    await analyzeImportButton(page).click();
    const blockedMessage = "当前有复盘正在进行，请稍后重试；原草稿已保留。";
    await waitForError(page, blockedMessage);
    await page.waitForTimeout(150);
    assert.equal(fromTextPosts(state).length, 0, "反方向：历史分析已占用时不得创建新自动复盘任务");
    assert.equal(analyzePosts(state).length, 1);
    assert.equal(await draftValue(page), A02_IMPORT_TEXT);
    assert.equal(await draftSource(page), "transcript_paste");
    await waitFor(() => state.completed.analyze === 1, "历史记录 1 分析完成");
    const afterHistoryAnalyze = page.getByRole("button", { name: "重新生成 AI 复盘" });
    await afterHistoryAnalyze.waitFor();
    await waitFor(async () => await afterHistoryAnalyze.isEnabled(), "历史分析结束后按钮释放");
    state.analyzeDelayMs = 0;

    const requestMarker = state.requests.length;
    state.fromTextHold = deferred();
    const gate = state.fromTextHold;
    await analyzeImportButton(page).click();
    await waitFor(() => fromTextPosts(state).length === 1, "A-02 慢保存请求发出");
    const historyDuringSave = page.getByRole("button", { name: "重新生成 AI 复盘" });
    await historyDuringSave.waitFor();
    assert.equal(await historyDuringSave.isDisabled(), true, "保存阶段历史分析按钮必须禁用");
    const analyzeBeforeAttempt = analyzePosts(state).length;
    await historyDuringSave.dispatchEvent("click");
    await page.waitForTimeout(150);
    assert.equal(analyzePosts(state).length, analyzeBeforeAttempt, "保存期间尝试历史复盘不得触发旧分析");

    gate.release();
    state.fromTextHold = null;
    await waitFor(() => state.completed.fromText === 1, "A-02 保存返回新记录");
    await waitFor(() => state.completed.analyze === 2, "A-02 新记录自动分析完成");
    await waitForNotice(page, "AI 实战复盘报告已生成");
    const writesAfterMarker = state.requests
      .slice(requestMarker)
      .filter((entry) => entry.method !== "GET")
      .map((entry) => `${entry.method} ${entry.path}`);
    assert.deepEqual(writesAfterMarker, [
      "POST /api/minutes/recordings/from-text",
      "POST /api/minutes/recordings/2/analyze",
    ]);
    assert.equal(fromTextPosts(state).length, 1);
    assert.equal(analyzePosts(state).length, 2);
    assert.equal(analyzePosts(state)[1].path, "/api/minutes/recordings/2/analyze");
    assert.equal(state.recordings.length, 2);
    assert.equal(state.recordings[0].id, 2);
    assert.equal(state.recordings[1].id, 1);
    assert.notEqual(state.recordings[0].analysis, null);
    assert.equal(await draftValue(page), "");
    const afterAutoAnalyze = page.getByRole("button", { name: "重新生成 AI 复盘" });
    await afterAutoAnalyze.waitFor();
    await waitFor(async () => await afterAutoAnalyze.isEnabled(), "自动分析结束后互斥释放");
    assertCleanNetwork(state, c.pageErrors);

    return {
      id: "A-02-analysis-mutex",
      title: "导入并复盘互斥：已有历史分析阻断新自动任务；保存阶段锁定历史分析，仅分析新 ID 2 一次",
      input: { existingRecordId: 1, importedRecordId: 2, transcript: A02_IMPORT_TEXT, paused: "from-text Promise" },
      expected: [
        "已有历史分析时，导入并立即复盘被拒绝，不创建 from-text 或新的自动分析",
        "保存阶段历史分析按钮禁用，尝试点击不触发旧分析",
        "保存一次返回 ID 2 后，只对 ID 2 显式分析一次；完成后历史分析按钮恢复可用",
      ],
      actual: {
        reverseBlockedError: blockedMessage,
        reverseFromTextPostsAdded: 0,
        reverseAnalyzePostsAtBlock: 1,
        historyButtonDisabledDuringSave: true,
        historyClickDuringSaveAddedAnalyzePosts: 0,
        postSaveWritesAfterMarker: writesAfterMarker,
        newRecordId: 2,
        finalAnalyzeTargets: analyzePosts(state).map((entry) => entry.path),
        finalRecordIds: state.recordings.map((row) => row.id),
        historyButtonReleasedAfterAutoAnalyze: true,
      },
      unexpectedBackfillCount: 0,
      ...summarize(state),
    };
  } finally {
    state.fromTextHold?.release();
    await c.close();
  }
}

async function checkInterviewNew(browser) {
  const c = await openCase(browser);
  try {
    await c.page.goto(`${BASE_URL}/interview/new`, { waitUntil: "domcontentloaded" });
    await c.page.getByRole("heading", { name: "开始一场模拟面试" }).waitFor();
    await c.page.getByText("开始一场模拟面试").waitFor();
    return {
      route: "/interview/new",
      verification: "浏览器实测（仅 Mock 鉴权/目录接口的页面加载和首屏入口）",
      result: "通过：标题「开始一场模拟面试」可见",
      unexpectedApis: c.state.unexpectedApis,
      pageErrors: c.pageErrors,
      externalRequests: c.state.externalRequests,
      boundary: "未点击创建/开始面试；未验证真实后端、题库规划、WebSocket 全链路",
    };
  } finally {
    await c.close();
  }
}

let proofDir = "";
const requireFromHere = createRequire(import.meta.url);

let chromium;
let playwrightVersion = "";
try {
  if (process.env.PLAYWRIGHT_CORE_PATH) {
    const playwrightPackage = path.resolve(process.env.PLAYWRIGHT_CORE_PATH);
    chromium = requireFromHere(playwrightPackage).chromium;
    const pkg = JSON.parse(await fs.readFile(path.join(playwrightPackage, "package.json"), "utf8"));
    playwrightVersion = pkg.version || "";
  } else {
    chromium = requireFromHere("playwright-core").chromium;
  }
} catch (error) {
  throw new Error(
    "无法加载 playwright-core。请设置 PLAYWRIGHT_CORE_PATH 指向隔离的 playwright-core 包目录（不要联网安装）。\n" +
      String(error),
  );
}

if (process.env.OFFERBUDDY_PROOF_DIR) {
  proofDir = path.resolve(process.env.OFFERBUDDY_PROOF_DIR);
  await fs.mkdir(proofDir, { recursive: true });
} else {
  proofDir = await fs.mkdtemp(path.join(os.tmpdir(), "offerbuddy-minutes-proof-"));
}

await fs.access(CHROME_PATH);
const chromeHome = await fs.mkdtemp(path.join(os.tmpdir(), "offerbuddy-chrome-home-"));
let browser;
try {
  browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    env: { ...process.env, HOME: chromeHome },
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--metrics-recording-only",
      "--disable-features=Translate,OptimizationHints,MediaRouter",
    ],
  });
  const chromeVersion = browser.version();
  const results = [];

  for (const run of [
    scenario1,
    scenario2,
    scenario3,
    scenario4,
    scenario5,
    scenario6,
    scenario7,
    scenario8,
    scenarioExtraPreviewSave,
    scenarioStructuredJsonBlocks,
    scenarioAnalysisMutex,
  ]) {
    const result = await run(browser);
    results.push(result);
    console.log(`PASS ${result.id} ${result.title}`);
  }

  const interviewNew = await checkInterviewNew(browser);
  assert.deepEqual(interviewNew.unexpectedApis, []);
  assert.deepEqual(interviewNew.externalRequests, []);
  assert.deepEqual(interviewNew.pageErrors, []);
  console.log("PASS /interview/new 开练入口（仅 Mock 页面加载）");

  const verification = {
    meta: {
      generatedAt: new Date().toISOString(),
      baseUrl: BASE_URL,
      nodeVersion: process.version,
      chromeVersion,
      playwrightCoreVersion: playwrightVersion,
      browserMode: "system Google Chrome headless, one disposable context per scenario",
      dataMode: "all /api/** fulfilled by in-process synthetic mocks; no real backend",
      minimumTranscriptCharacters: MIN_TRANSCRIPT_CHARACTERS,
      syntheticSamples: { existingDraft: SAMPLE_DRAFT, errorText: ERROR_TEXT, validText: NORMAL_TEXT },
    },
    results,
    originalFlowCheck: {
      interviewNew,
      notes: [
        "实战复盘：A3-1..A3-8 为 Mock API 真实浏览器验证，不等同于真实后端全链路。",
        "开练：仅浏览器打开 /interview/new 并确认标题可见；完整创建/面试流程未执行。",
        "项目深挖、手撕判题、能力报告：本次未执行浏览器流程；仅对相关文件和公共入口做静态检查（见 HANDOFF）。",
      ],
    },
    allAssertionsPassed: true,
  };
  await fs.writeFile(path.join(proofDir, "verification.json"), JSON.stringify(verification, null, 2) + "\n");
  console.log("\nALL SCENARIOS PASSED");
  console.log(
    JSON.stringify(
      {
        proofDir,
        nodeVersion: process.version,
        chromeVersion,
        resultCount: results.length,
        screenshots: ["01-new-preview-replace-warning.png", "02-new-adopted-source.png", "03-new-manual-rewrite-paste-source.png"],
      },
      null,
      2,
    ),
  );
} finally {
  if (browser) await browser.close();
  await fs.rm(chromeHome, { recursive: true, force: true });
}

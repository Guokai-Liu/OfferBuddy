export const MIN_TRANSCRIPT_CHARACTERS = 10;

export type McpToolResultFailureStatus =
  | "tool-error"
  | "empty"
  | "too-short"
  | "invalid-structure"
  | "non-text"
  | "structured-json";

export type McpToolResultCandidate = {
  status: "candidate";
  toolName: string;
  text: string;
  charCount: number;
  textBlockCount: number;
  ignoredBlockCount: number;
};

export type McpToolResultFailure = {
  status: McpToolResultFailureStatus;
  toolName: string | null;
};

export type McpToolResultClassification = McpToolResultCandidate | McpToolResultFailure;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Matches the backend's Python `len(text.strip())` for the Chinese transcripts this page handles. */
export function countTranscriptCharacters(text: string): number {
  return Array.from(text.trim()).length;
}

export function isTranscriptLongEnough(text: string): boolean {
  return countTranscriptCharacters(text) >= MIN_TRANSCRIPT_CHARACTERS;
}

function isStructuredJsonText(text: string): boolean {
  const first = text[0];
  if (first !== "{" && first !== "[") return false;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) || Array.isArray(parsed);
  } catch {
    return false;
  }
}

function normalizedToolName(value: UnknownRecord): string | null {
  if (typeof value.tool_name !== "string") return null;
  const name = value.tool_name.trim();
  return name || null;
}

/**
 * Decide whether an MCP tool response is a transcript candidate.
 *
 * Rules, in order:
 * 1. `is_error` must be exactly false. Either `is_error: true` or
 *    `raw.isError: true` is a tool failure, including conflicting pairs.
 * 2. `raw.content` must be an actual array. Flat `text` without raw content
 *    blocks is rejected because it cannot be traced back to a text block.
 * 3. Only `{ type: "text", text: string }` blocks contribute text. Other
 *    block types and metadata never enter the candidate. Malformed blocks
 *    reject the whole response; mixed content is allowed with non-text
 *    blocks counted and omitted.
 * 4. A completely JSON object/array string is structured data, not a
 *    transcript candidate. This applies to every individual text block after
 *    trimming as well as the joined text (which covers JSON split across
 *    blocks). Short/empty text and non-text-only responses are rejected.
 *    Natural-language meaning is deliberately left to the human preview;
 *    this function never claims to detect every semantic error.
 */
export function classifyMcpToolResult(value: unknown): McpToolResultClassification {
  if (!isRecord(value)) return { status: "invalid-structure", toolName: null };

  const toolName = normalizedToolName(value);
  if (value.is_error === true) return { status: "tool-error", toolName };

  const raw = isRecord(value.raw) ? value.raw : null;
  if (raw?.isError === true) return { status: "tool-error", toolName };

  if (value.is_error !== false) return { status: "invalid-structure", toolName };
  if (!toolName) return { status: "invalid-structure", toolName: null };
  if (!raw) return { status: "invalid-structure", toolName };
  if (raw.isError !== undefined && raw.isError !== false) {
    return { status: "invalid-structure", toolName };
  }
  if (!Array.isArray(raw.content)) return { status: "invalid-structure", toolName };
  if (raw.content.length === 0) return { status: "empty", toolName };

  const textParts: string[] = [];
  let textBlockCount = 0;
  let ignoredBlockCount = 0;

  for (const block of raw.content) {
    if (!isRecord(block) || typeof block.type !== "string" || !block.type.trim()) {
      return { status: "invalid-structure", toolName };
    }
    if (block.type !== "text") {
      ignoredBlockCount += 1;
      continue;
    }
    if (typeof block.text !== "string") return { status: "invalid-structure", toolName };
    const blockText = block.text.trim();
    if (isStructuredJsonText(blockText)) return { status: "structured-json", toolName };
    textBlockCount += 1;
    textParts.push(blockText);
  }

  if (textBlockCount === 0) return { status: "non-text", toolName };

  const text = textParts.join("\n\n").trim();
  if (!text) return { status: "empty", toolName };
  if (isStructuredJsonText(text)) return { status: "structured-json", toolName };

  const charCount = countTranscriptCharacters(text);
  if (charCount < MIN_TRANSCRIPT_CHARACTERS) return { status: "too-short", toolName };

  return {
    status: "candidate",
    toolName,
    text,
    charCount,
    textBlockCount,
    ignoredBlockCount,
  };
}

export const MCP_TOOL_RESULT_MESSAGES: Readonly<Record<McpToolResultFailureStatus, string>> = {
  "tool-error": "工具返回失败，未生成逐字稿预览。原草稿已保留；请重试，或手动粘贴。",
  empty: "工具没有返回可用正文。原草稿已保留；请重试，或手动粘贴。",
  "too-short": "工具返回正文不足 10 字。原草稿已保留；请重试，或手动粘贴。",
  "invalid-structure": "工具返回结构异常。原草稿已保留；请重试，或手动粘贴。",
  "non-text": "工具只返回了非文本内容。原草稿已保留；请重试，或手动粘贴。",
  "structured-json": "工具返回的是结构化数据。原草稿已保留；请重试，或手动粘贴。",
};

export const MCP_TOOL_CALL_FAILED_MESSAGE =
  "工具调用失败，未读取到可用内容。原草稿已保留；请检查连接后重试，或手动粘贴。";

export const MCP_TOOL_ARGS_INVALID_MESSAGE =
  '工具参数必须是 JSON 对象（例如 {"limit": 10}）。尚未调用工具，原草稿已保留。';

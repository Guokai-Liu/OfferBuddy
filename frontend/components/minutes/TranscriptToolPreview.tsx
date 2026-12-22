import { btnCls } from "@/components/ui";
import type { McpToolResultCandidate } from "@/lib/mcp-transcript";

type TranscriptToolPreviewProps = {
  candidate: McpToolResultCandidate;
  draftHasContent: boolean;
  onAdopt: () => void;
  onCancel: () => void;
};

export default function TranscriptToolPreview({
  candidate,
  draftHasContent,
  onAdopt,
  onCancel,
}: TranscriptToolPreviewProps) {
  return (
    <section
      data-testid="tool-preview"
      aria-label="逐字稿候选预览"
      className="rounded-2xl border border-blue-200/80 bg-white/95 p-4 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900">待确认逐字稿候选</h3>
          <p className="mt-1 text-xs text-slate-500">
            工具 <span className="font-mono text-blue-700">{candidate.toolName}</span>
            <span aria-hidden="true"> · </span>
            {candidate.charCount} 字
            {candidate.ignoredBlockCount > 0 ? ` · 已忽略 ${candidate.ignoredBlockCount} 个非文本块` : ""}
          </p>
        </div>
        <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700">
          尚未采用
        </span>
      </div>

      <p className="mt-2 text-xs leading-5 text-slate-600">
        这里只确认了返回结构与文本块，是否为逐字稿请核对预览。未采用前不会保存或分析此候选；采用后来源记为「钉钉闪记 MCP」，手动改写后来源改为「逐字稿导入」。
      </p>

      {draftHasContent ? (
        <p data-testid="replace-warning" className="mt-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs font-medium text-amber-800">
          编辑框已有内容，采用会替换现有草稿。
        </p>
      ) : null}

      <pre
        data-testid="tool-preview-text"
        tabIndex={0}
        className="mt-3 max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-sm leading-6 text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
      >
        {candidate.text}
      </pre>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] leading-5 text-slate-500">
          预览尚未采用；下方保存只提交编辑框里的当前草稿。
        </span>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={onCancel} className={btnCls("secondary", "sm")}>
            取消
          </button>
          <button type="button" onClick={onAdopt} className={btnCls("primary", "sm")}>
            {draftHasContent ? "替换现有草稿并采用" : "采用为草稿"}
          </button>
        </div>
      </div>
    </section>
  );
}

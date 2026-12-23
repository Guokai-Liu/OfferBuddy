# OfferBuddy · MCP 逐字稿导入与复盘

基于 [nickhuuu/OfferBuddy](https://github.com/nickhuuu/OfferBuddy/tree/472fbbdd6b50d9eb086ffe282f17b57d1bfaa76e) 的前端二次开发，保留[上游 MIT 许可](LICENSE)。本分支聚焦实战复盘页。原项目已提供 MCP 客户端、面试编排、检索及分析服务。

另见[离线评测与复跑说明](benchmarks/offerbuddy/README.md)，涵盖评分与追问并行、GraphRAG 选题和 Trace Graph 回放。

## 为什么要先预览

在合成场景中，工具请求返回 HTTP 200，但结果带有 `is_error: true`。原页面把错误文案直接填进了用户正在编辑的逐字稿，还显示成功。另一条路径中，用户改写了工具返回的正文，保存时仍标记为 MCP 导入。

现在只有通过结构校验的文本才会进入预览。用户可以先核对再选择替换草稿，取消则保留原文。下面两张图来自 Chrome 和模拟接口，使用虚构对话。

![候选逐字稿与原草稿分别展示，替换前明确提示](transcript-preview/preview.png)

手动改写后，页面和保存请求都改用手动导入来源。

![改写后来源变为逐字稿导入](transcript-preview/edited.png)

## 设计取舍

| 可复现的问题 | 处理方式 |
| --- | --- |
| 多条 JSON 单独有效，拼接后却被当成自然语言 | [分类器](frontend/lib/mcp-transcript.ts) 分别校验原始文本块与拼接结果，过滤非文本块，拒绝工具错误、结构异常及完整 JSON 对象或数组。普通文字是否符合预期仍由用户核对。 |
| 更换工具后旧请求返回，或保存期间用户已开始下一稿 | [页面](frontend/app/minutes/page.tsx) 用请求序号使过期预览失效，通过草稿修订号和标题快照保护后续输入。显式采用后才记为 `mcp_import`，手动编辑改为 `transcript_paste`。 |
| 导入尚在保存，用户又启动了历史记录的分析 | 从保存前开始互斥，保存成功后仅分析新记录。若分析失败，可直接在已保存记录上重试。保护范围限当前页面。 |

[预览组件](frontend/components/minutes/TranscriptToolPreview.tsx) · [分类测试](frontend/__tests__/mcp-transcript.test.mjs) · [浏览器测试](frontend/__tests__/minutes-preview.e2e.mjs)

## 本地验证

使用 Node 22.20.0、Next.js 16.3.0、TypeScript 5.9.3、playwright-core 1.65.2 和 Chrome 159。先按上游说明在 frontend 准备依赖，另备本机 Chrome 与 playwright-core。将下方两个路径替换为本机实际路径。

```sh
cd frontend
node --test __tests__/mcp-transcript.test.mjs
node node_modules/typescript/bin/tsc --noEmit
PLAYWRIGHT_CORE_PATH="/path/to/node_modules/playwright-core" \
CHROME_PATH="/path/to/chrome" \
node __tests__/run-minutes-preview-e2e.mjs
```

[浏览器运行脚本](frontend/__tests__/run-minutes-preview-e2e.mjs) 会复制临时前端、运行单测、启动回环服务、拦截应用接口并输出证据目录。无需提供真实令牌。

本分支复核通过 12 项单测和 11 组浏览器场景，另检查了开练入口首屏。一次独立故障实验中，分析请求返回 503，手动重试仅向同一记录补发一次分析请求，未重复保存。测试使用合成响应，未验证真实 OAuth、MCP 服务、模型及数据库，也未覆盖其他面试流程的端到端行为。

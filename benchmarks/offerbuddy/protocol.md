# OfferBuddy B 轮本地评测协议（运行前冻结）

更新时间：2026-12-23（Asia/Shanghai）。本文件在运行任何 B1 计时、B2 `project_retrieve` 或 B3 回放前写入；之后不按结果改阈值、样本或分母。

- 签收起点：`feat/mcp-transcript-preview`，HEAD `dc679990ea399a6d7a28b9eb77efcd4c519dc17f`；上游 main 基线 `472fbbdd6b50d9eb086ffe282f17b57d1bfaa76e`。
- 运行载体：`git archive` 从签收提交提取的隔离 `R/src`（只包含 `backend/app`、`backend/graph`、`assets/guide/index.html`、`README.md`、`LICENSE`）。本模块只新增 `benchmarks/offerbuddy/`，原文件未改。
- 结果环境：Python 3.12.14（DSH 已经装好的运行时），仅使用标准库、numpy 2.3.5、pandas 3.0.1 与本机已装依赖；不安装、不下载、不联网、不启动 Web/数据库/Redis/Docker/判题沙箱。
- 全部输入是合成数据，无真实简历、真实面试记录、凭据、数据库或日志。调用模型/外部 MCP/Embedding 服务次数为 0。

## 0. 冻结输入与摘要

| 输入文件 | SHA-256 |
| --- | --- |
| `inputs/b1_input.json` | `41bdc21eefff31ad7f813dd651775e322e0f7add5a8cd4bf1867824740f3b9bb` |
| `inputs/b2_profiles.json` | `f3857b632650b2f559a48f380afa1e0c24868868d58ebc79208c666f607ea0df` |
| `inputs/b3_sessions.json` | `c4babd29d4bec5f84d65416ec673980b1ee9e614233ee5fe4e481c9b59c2d2a6` |

汇总哈希另见 `inputs/SHA256SUMS`。输入不因运行结果变化。

## 1. B1 评分与追问并行耗时

**问题与边界**：只测“评分 + 追问”两个 `chat_json_many` 任务阶段在本地模拟 I/O 下的串并行墙钟耗时差异。不是真实模型、不是整轮端到端、不是端到端响应提升，也不能写成个人对上游的贡献（Parallel 机制是原项目已有）。

**源文件位置（只读）**：`backend/app/services/interviewer_engine/runtime.py` 的 `RuntimeMixin.handle_answer` 内 `with trace_node("follow_up_and_score", ...)` 代码块（本提交并无同名独立函数）；`backend/app/services/llm/client.py` 的 `OpenAiLlm.chat_json_many`（`ThreadPoolExecutor(max_workers=min(len(calls),4))`、`[f.result() for f in futures]`）；`backend/app/prompts/interview.py` 的 `FOLLOW_UP_SYSTEM`、`SCORE_SYSTEM`。

**复用方式**：用 `ast` 从签收文件原样提取 `chat_json_many` FunctionDef 与 `follow_up_and_score` 的 `With` 节点，编译后在独立命名空间运行；只注入下述替身。记录源文件与提取节点 SHA-256。未复制改写线程池/并行算法。

**替身与测量代码（本模块新增）**：
- 不构造 `OpenAI` 客户端、不调用真实推理。用确定性 FakeChat 的 `chat_json(system,user)`：按 `time.sleep(delay_ms/1000)` 模拟 I/O；返回值是只由输入系统/用户文本的 SHA-256 和角色确定的 JSON 对象；记录每个 task 的 perf_counter_ns 开始/结束时间和完成顺序。
- `trace_node` 用无副作用的上下文管理器替身（不接观测系统）；`state` 为仅有 `session_id` 的合成对象；`self._score_context` / `self._question_context` 返回 b1 输入中的合成上下文；`self.llm.chat_json_many` 是上述从源码原样提取的方法。其余 `handle_answer` 后处理不在计时范围内。
- 输入采用上游实际的 `FOLLOW_UP_SYSTEM` / `SCORE_SYSTEM` 常量和固定的合成上下文、合成回答；两个任务的文本完全相同地喂给 serial 和 parallel。**串行对照**为新增的对比实现：用同一 FakeChat 逐条 `chat_json`，再按输入顺序返回列表；结果语义和列表顺序必须与并行一致。
- 每对：一个 serial 测量、一个 parallel 测量，同负载同输入；用 `time.perf_counter_ns` 包住即将执行的阶段代码（含原有 ThreadPoolExecutor 创建/关闭、Future 等待与线程池开销），不用预设延迟相加冒充实际值。`pair` 偶数/奇数交错（由 seed 选起始方向后交替）交换 serial/parallel 的先后次序。
- 负载：`60_60`（两任务各 60 ms）、`30_90`（follow_up 30 ms、score 90 ms）。每个负载先跑 3 对 warmup（不计），再正式 30 对；保留每对的全部原始测量，不做挑选或重跑。seed 来自 b1 输入 `20261223`。

**记录字段**：每对/每模式 `stage_start_ns`、`stage_end_ns`、`elapsed_ns`、任务开始/结束、完成顺序、返回顺序、调用次数、结果摘要、`valid_pair`。`b1_failures.jsonl` 单独记录失败；失败对不算有效对，不静默丢弃。计算 P50/P95 用 30 个有效 pair 的墙钟毫秒值（numpy `quantile(method="linear")`，即排序后的 R-7 线性插值），P50 降幅 = `(serial_p50 - parallel_p50) / serial_p50`。另报有效对数、最小/最大、调用次数一致性与结果一致性。若有效对不足或结果不一致，照常记录，不补样本。

## 2. B2 GraphRAG 与检索基线

**固定快照**：`backend/graph/mgkg-45033-active-v1.zip`，经 `graph_snapshot.read_snapshot(..., require_release=True)` 加载（验证 `schema_version==1`、`runtime_ready==true`、清单计数与 SHA-256、全 active、无 navigation 目标）；`GraphIndex(include_drafts=False)`。快照预检报告保存 manifest、ZIP/member 摘要、原始 JSONL 条数、`node_type` 计数、eligible Question 数和 canonical 组数；**不把节点标签或图边当作相关性标签**。

**上游代码复用**：`graph_retrieval.py` 的 `GraphIndex`、`GraphRetriever.project_retrieve`、`ProjectQuery`、`GraphRetrievalConfig`；`graph_snapshot.py` 的 `read_snapshot`；`graph_retrieval_runtime.py` 的纯函数 `deduplicate`、`prioritize_company(None)`、`select_quota`。因该 runtime 文件顶层 import settings，仅在导入前注入最小 `app.config.settings` 桩；不实例化 `GraphRetrievalRuntime`（其 seed/LLM/rerank 编排不执行）。`graph_seed_resolver.py` 与 `graph_reranker.py` 只读检查不调用（需要 LLM）。因此不发模型请求、不做 LLM Rerank、不做端到端简历理解。

**画像与锚点**：`inputs/b2_profiles.json` 固定 12 条虚构项目画像，4 个业务场景各 3 条（AI 模拟面试系统、智能客服系统、AI 编程助手、自然语言数据分析助手），6 对同技术栈不同业务（T1–T6，每对 concept_ids 相同且 scene_ids 不同）。每条 `scene_ids`、`concept_ids` 是**预设锚点**，由评测者在运行前指定；不是系统解析结果。`relevance_standard` 也已写入输入；**没有人工相关性标注，没有合成金标，不报 Recall/MRR/Hit@5**。如有后续人工标注，可用盲评工作表与计分器；计分器只用单元测试中的虚构标签验证，不混作实测。

**三臂**：对每条画像用同一份预设锚点、同一 seed（每对共享 seed）、同一 `now=2026-01-01T12:00:00Z`、同一配置、同一 K：`concept_only` 只传 concept_ids；`scene_only` 只传 scene_ids；`dual` 同时传两者。`GraphRetrievalConfig` 只覆盖 `final_limit=5`，其余保持上游默认（kg_candidate_limit=300、mg_candidate_limit=200、kg/mg_final_quota=60/40、max_depth=2 等）。`include_drafts=False`，`asked_question_ids=()`、`asked_question_norms=()`、`exclude_question_ids=()`、`history={}`、company=None。**固定的是快照、配置、过滤/去重规则、候选上限、seed 与 K；路由输入不同导致三臂的实际候选池不同是其处理变量，不按臂调参。** 上游的 canonical identity 合并、禁用/draft 过滤与配额分配照原样；取得 `project_retrieve` 的 `candidates` 后，再套用真实 `graph_retrieval_runtime.deduplicate` → `prioritize_company(None)` → `select_quota(final_limit=5, has_scene)`，与生产后处理一致（不做角色过滤、不做 LLM Rerank），最终取该次配额选择的 Top-5。实际候选池/去重后池规模/selected_count/stop_reason/trace 全记录；未满 K 照实记 `selected_count` 与缺口。

**TF-IDF 外部对照**：在已装环境无离线语义向量模型/推理库、项目归档内也无模型文件，故不测语义向量对照（明确标未测）。按任务书用可运行字符 n-gram TF-IDF 余弦基线，明确称“词项检索”，不冒充稠密语义向量：文档为全部 23013 个 eligible Question 的 `name`，查询为该画像的 `profile_text`；字符 n-gram 长度 2–4（去空白标点、casefold），sublinear TF、smooth IDF、L2 范数，cosine；ties 按 question_id 升序；K=5。它是独立的词项检索基线，不读取图边、锚点或检索输出生成标签。

**输出指标（无标签）**：每臂每画像 Top-5 列表（canonical id、题面、channels、direct_scene、score、path 摘要、selected_count、candidate_pool 数）；汇总 `selected_count`/满 K 的画像数、`unique_question_ids` 数、Top-5 三臂两两重合数与 Jaccard（按画像）以及三臂并集覆盖数、dual 独有候选数；记录输入与实际候选池统计。全部仅称覆盖/重合/案例，不称召回率或效果提升。再生成一份盲评工作表：每画像把三臂 Top-5 去重并集匿名乱序，隐藏臂名、排名、路径与原始题号，留空 `relevant` 列；单独保存 join key，便于未来人工标注后重算。案例选择仅用于解释结构差异（例如 dual 的 3+2 配额或 scene direct 路径），不假装已判定相关性。

## 3. B3 Trace Graph 跨会话追问

**入口与边界**：只使用 `backend/app/services/tg_graph.py` 的真实 `TraceGraphStore.ingest_chain`、`retrieve`、`record_trigger`，对象显式传 `R/proof` 下的临时 JSON 路径（每轮从空图开始）；不碰生产 `data/tg_graph.json`。只在导入该模块时为 `app.config.settings` 提供最小只读桩（`tg_graph_path` 指向不用的合成路径），实际调用始终传临时 path；不读真实 settings/.env。检查生产调用点（`interviewer_engine/retrieval.py` 的 `ingest_chain`/`retrieve` 与 `runtime.py` 的 `record_trigger`）：候选生成写入不等于曝光也不等于采用，`retrieve` 的 `presented_count` 是曝光，只有实际采用历史候选后才 `record_trigger` 增加 `hit_count` 并产生 `OBSERVED_NEXT` 有向边。

**输入与回放**：`inputs/b3_sessions.json` 冻结 19 个会话、3 个业务情境（智能客服退款、AI 编程助手代码修复、数据分析指标归因；冷节点另用独立预设锚点）、26 个追问机会。按列出顺序回放，每个会话开始前读取 JSON 历史节点集合；历史 seed 阶段按时机 ingest，测试会话没有预导入未来节点。每个机会先调用 `retrieve(scene/concept锚点, max_depth=2, max_nodes=12, session_id=当前场)`，记录召回节点 IDs；再执行数据集给定动作：`new`（新生成并采用，不写 TG）、`adopt_history`（所选 slot 必须在召回集合且来自先前会话，然后 `record_trigger(probe, session_id, previous=本场上一个实际采用节点或 None)`）、`repeat_history`（同场同节点重复触发，仍走 `record_trigger` 以验证幂等）、`none`（不采用）。`record_trigger` 的 previous 仅在同一场/同一业务情境的最后一个实际采用节点存在时传入，和上游运行时规则一致。**采用动作是脚本预设，不是模型或用户选择；不统计/宣传真实复用率。**

**统计定义**：`opportunities`=26；`recall_history_candidate_opportunities`=当前 retrieve 返回至少一个历史节点的机会数；`valid_adoptions_total`=首次有效采用总数（新生成采用 + 首次历史节点采用），同场同节点重复不新增；`history_adoptions`=满足先前会话 + 当前实际召回 + 被采用且同场未计数过的历史节点数；`duplicate_events`=同场同节点重复触发数；`edge_changes`=`OBSERVED_NEXT` 边前后差与新边列表。另外单列 `exposure`（retrieve 造成的 presented_count 增量）、每场 `history_node_ids_before`、每机会的 `hit_count` 增量与边变化。绝不把 `hit_count` 除以调用/机会数当复用率。核实所有 OBSERVED_NEXT 边与每场实际采用顺序的相邻对完全一致（忽略同节点重复），并记录异常（若有）。冷节点过滤通过 5 个不同历史会话的曝光（0 次采用）后第 6 次于 retrieve 中被过滤来验证。

## 4. 运行顺序、失败处理与产出

1. 先 `validate_inputs.py` 校验三个 JSON、SHA-256、锚点类型。任何失败直接中止，不产出成绩。
2. `run_all.py --output <R/proof>` 依次运行 B1 → B2 → B3；每项独立 catch 并写 `errors.json`，某项失败不编造数字，其余项仍可交付；`summary.json` 显式写 `status=error` 与原因。缺失模型标 `not_tested`，无标签不写 Recall。
3. 产出：`b1_runs.jsonl`（30 对/负载，含空/错行分开）、`b1_failures.jsonl`、`b1_summary.json`；`b2_snapshot_preflight.json`、`b2_top5.jsonl`、`b2_runs.jsonl`、`b2_summary.json`、`b2_blind_worksheet.tsv`、`b2_worksheet_key.json`、`b2_overlap.jsonl`；`b3_trace.jsonl`、`b3_sessions_before.jsonl`、`b3_summary.json`；`summary.json`、`short_report.md`、`input_sha256.json` 与 `source_manifest.json`。原证据/输入不改。
4. 单项自测：`python -m unittest discover -s benchmarks/offerbuddy/tests -v`，测试只用虚构小样本；B2 计分器的测试标签与实测彻底分开。
5. 环境/运行命令记录到 `summary.json`（Python 版本、平台、CPU 数、perf_counter 频率说明、seed、实际命令）。不开始任何真实服务；跑完停止。

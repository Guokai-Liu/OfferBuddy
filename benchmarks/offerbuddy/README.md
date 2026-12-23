# OfferBuddy 离线评测

这个模块复用 [nickhuuu/OfferBuddy](https://github.com/nickhuuu/OfferBuddy) 已有的面试编排、图检索与追问记录逻辑，增加可复跑的对照实验、合成输入和计分测试。评测基于 [Fork 中的 dc67999](https://github.com/Guokai-Liu/OfferBuddy/commit/dc679990ea399a6d7a28b9eb77efcd4c519dc17f)，与[逐字稿导入功能](../../HANDOFF.md)分开运行。

## 本地结果

| 实验 | 对照方式 | 一次本地运行的结果 |
| --- | --- | --- |
| B1 评分与追问决策 | 两路模拟 I/O 各 60 ms，30 对串并行样本 | 阶段耗时中位数从 126.946 ms 降至 65.215 ms，下降 48.63% |
| B1 负载不均时 | 两路分别为 30 ms、90 ms，30 对样本 | 阶段耗时中位数从 127.111 ms 降至 94.148 ms，下降 25.93% |
| B2 GraphRAG 选题 | 12 条合成画像，分别按知识点、场景、双路检索 | 汇总各画像 Top-5 后，三种方法分别得到 30、57、58 道不同题目 |
| B3 Trace Graph 回放 | 按时序回放 19 场合成面试中的 26 次追问机会 | 24 次有历史候选，6 条追问顺序边与脚本实际采用的顺序一致 |

### 如何解读

- **B1** 通过 AST 提取上游的 `follow_up_and_score` 代码块和 `chat_json_many` 方法。用定时等待模拟模型调用，保留原线程池逻辑。每组预热 3 对，再交替执行串行和并行路径，核对调用次数、结果摘要及返回顺序。降幅按两种模式的阶段耗时中位数计算。没有测试模型推理或整轮面试延迟，计时会随机器负载变化。
- **B2** 使用仓库内的 23,013 道题目。6 对画像各自共享知识点锚点和随机种子，业务场景不同。协议中的配对以知识点 ID 为准，画像文字中的技术栈可以有差异。锚点由输入指定。题目去重数量反映多样性，无法据此判定相关性。另有字符 n-gram TF-IDF 词项基线。未运行语义向量检索、模型重排或人工标注。
- **B3** 使用独立的临时追问图，分别记录曝光、采用、重复事件和冷节点过滤。脚本预设了 12 次采用历史追问、7 次采用新追问，不能推算真实用户复用率。

## 在仓库根目录复跑

使用已安装 NumPy 和 pandas 的 Python 3.12 环境。无需启动应用、数据库或外部模型服务。以下命令适用于 macOS 和 Linux。

```bash
python -m unittest discover -s benchmarks/offerbuddy/tests -v
OUT="$(mktemp -d)" && python -m benchmarks.offerbuddy.run_all --output "$OUT"
printf '%s\n' "$OUT"
```

每次显式指定全新的输出目录。默认路径是仓库上一级的 `proof/`，复用目录会覆盖同名产物，B3 会重建临时图。[原始协议](protocol.md)中的 `R/src` 对应仓库根目录，`R/proof` 对应本次的 `$OUT`。程序异常时请检查 `summary.json` 的 `status` 和 `errors.json`，部分完成时汇总状态为 `partial`。

- `input_sha256.json` 和 `source_manifest.json` 记录协议、[合成输入](inputs/)和相关上游文件的摘要。
- `b1_runs.jsonl`、`b2_top5.jsonl`、`b3_trace.jsonl` 分别保存逐对计时、逐题排名和追问事件。
- `b2_blind_worksheet.tsv` 隐去方法和名次。仅在人工逐行填完 `relevant`（0 或 1）后，使用下方命令计算候选池内的 Recall@5 与 MRR@5。单测中的标签仅用于核对计分逻辑。

```bash
python -m benchmarks.offerbuddy.score_b2_labels \
  --labels "$OUT/b2_blind_worksheet.filled.tsv" \
  --proof-dir "$OUT"
```

输出可能含本地路径和盲评映射表，请将原始结果保留在本机。

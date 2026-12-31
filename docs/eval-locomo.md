# LoCoMo eval（in-repo 回归卡口）

> 定位：**已落地**的实现文档。把 LoCoMo（`snap-research/locomo`，`data/locomo10.json`）接进仓库，
> 用真实 harness + memory 跑一遍，**逐题列出 judge 的 review 结果**（不汇总分数），改完代码后
> 与 baseline 逐题比对，判定是"优化"还是"退化"。
>
> 关联：`docs/memory.md`（被评测对象）、`docs/eval-harness.md`（早期通用 eval 设计，未落地，
> 2026-10-20 停）、`docs/testing.md`（代码正确性测试，与本文互补）。

---

## 1. 测什么、不测什么

只测 **harness + memory** 这条链路，其它变量一律拿掉：

| 维度 | eval 里的取值 |
| --- | --- |
| system prompt | **无**（不传 `system_prompt`，不读 `Agent.md` / 人设） |
| 工具 | 只有 `recall`（`tools::RecallTool`） |
| skills / todo / subagent | 不装配 |
| 上下文压缩 | **双重关闭**：`compaction_instruction: None` + `context_window_tokens: None` |
| 记忆合并（consolidate） | 只逐日 `curate`，不触发 `consolidate` |
| 检索 | 与产品同一条路径：`AgentFactory::memory_runtime()`（BM25 + 可选向量，RRF） |
| 注入 | **关掉**：不挂 `MemoryContextProvider`，模型只通过 `recall` 工具感知记忆 |
| 评审 | LLM-as-judge 一次 `Agent::complete`（tool-less 单发，temperature 0），语义判对错 |

QA 回合的 `ModelConfig` 单独构造（`qa_model_config`）：沿用 provider 的 endpoint / 凭据 / 模型，
但 `stream=false`、`thinking=false`、`temperature=1.0`、`max_output_tokens=1000`、`context_window_tokens=None`
——对齐官方 `run_chatgpt` 的生成参数。

**为什么要有 judge**：官方分是词面 F1，正确答案换个说法（`2023-05-07` vs `7 May 2023`）就是 0 分。
所以每题另外让 judge 看 `question + gold answer + prediction`，回 `CORRECT` / `INCORRECT`（第二行
一句理由），记进 `items[].review`。judge 的 `ModelConfig` 是 `judge_model_config`（同 endpoint，
`temperature=0`、`max_output_tokens=300`、无 compaction）。judge 调用失败或解析不出结论只写
stderr、该题 `review` 为 `null`，不算 run 失败。

**报告不做分数聚合**：`report.json` 里没有 `scores` 块，终端汇总也只逐题打印 review
（`question` / gold / model 答案 / `CORRECT`-`INCORRECT` / reason），不打印总体分或分类分。
官方 F1 的移植（`eval/score.rs`）仍在，但每题只作为一个原始字段 `score` 留在 `items` 与 out-file
里（为了 out-file 能喂官方脚本），不参与汇总。门禁改为**逐 case 比对**：baseline 里判 `CORRECT`
的题在当前 run 判成 `INCORRECT` 即退化；任一侧没有 judge 结论的题跳过。

## 2. 怎么跑

```sh
cargo eval locomo --dataset /tmp/locomo-probe/data/locomo10.json --sample conv-26 \
    [--max-sessions N] [--max-qa N] [--out DIR] [--reset] \
    [--config-root DIR] [--baseline report.json]
```

- 数据落在 `<out>/<sample_id>/`：`store/`（product 布局的 data_root：`memory/` 记忆根、
  `workspaces/<uuid>/sessions/` 会话 jsonl）、`workspace/`、`report.json`、`<model_key>_outputs.json`。
- 模型凭据从 `--config-root`（默认 `~/.reinsman`）的 `config.toml` 读，**env 层（`.env` 的 `LOCAL_*`）
  优先级更高**——报告里记的实际 `model` / `base_url` / `protocol` 就是生效值。
- 退出码：`0` 正常、`1` 门禁退化（有题从 `CORRECT` 变成 `INCORRECT`）、`2` 失败。
- 另外两个调试子命令：`porter`（stdin 逐词 stem）、`score`（stdin 逐行 JSON `{category, prediction,
  answer}`，输出分数；用于与官方 `evaluation.py` 直接 diff）。

## 3. 一次 run 干了什么

1. **解析数据集**（`eval/locomo/mod.rs`）：把 `conversation` 拆成 `Day { number, date_time, turns }`，
   把 `qa` 解析成 `QaItem { question, answer, evidence, category, adversarial_answer }`。
2. **入库**（`ingest`）：每一天写成 `<sessions_dir>/session_NN.jsonl`（第一条 `Message::User` 是日期/双方
   头 `[Day N | ISO (date_time),] Conversation between A and B.`，之后每 turn 是 `[dia_id] speaker: text`；
   `speaker_a` → `User`、`speaker_b` → `Assistant`），并写 `.title`。
   日期进正文是因为 jsonl 里没有时间戳字段（官方也用 `CONV_START_PROMPT` 把日期写在对话开头）。
3. **逐日 curate**：调真实的 `AgentFactory::curate(&messages, "<name>.jsonl", &model_config)`，
   把 `source` 写成 `<file>#turn:N`，进记忆。
4. **QA**（`answer_one`）：`runtime.set_query(question)` → `prefetch_query_vector()` →
   `Agent::builder().model_config(qa_config).tools(recall)`（**不挂 `context_provider`**）→
   `run_stream(prompt)`，prompt 来自 `prompts/eval_qa.md`（cat 5 用 `eval_qa_abstain.md`）；两个
   prompt 都只告诉模型「有 `recall` 工具，需要就调」，不再提「随请求附带的 memory context」。
5. **每题官方分**（`eval/score.rs`，官方 `evaluation.py` 的移植）：cat1 `f1`、cat2/3/4 `f1_score`
   （cat3 先取 `answer.split(';')[0]`）、cat5 只查是否含 `no information available` /
   `not mentioned`。只作为每题的原始字段 `score` 留存，**不做任何汇总**。
6. **召回率**：`context` = 确定性 top-3 召回（`runtime.recall(question, 3)`）命中的条目 + 模型自己经
   `recall` 工具拉到的条目，都经 `TurnMap` 把 `source`（`session_NN.jsonl#turn:K`）映射回 `dia_id`，
   与 `evidence` 求交 ——即官方 `recall_acc` 的 `ev in context` 分支。注入关掉后这只是独立度量。
7. **judge**：每题一次 `Agent::complete`（`prompts/eval_judge.md`），`parse_verdict` 取第一行
   `CORRECT` / `INCORRECT`（先查 `INCORRECT`，因为它含 `CORRECT`）与余下的 reason。
8. **报告 + 门禁**（`eval/locomo/report.rs`）：`report.json` 里记 `harness`（模型 / 协议 /
   curator_model / judge_model / temperature / max_output_tokens / thinking / compaction / injection /
   embedding 是否启用）、`memory`、`gate`（与 baseline 逐 case 比 review 结论，列出退化的题）、
   `items`（逐题，含 `review` 与原始 `score`）；**没有 `scores` 聚合块**。终端汇总只逐题打印
   review 结果。同时写官方 out-file 形状的 `<model>_outputs.json`（`<model>_prediction` /
   `<model>_context` / `review`），可直接喂官方 `evaluation_stats.py`。

## 4. 已验证（一手，2026-12-31）

- **移植对齐**：`porter` 对 LoCoMo 全文切出的 11621 个 ASCII 词 + Porter 经典词表，与 nltk
  `PorterStemmer` 逐词比对 **0 diffs**；`score` 对真实 LoCoMo 答案抽 500 组，与官方
  `evaluation.py` 的 `f1` / `f1_score` 比对 **0 diffs**。
- **smoke**：`--sample conv-26 --max-sessions 2 --max-qa 3` 端到端跑通（curate → 记忆落盘 → QA → report +
  out-file），`--max-sessions 1 --max-qa 1 --reset` 复跑确认 `memory.curator_written` 计数正确。
- **eval 单测**：11 个通过（含 `parse_verdict`、门禁逐 case review 比对：退化标记 / 两侧未判跳过）。

## 5. 已知缺口 / 待定

- 官方 `eval_question_answering` 把整段 prompt 作为**一条 system 消息**发出；我们走 `Agent::run_stream`
  的 user 消息。措辞是 eval 侧的 `prompts/eval_qa*.md`（现已改为「有 `recall` 工具」），与官方
  `QA_PROMPT` 不逐字相同。
- judge 与 QA 用同一个模型（同 endpoint），既当考生又当判卷；判定口径以 judge 的 per-case review 为准。
- judge prompt 是 eval 侧自拟（`prompts/eval_judge.md`），未与任何第三方 judge 对齐校准。
- 缺少 `answer` 的样本（cat5 与少数异常项）在 out-file 里写 `null`，官方 python 脚本未验证能接受。
- `harness.embedding=true` 只说明配了 embedder；某次 run 里向量腿是否真有召回要看 stderr 的
  `[memory:debug]` 行。
- 全量（10 sample / 272 session / 1986 QA）尚未跑；还没有 baseline 文件。
- 不支持 `--resume`（中途失败只能 `--reset` 重跑）。

# #14 流式累计输出的最终文件写入

- 基线：`4b317da004de2d28e88e04c2ce5f7b4e352fd1da`（`/Users/svan/1developspace/pi-extensions/pi-thingking-loop-guard`）
- 候选：本分支 worktree（`/Users/svan/orca/workspaces/pi-thingking-loop-guard/bug-patrol-batch4-loopguard`）
- 环境：macOS Darwin arm64，Node `v26.15.1`，验证脚本固定 `WIDTH=1000`
- 样本：`samples/14-size100k-chunks200.jsonl`、`samples/14-input-sample.txt` 等由验证脚本生成；`14-input-sample.txt` 与共享证据目录同名样本 sha256 一致：`1d164e35fa1070815681aa9b7124c493af0067e7d20ab1114c9d6bdb3fa55be4`。事件明细 jsonl 含每次实测耗时与写入指标，因此基线与候选各自运行会产生不同的明细数值，生成规则与输入文本相同。

## 修改

- `ensureFullResultFile` 在 partial（未结束）状态不创建/重写 `compact-transcript-full/*.txt`，只在非 partial 的最终结果到达时写一次完整文件。
- `applyResult` 缓存同一 `ToolInfo` 上同一份 `rawText`/`failed`/`isPartial` 的显示计算结果，避免一次更新路径内多次全文扫描。
- 保留短输出不落盘、累计 partial 预览文本/行数/字符数与 running 标记。

## 复跑命令

```sh
cd /Users/svan/orca/workspaces/pi-thingking-loop-guard/bug-patrol-batch4-loopguard
EVID=/Users/svan/orca/workspaces/pi-extensions/bug-patrol-validation-orchestrator/svan-pi-extensions/.rope/issues/bug-patrol-validation/evidence/loopguard
EXP=$PWD/experiments/bug-patrol-batch4-loopguard
BASELINE_CHECKOUT=/Users/svan/1developspace/pi-extensions/pi-thingking-loop-guard

# baseline（结果保存为 baseline-14-partial-results.json）
LOOPGUARD_BASELINE="$BASELINE_CHECKOUT" LOOPGUARD_OUT="$EXP/#14/results" LOOPGUARD_SAMPLES="$EXP/#14/samples" \
  node "$EVID/scripts/run-14-partial.mjs"
mv "$EXP/#14/results/14-partial-results.json" "$EXP/#14/results/baseline-14-partial-results.json"

# candidate（结果保存为 candidate-14-partial-results.json）
LOOPGUARD_BASELINE="$PWD" LOOPGUARD_OUT="$EXP/#14/results" LOOPGUARD_SAMPLES="$EXP/#14/samples" \
  node "$EVID/scripts/run-14-partial.mjs"
mv "$EXP/#14/results/14-partial-results.json" "$EXP/#14/results/candidate-14-partial-results.json"

# Pi partial 语义对照
LOOPGUARD_OUT="$EXP/#14/results" node "$EVID/scripts/verify-pi-partial-semantics.mjs"
```

## 结果摘要

| 场景 | 事件数 | 写入次数 baseline→candidate | 累计写入字节 baseline→candidate | 事件路径耗时 ms baseline→candidate | 最终文件逐字节一致 |
|---|---:|---:|---:|---:|---|
| size100k-chunks1 | 2 | 1→1 | 100,000→100,000 | 11.25→8.33 | true / true |
| size100k-chunks10 | 11 | 10→1 | 550,000→100,000 | 35.05→21.29 | true / true |
| size100k-chunks50 | 51 | 50→1 | 2,550,000→100,000 | 136.53→81.47 | true / true |
| size100k-chunks200 | 201 | 199→1 | 10,049,500→100,000 | 842.65→288.93 | true / true |
| chunks20-size10k | 21 | 19→1 | 104,500→10,000 | 6.81→3.76 | true / true |
| chunks20-size100k | 21 | 20→1 | 1,050,000→100,000 | 61.12→31.79 | true / true |
| chunks20-size500k | 21 | 20→1 | 5,250,000→500,000 | 319.20→163.25 | true / true |

- 核心 100 KB/200 块场景：写入次数 -99.5%，累计写入字节 -99.0%，耗时 -65.7%，最终文件与输入逐字节相同。
- 详细结果：`results/baseline-14-partial-results.json`、`results/candidate-14-partial-results.json`、`results/14-pi-semantics.json`。
- 自动化回归：`tests/collapsed-state.test.ts` 新增流式 partial 不落盘、最终文件逐字一致与预览语义测试。

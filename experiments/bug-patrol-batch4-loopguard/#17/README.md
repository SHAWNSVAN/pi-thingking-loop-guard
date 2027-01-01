# #17 大 diff 展开路径先裁剪再高亮

- 基线：`4b317da004de2d28e88e04c2ce5f7b4e352fd1da`
- 候选：本分支 worktree
- 环境：macOS Darwin arm64，Node `v26.15.1`，验证脚本固定 `WIDTH=140`
- 样本（基线与候选共用，sha256 运行前后一致）：
  - `samples/17-large.diff`：693,019 B / 1001 行 / 501 split 行，sha256 `0b0a04411c82997354ea2a346f60b69861f305e93540bd11c64636b74cb9b381`
  - `samples/17-large-nolcs.diff`：sha256 `fe605292bcf40a2e26c78f8332c58c5b38c6e20f37713d6f51fc30f898a2b679`
  - `samples/17-normal.diff`：sha256 `d905bb94616d20e700a94780daef395ba196eb90684465b4bf5ef521854a9dc9`

## 修改

- `renderParsedDiff` 先按既有 `MAX_EXPANDED_DIFF_LINES = 30` 计算可见行数（超限保留前 29 行 + 1 行省略提示），只对可见 split 行或与可见行相关的行对构建行内 LCS 高亮，再生成可见行并追加既有省略提示。
- 保留 split/unified/compact/summary 各宽度模式、行号宽度与既有截断提示文本。

## 复跑命令

```sh
cd /Users/svan/orca/workspaces/pi-thingking-loop-guard/bug-patrol-batch4-loopguard
EVID=/Users/svan/orca/workspaces/pi-extensions/bug-patrol-validation-orchestrator/svan-pi-extensions/.rope/issues/bug-patrol-validation/evidence/loopguard
EXP=$PWD/experiments/bug-patrol-batch4-loopguard
BASELINE_CHECKOUT=/Users/svan/1developspace/pi-extensions/pi-thingking-loop-guard

# baseline 重复 3 次
for r in 1 2 3; do
  LOOPGUARD_BASELINE="$BASELINE_CHECKOUT" LOOPGUARD_OUT="$EXP/#17/results" LOOPGUARD_SAMPLES="$EXP/#17/samples" \
    node "$EVID/scripts/run-17-diff.mjs"
  if [ "$r" = 1 ]; then mv "$EXP/#17/results/17-diff-results.json" "$EXP/#17/results/baseline-17-diff-results.json";
  else mv "$EXP/#17/results/17-diff-results.json" "$EXP/#17/results/baseline-17-diff-results-$r.json"; fi
done

# candidate 重复 3 次
for r in 1 2 3; do
  LOOPGUARD_BASELINE="$PWD" LOOPGUARD_OUT="$EXP/#17/results" LOOPGUARD_SAMPLES="$EXP/#17/samples" \
    node "$EVID/scripts/run-17-diff.mjs"
  if [ "$r" = 1 ]; then mv "$EXP/#17/results/17-diff-results.json" "$EXP/#17/results/candidate-17-diff-results.json";
  else mv "$EXP/#17/results/17-diff-results.json" "$EXP/#17/results/candidate-17-diff-results-$r.json"; fi
done

# 基线/候选渲染输出逐行对比
LOOPGUARD_BASELINE="$BASELINE_CHECKOUT" LOOPGUARD_CANDIDATE="$PWD" \
  LOOPGUARD_OUT="$EXP/#17/results" LOOPGUARD_SAMPLES="$EXP/#17/samples" \
  node "$EXP/#17/compare-render.mjs"
```

## 结果摘要（large 样本，width=140，各轮为脚本内 3 次 fresh render 的中位数）

| 轮次 | 基线 fresh render ms | 候选 fresh render ms |
|---|---:|---:|
| 1 | 1532.22 | 82.41 |
| 2 | 4593.24 | 80.61 |
| 3 | 2783.65 | 81.34 |
| 中位数 | 2783.65 | 81.34 |

- 候选相对基线中位数耗时约 -97.1%（约 34× 加速）；可见输出行数均为 30（29 行内容 + `… (472 more diff lines)` 省略提示）。
- 逐行渲染对比：`results/render-compare.json`，normal/large 在 width 140、plain 与带 ANSI 标签主题下均 `equal: true`；large 前 30 行与截断提示的逐行 sha256 一致（plain `52fdaa0a…767dfe`，styled `f48be9b3…549763`）。
- 详细每轮结果：`results/baseline-17-diff-results.json`、`-2.json`、`-3.json`、`results/candidate-17-diff-results.json`、`-2.json`、`-3.json`。
- 自动化回归：`tests/structured-diff.test.ts` 新增 400 对长行大 diff 的裁剪、省略提示、可见行高亮与耗时上限测试。

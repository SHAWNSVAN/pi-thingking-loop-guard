# #15 弹窗期间配置损坏与写入失败

- 基线：`4b317da004de2d28e88e04c2ce5f7b4e352fd1da`
- 候选：本分支 worktree
- 环境：macOS Darwin arm64，Node `v26.15.1`；每个场景独立子进程，临时目录作为 `PI_CODING_AGENT_DIR`，`chmod 0444` 触发 `EACCES`

## 修改

- 新增 `readJsonObjectFile` 区分缺失（`ENOENT`）、合法 JSON 对象与损坏/无法读取，损坏不再当成空对象。
- 设置弹窗接受时若 `settings.json` 已损坏或不可读：不写文件，原字节保留，`ui.notify(..., "warning")` 告警。
- 拒绝时保存 `settingsNagDismissed`：若 `compact-transcript.json` 已损坏或不可读，不写文件，保留原字节并告警；写入失败捕获 `EACCES` 等错误并告警，不产生未处理 rejection；合法文件保留原键，缺失文件正常创建。

## 复跑命令

```sh
cd /Users/svan/orca/workspaces/pi-thingking-loop-guard/bug-patrol-batch4-loopguard
EVID=/Users/svan/orca/workspaces/pi-extensions/bug-patrol-validation-orchestrator/svan-pi-extensions/.rope/issues/bug-patrol-validation/evidence/loopguard
EXP=$PWD/experiments/bug-patrol-batch4-loopguard
BASELINE_CHECKOUT=/Users/svan/1developspace/pi-extensions/pi-thingking-loop-guard

LOOPGUARD_BASELINE="$BASELINE_CHECKOUT" LOOPGUARD_OUT="$EXP/#15/results" \
  node "$EVID/scripts/run-15-config.mjs"
mv "$EXP/#15/results/15-config-results.json" "$EXP/#15/results/baseline-15-config-results.json"

LOOPGUARD_BASELINE="$PWD" LOOPGUARD_OUT="$EXP/#15/results" \
  node "$EVID/scripts/run-15-config.mjs"
mv "$EXP/#15/results/15-config-results.json" "$EXP/#15/results/candidate-15-config-results.json"
```

## 结果摘要

| 场景 | 基线 | 候选 |
|---|---|---|
| `settings_corrupt_before_accept` | 损坏字节被覆盖为推荐配置 50 B，无告警 | 保留损坏原字节 24 B，`warning` 告警，无未处理异常 |
| `settings_write_failure_accept` | 原字节保持，但产生 1 个未处理 `EACCES` rejection，无告警 | 原字节保持，无未处理异常，`warning` 告警 |
| `plugin_malformed_decline` | 损坏字节被覆盖为 35 B，无告警 | 保留损坏原字节 27 B，`warning` 告警，无未处理异常 |
| `plugin_write_failure_decline` | 原字节保持，但产生 1 个未处理 `EACCES` rejection，无告警 | 原字节保持，无未处理异常，`warning` 告警 |
| `settings_accept_control` | 保留主题/自定义键并追加推荐键（85 B） | 相同（85 B） |
| `plugin_valid_decline` | 保留业务键并写入 `settingsNagDismissed: true`（102 B） | 相同（102 B） |
| `plugin_missing_decline` | 创建包含 `settingsNagDismissed: true` 的文件（35 B） | 相同（35 B） |
| `settings_absent_at_startup` / `settings_malformed_at_startup` / `settings_valid_recommended` | 未弹窗、字节不变 | 未弹窗、字节不变 |

- 详细原始字节（base64/utf8）、通知与未处理异常记录：`results/baseline-15-config-results.json`、`results/candidate-15-config-results.json`。
- 自动化回归：`tests/config-write.test.ts` 覆盖两处坏配置保留原字节并告警、两处写失败无未处理 `EACCES` 且告警、合法设置与合法插件配置保存、缺失插件配置创建。

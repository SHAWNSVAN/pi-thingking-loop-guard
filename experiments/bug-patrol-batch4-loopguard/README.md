# Bug Patrol 第四批 #14 / #15 / #17（pi-thingking-loop-guard）

- 基线：`4b317da004de2d28e88e04c2ce5f7b4e352fd1da`
- 候选：当前分支 worktree
- 环境：macOS Darwin arm64，Node `v26.15.1`，`@earendil-works/pi-coding-agent` `1.11.0`
- 各子项命令、环境变量、样本与结果：
  - `#14/README.md` + `#14/results/` + `#14/samples/`
  - `#15/README.md` + `#15/results/`
  - `#17/README.md` + `#17/results/` + `#17/samples/` + `#17/compare-render.mjs`

## 全量检查

```sh
npm run check
```

候选结果：`tests 161 / pass 161 / fail 0`（含新增 #14 流式落盘测试、#15 七场景配置读写测试、#17 大 diff 裁剪高亮测试）。

## 样本 sha256 核对

- `#14/samples/14-input-sample.txt`：`1d164e35fa1070815681aa9b7124c493af0067e7d20ab1114c9d6bdb3fa55be4`，与共享验证证据目录同名样本一致；事件明细 jsonl 包含每次实测耗时与写入指标，因此基线与候选各自运行会产生不同明细数值，输入生成规则相同。
- `#17/samples/17-large.diff`、`17-large-nolcs.diff`、`17-normal.diff` 在 baseline 与 candidate 运行前后 sha256 均未变化（见 `#17/README.md`）。

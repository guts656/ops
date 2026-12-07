# 批处理超时与结果核验

新增任务可配置以下参数，参数保存到任务并由失败主机重跑继承：

| 参数 | 默认 | 范围 | 含义 |
| --- | --- | --- | --- |
| connectTimeoutSeconds | 15 秒 | 1–120 秒 | Linux SSH 建立连接 |
| executionTimeoutSeconds | 120 秒 | Linux 1–3600 秒；Windows 1–120 秒 | 单台主机脚本执行时限 |
| fileTimeoutSeconds | 120 秒 | 1–3600 秒 | Linux 每步文件操作时限；Windows 文件执行预算 |

历史任务未保存参数时，重跑采用上述默认值。

Linux 脚本使用 GNU `timeout` 管理前台进程组，先发送 TERM，5 秒后仍未退出则发送 KILL。SSH 等待时间比执行预算多 10 秒，给远端清理和回传留出时间。目标主机缺少 `timeout` 时脚本不执行。主动脱离进程组的后台进程仍需人工核验。

本次不修改 Agent 代码、版本或结果协议，也不要求升级 Agent。Windows 脚本通过现有 `timeoutSeconds` 参数配置，保留 120 秒上限，避免长任务阻塞现有 Agent 心跳。Windows 输出读取阻塞与子进程终止问题需要修改 Agent 才能完整解决，不在本次范围内；平台侧保留回传超时和结果待确认保护。

Windows 待领取任务的时限为 5 分钟；已领取任务的回传等待时限为 `max(300 秒, 执行预算 + 60 秒)`，从领取时的任务更新时间计算。文件任务超时不保证远端 I/O 已停止。后台每 30 秒扫描一次，因此状态更新可能比截止时间晚一个扫描周期。列表和详情查询不再触发清理写入。

超时回收通过状态和更新时间比较抢占任务，避免把刚领取或刚回传的任务误标为失败。已有终态保护继续拒绝迟到回调覆盖结果；迟到结果目前不会作为独立证据保存。

`failureKind` 记录失败类别，`outcomeUnknown` 表示远端副作用需核验。执行超时、回传超时、连接中断和 API 重启中断可能显示“结果待确认”；未领取超时与连接建立失败不表示脚本已经执行。普通失败和结果待确认仍参与原有失败主机重跑流程，且需要人工确认，不自动重放。

SFTP 超时后不再自动使用 Shell 重传，以免重复写入；其他 SFTP 错误仍保留原有兼容回退。

## 部署

1. 按现有发布流程备份数据库，等待正在执行的批处理结束。
2. 执行 `npm run db:generate` 和 `npm run db:deploy`，添加目标失败类别和结果待确认字段。
3. 发布 API 与前端，Agent 保持原样。
4. 在测试主机验证正常脚本、超时脚本、长输出和断网场景，再用于生产任务。

本次开发不执行数据库迁移、不升级实际主机、不启动生产 API。调度仍以单 API 实例为部署前提，不能据此视为已完成多实例任务租约与恢复改造。

## 验证

```sh
node --import tsx tests/batch-timeout-behavior.spec.mjs
node --import tsx tests/batch-watchdog-behavior.spec.mjs
node tests/batch-job-recovery.spec.mjs
node --import tsx tests/windows-scheduled-task-installer.spec.mjs
```

UI 测试使用模拟 API，运行前启动前端；可用 `OPS_TEST_BASE_URL` 指定地址：

```sh
node tests/batch-job-recovery-ui.spec.mjs
node tests/batch-timeout-ui.spec.mjs
```

# 平台运行中心：调度与异常待办

在“平台运行状态”页签下新增三块只读信息，每 30 秒刷新。配置和操作仍在原有菜单进行。

## 每日巡检调度

- 调度扫描接入后台任务运行状态；某模板抛出执行异常时，继续处理其他模板，扫描最终标记失败并展示错误。
- 模板展示每日北京时间、下次执行、最近定时执行和最近检查结果。
- 超过下次计划时间 2 分钟未启动显示超期；未启用、未安排时间、执行中分别展示。
- 检查发现主机异常不等于调度失败；执行中不等于通过。
- 原有模板级分布式锁不变；状态跟踪不额外占用分布式锁连接。

## Plane 同步

- 展示当前进度、最近开始/结束、最近数据同步时间、实际下一次计划时间和错误。
- 沿用北京时间每日 08:00、10:00、12:00、14:00、16:00、18:00 的计划，不新增同步请求。
- 未设置收集成员或匹配方式时显示未启用。没有首次同步结果显示待首次同步。
- 部分同步产生错误时不会显示为正常。同步完成时间保存在已有 appSetting 中，不新增数据库字段。
- 最近数据同步时间可能包含部分成功，需结合错误说明判断；当前进度和调度启动状态属于当前 API 实例。

## 批处理异常待办

- 长期待审批：仍为 pending_approval 且申请时间距今至少 24 小时。
- 结果待确认：目标标记 outcomeUnknown、旧版脚本执行超时（exitCode 124），或回滚状态 unknown。排除普通成功、拒绝及待审批的执行目标，但成功目标的回滚未知仍展示。
- 数量使用数据库 count，不受列表条数影响；每类明细展示最早 50 条，页面明确提示此限制。
- 点击“查看任务”打开原批处理日志弹窗。不会自动审批、重跑、回滚，也没有将未知状态直接清除的按钮。
- 原任务状态核实更新后，待办依据状态自动变化。没有新增独立的人工确认工作流。

## 权限与部署

- 接口需要 settings:view；巡检明细还需 inspection:view；Plane 和批处理明细还需 batch:view。无对应权限时不查询、不返回相关数据。
- 没有新增数据库迁移。部署前需具备整合分支原有的巡检和批处理字段。
- 构建前端并重启后端；不需要修改 Agent。
- 原有后台任务统计是当前进程内状态，重启后重新累计；Plane 完成结果和巡检执行记录来自数据库。

## 验证

```sh
node --import tsx --test tests/operations-followups.spec.mjs tests/inspection-schedule.spec.mjs tests/inspection-data-quality.spec.mjs tests/inspection-run-quality.spec.mjs
npx tsc --noEmit
npm run build -- --configLoader runner
```

界面回归使用模拟 API，不访问生产环境：启动本地 Vite preview（127.0.0.1:4187），执行 `node tests/operations-followups-ui.mjs`，需要已安装 Microsoft Edge。

基线后端类型检查存在 12 条已有错误，涉及 hostResourceMonitorRules、hosts、selfHealing、agentInstaller、selfHealingEvaluator 和 alert 类型；相同命令对比本次分支未新增错误。

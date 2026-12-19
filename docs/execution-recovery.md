# 执行、恢复与历史阅读

普通消息先持久化，再由服务端用同一版本快照领取队首。成功写入尝试编号后才发启动请求。请求号相同而内容不同会收到 409。历史队列需要手动确认，暂停记录保留。只有新版已授权、尚未领取且前置任务已结束的队首可以在重启后继续。原端未回号时，读取原尝试，绝不以新会话自动重试。

停止与目标暂停分开。POST 到会话的 `stop?protocol=2` 或 `goal/stop?protocol=2`，请求体携带页面看到的 clientRequestId、turnId、acceptedAt 和 attemptId。任务变化时返回 409。取消受理或连接失败时返回 202 和 pending，旧端未决时收到 409。只有明确中断才返回 stopped。执行端仍可能完成，结果按回执展示。

在原会话点“核对原任务”仅触发回查。人工放行保留原轮未决记录，允许队列继续，原操作仍可能在运行。先核对工作树、共享存储和外部动作。不要将独立对话当作文件或外部服务的隔离边界。切换旧版本前暂停新增准入，保存队列和回执，禁止用会清除未决状态的版本继续执行。

执行器可支持 `turn/start` 和 `agent/turn/start` 的 attemptId、workspaceId，以及同命名空间的 `workbench/attempt/read`。返回 attemptId、threadId、turnId、status、outcomeUnknown。执行器按本地已认证身份域及固定工作目录绑定输入，查询不返回提示词。旧端不支持查回时保持未决。该机制不保证外部服务恰好执行一次。

引用、搜索、交付定位使用 `GET /api/threads/{id}/window?around={turnId}&limit=30`，返回正文、窗口偏移和总数。原文变化时需要重选。交接预览为 `GET /api/threads/{id}/handoff-preview?provider=claude`，自动上下文与引用分别限 9000 和 60000 字。代码批注在当前页面暂存，刷新后重新选择，始终先填草稿再核对。

摘要接口的 `scope=active` 供受控试验。bootstrap 只含活跃、待核对和选中会话。threads 首次请求同时给出一页归档，后续带 cursor 仅追加归档，游标失效返回 409。partial 响应不得用于整表覆盖或推断删除。默认页面仍走完整摘要。没有真机数据时不默认切换。

用户消息上的 execution 记录本机观测的排队、启动、首次进度、执行及交付核验耗时，单位毫秒。缺失为 null，重启、轮询和系统时钟会影响读数。首次进度可能是工具事件。复盘采用记录只用来起草试用，程序核验和人工收件分开计算。

使用 Node 24 以上版本，在独立临时目录运行 `node --test --test-concurrency=1 scripts/*.test.mjs` 与 `npm run build`。重点回归 dispatch、recovery、integration、diff-review、core-logic 和 event-window。

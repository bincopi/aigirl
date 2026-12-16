# 记忆系统（单用户本地版）

## 当前实现

长期记忆和原始对话保存在 `data/memory.db`，使用 Node 24 内置 `node:sqlite`。
旧版 `data/memory.json` 会在首次启动时自动迁移一次。

主要数据表：

- `memories`：当前记忆、候选、已纠正和被遗忘的记录。
- `memory_versions`：每次更新、确认、纠错和遗忘前的快照。
- `memory_relations`：记忆之间的关系，目前用于“纠正”关系。
- `conversations` / `messages`：服务端原始对话。
- `character_state` / `relationship_state`：角色和关系状态预留表。

`relationship_state` 当前保存好感度、阶段、每日变化上限和最近一次变化原因。
`relationship_shifts` 记录每次真正生效的增减（时间、原因、变化量），仅供服务端
组装提示词时做“最近关系氛围”参考，不通过 API 暴露给前端。

## 记忆字段

- `type`：身份、偏好、事件、关系、边界、承诺、画像、状态、其他。
- `level`：L0 临时、L1 普通、L2 长期、L3 核心。
- `status`：候选、已确认、已纠正、已替代、已遗忘。
- `confidence` / `importance` / `stability`：置信度、重要性和稳定性。
- `sensitivity`：普通或敏感。
- `sourceMessageIds`：来源消息。
- `validFrom` / `validUntil`：有效期。
- `accessCount` / `lastAccessedAt`：检索和巩固记录。
- `version` / `supersededBy`：版本和替代关系。

## 生命周期

```text
聊天结束
  -> 提取候选记忆
  -> 明确要求或高置信稳定事实：已确认
  -> 身份/关系/边界/承诺/敏感事实：候选
  -> 用户确认 / 拒绝 / 修改
  -> 后续聊天按相关度检索
  -> 被检索时增加访问次数和稳定性
```

自然语言纠错通过 `correct_memory` 完成：旧记忆标记为 `corrected`，新记忆成为当前
有效版本，并建立 `corrects` 关系。

## 检索

当前使用结构化过滤 + 关键词相关度，不依赖向量：

```text
score =
  relevance * 0.45
  + importance * 0.20
  + confidence * 0.10
  + freshness * 0.15
  + levelWeight * 0.10
  + typeBoost
```

`freshness = exp(-daysSinceLastAccess / stability)`。候选记忆不参与正常回答检索。

事件、状态和承诺类记忆在索引中会带上 `validFrom` 日期，例如 `@11/25`，配合当前
时间和消息时间判断计划是否已经发生。

## 当前边界

- 本地单用户，不做账号、云端同步和 Redis。
- 已建原始对话库，但既有浏览器历史不会自动回填到服务端。
- 向量检索和重排序留到 Phase 2；当前 embedding 服务需要单独接入。
- 每日整合、关系状态 UI 和更细的遗忘衰减留到后续阶段。


## 遗忘、拒绝与写入策略

遗忘或拒绝一条记忆会删除记忆正文、版本快照和关系记录，只保留 SHA-256
抑制指纹与分词哈希。提取器、上下文压缩和模型记忆工具之后再遇到相同或近似
事实时不会重新保存；用户在记忆页手动重新添加则视为明确恢复，会移除对应指纹。
旧版本软删除的记忆会在数据库迁移时转换成指纹并清除明文，备份导出和导入
也会剔除旧备份中的已删除记忆及其版本。

所有写入路径共用服务端策略：自动提取、模型工具和上下文压缩不能保存密码、
API Key、身份证号、银行卡、手机号、详细住址等硬敏感信息；身份、边界、承诺、
关系、生活敏感事实和低置信事实按规则进入候选区，模型不能用
`needs_confirmation=false` 绕过。手动添加硬敏感信息时也只会先进入候选区，
需要用户再次确认。

# 30 M-03 数据质量：隔离区放行 / 丢弃与待澄清队列（第 11 步第 ② 块）

2026-12-21。管理界面第 ② 块：隔离区与待澄清队列此前只能用 SQL 处理，现在经管理接口与门户处理，每一步留痕。
设计依据 LD-06 3.3、第 7 章（危险动作）、2.2（留痕格式）、2.5（隔离区明细受字段可见性约束）。

## 改了什么

| 处 | 内容 |
| --- | --- |
| 结构变更 0022 | 隔离登记加留痕四列（处理人显示名、客户端类型与地址、放行依据 `resolved` / `accepted`）；`meta.quarantine_batch_rows`——管理路径读隔离批次原始行的**唯一**入口，按字段可见性矩阵裁字段；待澄清队列的状态流转守卫与第四张变更留痕表 `audit.clarification_change_log`；`meta.raw_lineage`（各 raw 表流向哪些 core 表） |
| dbt | 新的 on-run-end 钩子 `record_raw_lineage`：每次 build / run 结束时从 dbt 自己的依赖图写 `meta.raw_lineage`，只写变了的行。四个宏的待澄清去重改为「未关闭就不再提」 |
| 接入程序 0.6.1 | 三处待澄清去重同上（原为「open 或 asked」——一条已答复、等发布的条目会每 5 分钟被重新提一次） |
| 管理接口（服务层 0.7.0） | 八个新接口，见下 |
| 门户 | 运行状况页标题旁两个入口；`/admin/quarantine`（等待 / 已处理）、`/admin/quarantine/<run_id>/<批号>`（影响、原始行、放行 / 丢弃）、`/admin/clarifications` |

管理接口新增：

```
GET  /v1/admin/quarantine?state=pending|handled[&source_id=]
GET  /v1/admin/quarantine/{run_id}/{batch_seq}            批次与「放行会影响什么」
GET  /v1/admin/quarantine/{run_id}/{batch_seq}/rows       原始行（按字段可见性裁过），查看即写审计，记下返回了哪些字段名
POST /v1/admin/quarantine/{run_id}/{batch_seq}/release    {basis: resolved|accepted, reason}
POST /v1/admin/quarantine/{run_id}/{batch_seq}/discard    {reason}
GET  /v1/admin/clarifications[?closed=true][&source_id=]
GET  /v1/admin/clarifications/{item_id}                   条目与处理历史
POST /v1/admin/clarifications/{item_id}/status            {status, expected, reason}
```

### 放行前页面说什么

放行一个批次只改登记；下一次 dbt 运行像对待其他批次一样处理它（DD-89）。页面与确认框逐日写明后果：

| 日子的状态 | 意思 |
| --- | --- |
| 未封账（蓝） | 下一次运行重写，没有别的后果 |
| 已封账、在修正窗口内（黄） | 夜间修正比较最近 7 个已封账日，数字变了就以新的封账版本重封 |
| 已封账、在修正窗口外（红） | **不会自动修正：已发布的数字不变。** 确认框单独一行写明 |

「会重算哪些指标」取自 `meta.raw_lineage` 与指标注册表。部署后到 dbt 第一次 build 之前，`meta.raw_lineage` 是空的，
页面写「尚不知道」，不写「没有」。

### 原始行为什么大多看不到

隔离批次的原始行含报警人号码与精确位置（LD-06 2.5）。管理路径对 raw 没有 SELECT，只能经 `meta.quarantine_batch_rows`
读隔离登记过的批次；每一行只返回字段可见性矩阵 `meta.field_visibility` 对 `admin` 角色、该 raw 表标为可见的字段。
**矩阵里没有行的字段一律不显示**——默认取值要等数据分类政策（DD-35、CN-13）。开发机上矩阵是空的，所以页面会列出
全部字段名、不显示任何值，这是预期的行为，不是故障。M-06 做出来之前不要直接往矩阵里写行：那样不经
`audit.permission_change_log`。

### 待澄清条目的四种状态

`open`（刚提出）→ `asked`（已问厂商或数据所有方；原因里写问了谁、怎么问的）→ `answered`（答复已到；原因里写答复）
→ `closed`（完结，终态）。也可直接跳到后面的状态；`answered` 可退回 `asked`；不能回到 `open`，`closed` 之后不能再动。
允许的流转由数据库守卫决定，页面只按服务层给的 `next` 出按钮。答复带来的修正（映射、契约）走发布；条目保持
`answered` 直到修正到位，期间接入程序与 dbt 不会重复提同一个值。

## 执行

```bash
sudo -v
cd ~/src/nexora_bi/infra
ansible-playbook playbooks/40-schema.yml    -e ansible_connection=local -K   # 结构变更 0022；权限核对含 0022 一节
ansible-playbook playbooks/30-python.yml    -e ansible_connection=local -K   # 接入程序 0.6.1
ansible-playbook playbooks/45-contracts.yml -e ansible_connection=local -K   # 新发布目录（dbt 宏改了）
ansible-playbook playbooks/50-dags.yml      -e ansible_connection=local -K   # dbt 项目随发布目录部署
ansible-playbook playbooks/60-svc.yml       -e ansible_connection=local -K   # 服务层 0.7.0：管理接口八个新接口
ansible-playbook playbooks/62-portal.yml    -e ansible_connection=local -K   # 三个新页面
```

**40 在最前**：新的 dbt 钩子要写 `meta.raw_lineage`，管理接口要调 `meta.quarantine_batch_rows`、写
`audit.clarification_change_log`，表与权限都在 0022 里。**45 在 50 之前**。55（导出程序）这次不用跑：它的代码没变。

## 核对

| 剧本 | 应看到 |
| --- | --- |
| 40 | `0022` executed；`db_roles_check: all checks passed` |
| 30 | `oss911-ingest 0.6.1` |
| 60 | `contracts/openapi/admin-v1.json matches the installed program`（契约含新接口）；最后一条 `adm1 gets the run status page directly and through the front end; sup1 is refused (admin_only)` |
| 62 | 构建通过 |

等下一次 dbt build（增量链路每 5 分钟一次）之后：

```bash
sudo -u postgres psql -d oss911 -c "table meta.raw_lineage"
```

应有 7 行：`raw.icp_cdr_voice` → `core.fact_call_leg`、`core.fact_call`；`raw.icp_reference` → `core.dim_agent`、
`core.dim_queue`、`core.fact_call`；`raw.icp_agent_session` → `core.fact_agent_session`；`raw.icp_agent_day` → `core.fact_agent_day`。

然后在门户以 adm1 登录：运行状况页标题旁有「Quarantine」「Clarification queue」两个入口。隔离区有批次的话，打开一个：
「What releasing it would touch」写着行数、逐日状态与指标数；「Show the rows」列出被隐藏的字段名。**不要在开发机上
放行或丢弃来试**——两者都不可撤销；接口与守卫已在测试库上测过（见「测试」）。

端到端：`test/e2e/run.sh` 新增 3 项（入口与两张列表、批次页的影响与放行确认框——只打开再取消、普通角色被拒），共 37 项。

## 出错时

| 现象 | 原因与处置 |
| --- | --- |
| dbt 任务报 `relation "meta.raw_lineage" does not exist` 或 `permission denied for table raw_lineage` | 50 先于 40 跑了。跑 40，下一次 build 自愈 |
| 批次页写「Which metrics it feeds is not known yet」 | 部署后 dbt 还没 build 过；等 5 分钟。一直如此：查 `meta.check_result` 里最近的 build 是否失败 |
| 原始行全部隐藏 | 预期行为，见上「原始行为什么大多看不到」 |
| 放行 / 丢弃回 409 `changed_meanwhile` | 别人在此期间已处理过这个批次。页面已重新载入，看到的就是现在的结论 |
| 待澄清条目改状态回 400 `request_invalid`「not allowed」 | 这一步不在允许的流转里（例如 `closed` 之后） |
| 管理接口日志 `function meta.quarantine_batch_rows … does not exist` | 40 没跑 |

## 测试

- 服务层连库（`tools/svc_testdb.sh` 建的库，以 `oss911_admin_svc` 身份）：新文件 `test_admin_quality_db.py` 12 项——
  列表；三个批次的逐日状态（20 天前：窗口外；跨三天：窗口内；今天：未封账）、core 表与指标；原始行按矩阵裁字段、
  审计记下字段名与行数、分页；管理路径直接读 raw 被拒、读未隔离的批次被拒；放行要依据与原因、终态、409、
  不留审计就不生效；丢弃不收依据；普通角色被拒；待澄清的排序、流转与历史；页面用的流转表与数据库守卫逐对一致
- 单元：批次窗口换算成报表日（UTC 窗口跨利雅得午夜、观测批次、快照）
- `test/db_roles_check.sql` 0022 一节：放行留痕、丢弃不得带依据、终态；管理路径读不了 raw、只能经函数；流转守卫；
  第四张留痕表只增；`meta.raw_lineage` 只有 dbt 能写
- dbt：连跑两次钩子不重写未变的行（`xmin` 不变），图里没有的对被删掉
- 门户单元：确认框按每日最坏状态分组

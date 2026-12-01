# 第 26 步 —— Mac 侧 2026-12-01 评审与需定答复的落地（DD-99 · DD-100 · DD-102 注）

## 这一步在做什么

Mac 侧 2026-12-01 的回复（NOTES 同日一节）分〇至七条。〇（连库测试）已在 runbook 25 之前完成，本步是一至七中要部署的部分：

**一、评审四项**
- 报表页：每轮查询带序号、只收最新一轮；条件一变旧结果即不显示，同条件刷新标「更新中」；更新中不得打印（按钮禁用，浏览器菜单打印只出提示）
- 报表页：`not_built` 与 `version_not_found` 的日期在每个面板上列出并标「结果不完整」，与「无数据」不同文字，打印保留（LD-05 第 4 章）
- 每日汇总：WARN 测试按当天整条序列看——起始值、峰值与时刻、最终值、几点恢复；0 → 100 → 0 不再报「无变化」（接入程序 0.5.2）
- 告警：`OSS911DigestStateMissing`——汇总的状态缺失 15 分钟即 notify（否则 DigestMissing 与 DigestFailed 会同时失声）

**二至六**
- 四条新指标：M-C16 同一主叫失败的主叫数、M-C17 按挂断方的通话数、M-R16 签入段数、M-R17 未签出段数；R-01、R-05、R-21 用上
- **单位进注册表**：每个指标一个 `unit`（count · seconds · ratio · score · code），计入口径。显示方式由单位与聚合推出；报表定义的
  `formats` 只剩小数位（`{decimals: n}`）
- **目标线**：M-C05 的参数 `target_rate: 0.9`，列在 `params_pending`（待 MOI 确认）；R-09 与 D-06 的服务水平图画虚线，标「暂定」。
  `target_` 开头的参数是目标，不参与计算，不计入口径哈希——确认目标值不是新口径版本
- **编码维度的成员名**：`metrics/marts.yaml` 的 `member_labels`（挂断方 agent · caller · system · unmapped 的阿英文），由成员接口返回
- **审计记来源地址**：`audit.access_log.client_address`。只信任本机这一跳：连接来自回环（HAProxy）时取 `X-Forwarded-For` 的最后一项，
  否则取对端地址
- 报表格式删去 `stack: percent`
- 结构变更 0019 承载以上四列；服务层 0.5.0（接口多了 `unit`、`params_pending`、成员的 `label_*`，`formats` 改形）

**七、阿语**：界面上开阿语时，页面顶部一行「阿语文字为草稿、待审」，打印也带。逐项的草稿标记（报表标题、指标名）照旧。

## 执行

这一轮动了结构、接入程序、告警规则、dbt、指标与报表、服务层、门户，顺序有依赖：

```bash
sudo -v
cd ~/src/nexora_bi/infra
ansible-playbook playbooks/40-schema.yml     -e ansible_connection=local -K   # 结构变更 0019
ansible-playbook playbooks/30-python.yml     -e ansible_connection=local -K   # 接入程序 0.5.2（每日汇总）
ansible-playbook playbooks/22-containers.yml -e ansible_connection=local -K   # 告警规则（promtool 先检查与单测）
ansible-playbook playbooks/45-contracts.yml  -e ansible_connection=local -K   # 新发布目录（dbt、指标、报表都变了）
ansible-playbook playbooks/50-dags.yml       -e ansible_connection=local -K   # dbt 工程（封账不封今天）
ansible-playbook playbooks/46-metrics.yml    -e ansible_connection=local -K   # 指标单位、四条新指标、目标、成员名、报表
ansible-playbook playbooks/60-svc.yml        -e ansible_connection=local -K   # 服务层 0.5.0
ansible-playbook playbooks/62-portal.yml     -e ansible_connection=local -K   # 门户
```

40 必须在 46 与 60 之前（两者都要读 0019 的新列）；46 必须在 45 之后（读新的发布目录）。每个剧本再跑一遍应为 `changed=0`。

| 步骤 | 预期 |
| --- | --- |
| 40 | 0019 执行；角色检查照旧全过 |
| 30 | 接入程序重装为 0.5.2；Airflow 与两个定时器照常 |
| 22 | `Check and test the candidate rules with promtool` 通过（28 条规则）；规则文件变了，Prometheus 重启以加载 |
| 45 | 新发布目录；四个合同 unchanged |
| 50 | dbt 工程更新 |
| 46 | `metrics.yaml: 69 metrics`；**原有 65 条全部 `redefined`**（单位计入口径哈希，开发期就地改，DD-97 第五条），M-C16 · M-C17 · M-R16 · M-R17 `inserted`；`mart.calls__day__release` `rule_updated`（成员名）；R-01 · R-05 · R-09 · R-21 · D-06 等 `report_updated` |
| 60 | 服务层 0.5.0、OpenAPI 一致、断言照旧全过 |
| 62 | `licenses: 150 packages, 51 distributed; list matches`；构建里 `npm run test` 16 项 |

46 的 65 条 `redefined` 只在这一次出现。上线后（`metrics_pre_production: false`）再改单位就要新版本，那是期望的行为。

## 核对

```bash
# 单位与目标进了注册表
sudo -u postgres psql -d oss911 -Atc "SELECT metric_code, unit, params, params_pending FROM meta.metric_registry
  WHERE metric_code IN ('M-C05','M-C16','M-R01') ORDER BY 1, metric_version"
# 没有单位的行（应为 0：旧版本由同步补上）
sudo -u postgres psql -d oss911 -Atc "SELECT count(*) FROM meta.metric_registry WHERE unit IS NULL"
# 审计记了来源地址（经门户访问一次报表后）
sudo -u postgres psql -d oss911 -Atc "SELECT occurred_at, user_display, client_address FROM audit.access_log
  ORDER BY access_id DESC LIMIT 3"
# 汇总的 WARN 一节（只打印、不发送）
sudo -u oss911mon /opt/oss911/venv-ingest/bin/oss911-alertpath digest --print | sed -n '/WARN/,/daily-only/p'
```

经门户（`http://127.0.0.1:8000/`，隧道带 8000 与 8080）看：

| 页 | 应看到 |
| --- | --- |
| R-09 | 服务水平图上一条虚线「Target 90.0% (provisional, awaiting MOI confirmation)」；列名后只有「X = 20 s」，没有目标 |
| R-05 | 表的第一列是 Call-taker · Caller · System · Not classified（阿语界面为阿语名）；多了「Calls by ending party」一列 |
| R-21 | 下表多「Sign-in sessions」「Sessions still open」两列；上图纵轴一位小数 |
| R-01 | 末两列：未接通呼叫数（M-C15）与主叫数（M-C16） |
| 指标字典 | 多一列「Unit」 |
| 任一报表 | 改日期范围时旧数据立即消失、显示加载；点「Refresh」时数字保留、顶部「Updating…」、打印按钮灰掉 |
| 阿语界面 | 页面顶部一行「النصوص العربية مسودة بانتظار المراجعة.」 |

`client_address` 在开发机上是 `127.0.0.1`：浏览器经 SSH 隧道进来，HAProxy 看到的对端就是本机。生产上是接警席的地址。

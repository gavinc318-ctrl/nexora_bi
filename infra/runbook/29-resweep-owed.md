# 29 回扫补欠账（DD-103）

2026-12-21。DD-103 起，回扫不再是「每天扫前一天、失败了要人去 Airflow 清任务」，而是**每晚补齐所有欠着的源端日**；
源被停用时，它的任务记为「跳过」；有意停用的源不发紧急告警，每日汇总里写明已停用几天。

这一步的起因有两次，都是「缺一天回扫就要人工干预，而人工步骤被漏掉」：
- 2026-11-16 假接口停了半小时，那一晚的回扫重试三次都失败。源端日 11-15 从此没人再扫，封账卡了一周
- 2026-12-03 假接口又停了 18 天：18 个回扫全部失败，恢复后要人用 `tasks clear` 清掉重跑（runbook 28 那次）

## 改了什么

| 处 | 之前 | 现在 |
| --- | --- | --- |
| 回扫 DAG | 每天一次，扫逻辑日期的前一天，`catchup=True` | 每晚 02:00 一次，`catchup=False`；接入程序自己问「欠哪些天」，最早的先扫，每次运行至多 7 天（含重试一晚至多 21 天） |
| 「回扫进了 core」怎么判定 | 封账宏、监控各写一份 SQL | 数据库函数 `meta.resweep_open_days`（结构变更 0021），封账、监控、夜间回扫都调它 |
| 源已停用时的一次运行 | 以 0 退出，Airflow 记为成功 | 以 3 退出，Airflow 记为**跳过**；什么都不写 |
| 回扫告警 `OSS911ResweepMissing` | 缺一天就 page | 缺的天数超过每次运行的上限才 page；新增 `OSS911ResweepFailing`：某一天连续两晚失败就 page |
| 停用的源 | 监控按部署时的清单判断启停，M-01 停了照样报源中断 | 监控每轮从库里读启停：停用的源不报源中断、水位停滞、缺回扫；每日汇总写「DISABLED for N days」 |
| M-01 停用确认框 | 「要人到 Airflow 里清任务」 | 「回扫记为跳过，恢复后夜间自动补齐，这些日子补齐前不封账；停用期间不发紧急告警，每日汇总写明停了几天」 |

### 一个源端日的三种状态

| 状态 | 含义 | 夜间回扫 | 封账 |
| --- | --- | --- | --- |
| 完成 | 有一次成功的回扫，它的批次都进了 core 模型（或在隔离区丢弃） | 不扫 | 放行 |
| pending | 有成功的回扫，但还有批次在路上：dbt 还没处理，或在隔离区等人 | **不再扫**：再扫一遍只会多出一批排在同一个原因后面 | 等 |
| owed | 从没成功回扫过 | 扫，最早的先 | 等 |

### 配置放在哪

`contracts/resweep.yml`：
- `resweep_from`：从哪一天开始算欠账（原有）
- `core_model`：回扫批次要进的 core 模型，`icp_cdr_voice: fact_call_leg`（新）。封账、监控、夜间回扫都从发布清单里读这个值，三处判断用的是同一个模型
- `nightly_limit`：每次运行至多补几天，首版 7（新）。名字里的 nightly 照旧，含义是每次运行：失败重试两次，每次重试各有完整额度，一晚至多 21 天（DD-103 注 2026-12-22）

`contracts/monitoring.yml` 的 `thresholds.resweep_failed_nights: 2`：某一天的回扫在几个不同的夜里失败过，就 page。

## 执行

改了接入程序、DAG、dbt 宏、契约目录、告警规则与门户，按依赖顺序：

```bash
sudo -v
cd ~/src/nexora_bi/infra
ansible-playbook playbooks/40-schema.yml     -e ansible_connection=local -K   # 结构变更 0021
ansible-playbook playbooks/30-python.yml     -e ansible_connection=local -K   # 接入程序 0.6.0
ansible-playbook playbooks/45-contracts.yml  -e ansible_connection=local -K   # 新发布目录；清单多了 resweep_core_model、resweep_limit
ansible-playbook playbooks/50-dags.yml       -e ansible_connection=local -K   # 回扫 DAG 改为 --owed
ansible-playbook playbooks/55-monitor.yml    -e ansible_connection=local -K   # 导出程序 0.6.0（读启停、用同一个函数）
ansible-playbook playbooks/22-containers.yml -e ansible_connection=local -K   # 告警规则 29 条
ansible-playbook playbooks/62-portal.yml     -e ansible_connection=local -K   # 停用确认框的说明
```

**40 必须在 30、45 之前**：新接入程序写 `run_log.resweep_day`，新清单生成要读这个函数之后的状态；55 的导出程序调用
`meta.resweep_open_days`、读 M-01 的变更记录，权限都在 0021 里。**45 在 50 之前**（发布目录与清单）。

## 核对

| 剧本 | 应看到 |
| --- | --- |
| 40 | `0021` executed |
| 45 | 发布清单 `changed`；`/opt/oss911/release/dags.json` 里 `icp_cdr_voice` 有 `"resweep_core_model": "fact_call_leg"`、`"resweep_limit": 7` |
| 50 | `resweep_icp_cdr_voice` 仍在；Airflow 界面上它的说明是「Nightly re-sweep of icp_cdr_voice: the owed source days since 2026-10-26 …」 |
| 55 | 导出程序重启；`curl -s 10.89.10.1:9188/metrics \| grep -E 'oss911_source_enabled\|oss911_resweep_(owed_days\|nightly_limit\|failed_nights)'` 有值，`oss911_monitor_query_errors{query="enabled"} 0` |
| 22 | promtool 两项通过；「Alert rules loaded: 29 rules」 |

然后手工触发一次回扫，看它说欠几天：

```bash
af() { sudo -u airflow bash -c 'set -a; . /etc/oss911/airflow.env; set +a; exec /opt/oss911/venv-airflow/bin/airflow "$@"' _ "$@"; }
af dags trigger resweep_icp_cdr_voice
```

任务日志第一行形如 `icp_cdr_voice: re-sweep owed 0 day(s), pending 0 (from 2026-10-26 to 2026-12-20, core model fact_call_leg); sweeping 0 in this run (at most 7 per run)`（2026-12-22 起的措辞；之前为 `sweeping 0 tonight (limit 7)`）。
开发机上 12-03 至 12-20 的回扫今天已经手工补过，应为 0；若不为 0，它会把欠着的几天扫掉。

## 停用一个源会怎样（不必在开发机上试）

1. 停用后的每次增量与回扫：任务日志 `source … is disabled …; nothing done`，任务**黄色的 skipped**，run_log 无新行
2. 运行状况页与告警：这个源的源中断、水位停滞、缺回扫三类告警不再出现；次日 08:00 的每日汇总第 3a 节写
   `Source icp_cdr_voice: DISABLED for 1.0 days (since …, M-01)`
3. 恢复启用后的第一个 02:00：回扫日志 `re-sweep owed N day(s) …; sweeping min(N, 7) in this run`；N 大于 7 时
   `OSS911ResweepMissing` page，直到补到 7 天以内

## 出错时

| 现象 | 原因与处置 |
| --- | --- |
| 45 报 `re-swept but core_model.… is missing` | `contracts/resweep.yml` 给了 `resweep_from` 却没给 `core_model` 或 `nightly_limit` |
| nightly 发布报 `closing needs var resweep_core_model` | 45 之后没跑 50：DAG 还在用旧清单。跑 50 |
| 回扫任务报 `function meta.resweep_open_days … does not exist` | 40 没跑 |
| 导出程序 `oss911_monitor_query_errors{query="enabled"} 1`，日志 `permission denied for schema audit` | 40 没跑（0021 授权导出程序读 M-01 变更记录的四列） |
| 某一天连续两晚失败，`OSS911ResweepFailing` | 看那两晚的回扫任务日志；接口不通就修接口，修好后不用清任务，下一晚自己补；等不及就 `af dags trigger resweep_icp_cdr_voice` |
| 一天一直是 pending，封账不动 | 它的某个批次在隔离区等人（M-03）或 dbt 没处理到：`OSS911QuarantineWaiting` / `OSS911BatchBacklog` 会报。夜间回扫不会再扫它 |

## 测试

- 接入程序单元测试：清单（核心模型与上限必填、发布中的 resweep.yml 能生成）、命令行（`--owed` 的用法与退出码 3）、
  监控（启停按库里的值、停用的源没有阈值）、每日汇总（停用天数、欠账）
- `test/mart_closing_check.sh`：封账边界原有两段之外，直接核对函数的结果（15 日 pending、17 日 owed 且失败两晚；
  丢弃隔离批后 15 日完成）；没有 `resweep_core_model` 时封账拒绝编译
- 告警规则 promtool：欠 1 天与 7 天不 page、8 天 page；失败两晚 page；缺上限触发守卫
- 连库（`tools/svc_testdb.sh` 建的库）：夜间回扫以真实路径补扫欠账、停用时退出码 3 且不写 run_log、导出程序以
  `oss911_monitor` 身份跑新查询

## 有计划的长期停用：在 Alertmanager 设静默（DD-103 注 2026-12-22）

停用超过 3 天，`OSS911ClosingBehind`（封账落后，page）照常会响——这是定下的行为：停用是人的决定，但停到报表缺天值得
再看一眼。**事先知道要停很久**（源端系统迁移、合同暂停）时，由运维在 Alertmanager 为这个告警设静默，到计划恢复的那天为止，
备注写停用原因与 M-01 里的那条变更：

```bash
# 开发机上 Alertmanager 在 10.89.10.1:9093；生产按 LD-08 的地址
amtool --alertmanager.url=http://10.89.10.1:9093 silence add alertname=OSS911ClosingBehind \
    --duration=14d --author="<你的名字>" --comment="icp_cdr_voice 计划停用至 <日期>：<原因>，M-01 变更 <时间>"
amtool --alertmanager.url=http://10.89.10.1:9093 silence query            # 核对
```

`OSS911ClosingBehind` 不带 source_id（按 mart 表看），静默会盖住**所有**源的封账落后：静默期间别的源出问题，
封账落后不会 page，但源中断、水位停滞、缺回扫这些按源的告警照常会响。静默到期前若已恢复，用 `amtool silence expire <id>` 提前解除。

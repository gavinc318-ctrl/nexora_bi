# 31 M-10 参照数据：译名与主管标记（第 11 步第 ③ 块）

2026-12-22。管理界面第 ③ 块：坐席与技能队列的译名、坐席的主管标记，此前只能用 SQL 改，现在经管理接口与门户维护，
逐字段写 `audit.reference_data_change_log`（谁、从哪里、为什么）。设计依据 LD-06 4.3、2.2、2.3，DD-56（译名随源端改名
待重新确认），DD-94 第六、十六条与 10-29 注（主管标记是区间，不改写已有版本）。

**没有结构变更。** 管理账号对 `meta.label_override`、`meta.agent_role_override` 与留痕表的写权限自 0002 / 0008 / 0009 /
0020 起就有，这一块只是把它们用起来。

## 改了什么

| 处 | 内容 |
| --- | --- |
| 管理接口（服务层 0.8.0） | 七个新接口，见下 |
| 查询接口（同一服务层） | 坐席成员接口返回的 `agent_name_ar` / `agent_name_en`：**已确认的译名替换源端原文**；待重新确认的不用，仍显示源端原文（DD-56）。此前译名表没有任何读取方，录了也不会出现在报表里 |
| dbt | `flag_renamed_labels`（dim_agent、dim_queue 的 post-hook）改为把**每一条**已确认译名与该成员的当前版本比较，不再只看本次构建写出的版本。见下「为什么改 dbt」 |
| 门户 | 运行状况页标题旁两个入口；`/admin/labels`（待办 / 已确认）、`/admin/agents`（主管标记，含每个坐席的版本、标记与留痕） |

```
GET  /v1/admin/labels?view=todo|confirmed[&dimension=dim_agent|dim_queue]
GET  /v1/admin/labels/{dimension}/{key}                 成员的两种译名与名称历史（源端改名与人工维护）
POST /v1/admin/labels/{dimension}/{key}/{lang}          {text, source_text, expected, reason}
GET  /v1/admin/agents                                   ICP 坐席、当前角色、未结束或将开始的标记
GET  /v1/admin/agents/{agent_no}                        版本、全部标记、留痕
POST /v1/admin/agents/{agent_no}/marks                  {valid_from, valid_to?, expected_effective_from, reason}
POST /v1/admin/agents/{agent_no}/marks/{id}/end         {valid_to?（空 = 现在）, reason}
```

### 译名

ICP 每个坐席、每个技能只给一个名字，语种不明；维度表两列都写这个原文（DD-94 第八、十一条）。M-10 为每个成员分别给阿语与
英语译名，确认时记下当时的源端原文。源端改名后，dbt 把译名置为待重新确认，报表回落显示源端原文；待办页排在最前，
**并排显示「确认时源端是这个、现在是这个」**，由确认的人判断是改了拼写还是换了人或队列。同一译名再确认一次也是一次确认
（记下新的源端原文）。

- 照所见改：请求带上页面显示的源端原文与译名，库里已不同即 409，页面提示重新载入
- 译名只能替换，不能删除（管理账号对译名表没有 DELETE，自 0002 起如此）
- 技能队列的名称目前没有任何报表显示（mart 只有队列编码），译了也暂时看不到；坐席名在「坐席处理量」一类报表的成员名里

### 为什么改 dbt

原来的 post-hook 只比较本次构建写出的版本。M-10 的确认是一个独立的短事务：若它恰好在一次改名构建读完译名表之后、
提交之前插入一条新译名，这条译名记的是改名前的原文，而那次构建已经比较过了，以后也不会再比——它会一直显示为已确认的
旧译名。现在每次构建都比较全部已确认译名与当前版本（表很小，每个被翻译的成员一行），这种情况最晚在下一次构建（5 分钟）
被标出。只写真变了的行（DD-78）。管理接口那一侧在事务末尾也再读一次源端原文，读到改名就整笔拒绝。

### 主管标记

ICP 的工号只有接警员与其主管，不分辨谁是主管（AS-36）：每个坐席默认是接警员，在这里标为主管。标记是一个区间（从某时起，
到某时止或不定），**只能结束，不能删除**。dbt 在每个起点与终点切出坐席的新版本，此后的话单关联到新版本。

**不改写已写出的版本**：起点早于坐席最新版本时，标记从最新版本之后一秒生效，申请的时间另记在 `requested_from`。
确认框先写明「从 X 起生效」，晚于申请时说明原因；服务层按同一规则再算一次，若期间来了新版本、X 变了，就 409 拒绝，
不在另一个时刻悄悄生效。结束时间不能早于起点，也不能早于坐席最新版本之后一秒（否则记下的结束时间不是真正生效的时间）。

现在没有任何 mart 读坐席角色，所以标记暂不改变任何已发布数字；按角色出数的报表来了之后，它决定那些报表的分组。

## 执行

```bash
sudo -v
cd ~/src/nexora_bi/infra
ansible-playbook playbooks/45-contracts.yml -e ansible_connection=local -K   # 新发布目录（dbt 宏改了）
ansible-playbook playbooks/50-dags.yml      -e ansible_connection=local -K   # dbt 项目随发布目录部署
ansible-playbook playbooks/60-svc.yml       -e ansible_connection=local -K   # 服务层 0.8.0：管理接口七个新接口，成员接口用译名
ansible-playbook playbooks/62-portal.yml    -e ansible_connection=local -K   # 两个新页面
```

**45 在 50 之前**。40、30、55 这次都不用跑：没有结构变更，接入程序与导出程序的代码没变。

## 核对

| 剧本 | 应看到 |
| --- | --- |
| 50 | 新发布目录 |
| 60 | `contracts/openapi/admin-v1.json matches the installed program`；`contracts/openapi/v1.json matches the installed program`；最后一条 `adm1 gets the run status page …` |
| 62 | 构建通过 |

然后跑端到端，应为 40 项（第 ③ 块新加 3 项，都只读：对话框打开后取消，不确认）：

```bash
test/e2e/run.sh
```

页面上：以 adm1 登录，运行状况页标题旁有「Translations」「Supervisor marks」；译名待办里应列出 ICP 当前的全部坐席与技能，
状态「Not translated」；主管标记页列出全部坐席，角色都是「Call taker」，没改过名的坐席当前版本写「since first seen」。

**开发机上试用的提醒**：译名可以随便试（之后可以替换，留痕留在审计里）。主管标记**试之前想一下**：它会在 `core.dim_agent`
切出新版本，结束标记会再切一版，这些版本永远留在开发库里；不影响任何数字，但版本历史会变长。

## 出错时

| 现象 | 原因 / 处理 |
| --- | --- |
| 确认译名时提示「Someone changed this meanwhile」 | 源端刚改了名，或另一位管理员刚改过这条译名；页面已重新载入，按新的内容再确认 |
| 加标记时提示同上 | 坐席期间来了新版本，生效时刻变了；重新打开对话框看新的「从 X 起生效」 |
| 「already has mark N over that time」 | 区间与已有标记重叠：先结束那一条，或改起止时间 |
| 「the end must be after …」 | 结束时间早于起点或早于坐席最新版本之后一秒；按提示的时刻之后 |
| 译名确认了，报表里还是源端原文 | 查 `select state from meta.label_override where src_natural_key = '<工号>'`：`pending_reconfirm` 说明源端刚改了名，需要再确认；`confirmed` 而仍不显示，看成员接口请求的是不是 `agent_name_ar` / `agent_name_en` |

## 2026-12-22 更正：评审三项与撤销（DD-104 注一、二、八 · DD-103 注）

第 ③ 块部署之后又改了四处，**部署顺序以本节为准**（含上面的内容；上面「执行」一节若还没跑，直接跑这一节）。

| 处 | 内容 |
| --- | --- |
| 结构变更 0023 | 主管标记加 `cancelled_at` / `cancelled_by`：**尚未生效的标记可以撤销**，已生效的只能结束。守卫按时钟判断起点是否在将来，撤销之后这条标记什么都不能再改；防重叠约束只算未撤销的，撤销后同一时段可以重新录对的标记。dbt 不读已撤销的标记 |
| 译名保存 | 一个成员的阿语与英语**一次请求、一个事务**：要么都生效要么都不生效。接口改为 `POST /v1/admin/labels/{dimension}/{key}`，`labels` 里给一到两种语言；原来按语种的接口不再有 |
| 首次写入 | 「照所见改」在尚无记录时同样成立：首次确认译名只用插入，冲突即 409（原来会被后来者覆盖，审计还记成「空 → 第二个译名」）。M-01 首次热调同样改为只插入（原本有按源的锁，并不会覆盖，见 NOTES）；首次加主管标记本来就是插入并受锁与防重叠约束。三条路径各有两连接并发测试 |
| 请求结果不明 | 译名对话框在网络中断、没有答复时：重新读取当前状态，保留已填内容，提示「可能已保存也可能没有」，由人决定是否重发 |
| 回扫措辞 | `nightly_limit` 是**每次运行**的上限，不是一晚的总额度：失败重试两次、各有完整额度，一晚至多 21 日（DD-103 注）。契约注释、runbook 29、日志（`sweeping N in this run (at most 7 per run)`）、每日汇总、告警文字随改；名字不改。runbook 29 末尾加「长期停用在 Alertmanager 设静默」一节 |

管理接口新增：

```
POST /v1/admin/agents/{agent_no}/marks/{id}/cancel     {reason}；起点已过则 400「can only be ended」
```

### 执行

```bash
sudo -v
cd ~/src/nexora_bi/infra
ansible-playbook playbooks/40-schema.yml    -e ansible_connection=local -K   # 结构变更 0023；权限核对含 0023 一节
ansible-playbook playbooks/30-python.yml    -e ansible_connection=local -K   # 接入程序 0.6.2（日志与每日汇总措辞；每日汇总由定时任务调用，不用重启）
ansible-playbook playbooks/45-contracts.yml -e ansible_connection=local -K   # 新发布目录（dbt 宏、resweep.yml 注释）
ansible-playbook playbooks/50-dags.yml      -e ansible_connection=local -K   # dbt 不读已撤销的标记；DAG 说明措辞
ansible-playbook playbooks/55-monitor.yml    -e ansible_connection=local -K   # 导出程序重启（指标说明措辞）
ansible-playbook playbooks/22-containers.yml -e ansible_connection=local -K  # 告警规则文字（规则本身不变，仍 29 条）
ansible-playbook playbooks/60-svc.yml       -e ansible_connection=local -K   # 服务层 0.8.1
ansible-playbook playbooks/62-portal.yml    -e ansible_connection=local -K   # 一次保存两种译名、撤销按钮
```

**40 在最前**：dbt 宏读 `cancelled_at`，0023 之前跑 50 之后的构建会因为没有这一列而失败。**45 在 50 之前**。

### 核对

| 剧本 | 应看到 |
| --- | --- |
| 40 | `0023` executed；`db_roles_check: all checks passed` |
| 30 | `oss911-ingest 0.6.2` |
| 55 | 导出程序重启后 `oss911_resweep_nightly_limit` 仍有值 |
| 22 | 告警规则检查与单元测试通过（promtool） |
| 60 | 两份 OpenAPI 契约与安装的程序一致 |

然后 `test/e2e/run.sh`，应为 40 项全过。主管标记页：起点在将来的标记旁是「Cancel the mark」，已开始的是「End the mark」。

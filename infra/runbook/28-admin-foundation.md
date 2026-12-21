# 第 28 步 —— 管理界面地基与 M-01（第 11 步第 ① 块）

## 这一步在做什么

管理界面（LD-06）第一块：一个**独立的管理接口进程**、管理员首页的**运行状况页**、**M-01 数据源**的启停与热调。
M-03（隔离与待澄清）、M-10（译名与主管标记）是后面两块，用的是同一个管理接口。

| 部件 | 内容 |
| --- | --- |
| 管理接口 `oss911-admin-svc` | 与查询接口同一个包、同一个 venv（`oss911_svc.admin`），但**自己的 systemd 单元、系统账户 `oss911admin`、端口 8092、数据库登录 `svc_admin`（角色 `oss911_admin_svc`）**。查询接口的账户读不到 `svc-admin.env`，反之亦然：调用最多、暴露最多的查询路径手里没有任何能写管理数据的凭据（DD-74）。HAProxy 8000 把 `/v1/admin/` 转给它，其余 `/v1/` 仍到查询接口 |
| 只许管理员 | 令牌须恰好一个业务角色且为 `admin`，否则 403 `admin_only` |
| 每次请求都留痕 | 读也写 `audit.access_log`（`action = 'admin'`，结构变更 0020）。写动作的变更留痕、访问留痕与改动本身在**同一事务**里提交：留痕写不进去，改动也不发生（`audit_unavailable`） |
| 运行状况页 | 管理员登录后的首页：Prometheus 当前的告警（超阈值与否只看告警规则，页面不另算，DD-100）、每个数据源一行（启停、最后一次运行、最后成功、告警阈值、待处理隔离、待澄清、未映射列）、每张 mart 表封账到哪天、每个 DAG 最近一次 dbt 结果。**Prometheus 读不到时明说「告警状态未知」，不显示成「无告警」** |
| M-01 | 源详情页：可在此改的（启停、热调参数）与只能经发布改的（契约、版本、调度）分区显示；运行历史；变更历史。启停与热调都经确认框：先列出这次改动会造成什么，再要求填理由（LD-06 2.3） |
| 热调的规则 | 只有一套，就是接入程序的 `validate_overrides`（DD-88 第十四条）：60 把本方的 oss911-ingest 包以 `--no-deps` 装进 venv-svc，管理接口直接 import。写之前对契约行 `FOR SHARE`（与部署同步的 `FOR UPDATE` 互斥，LD-06 2.4 注） |
| 「照所见改」 | 请求带上页面显示的旧值；库里已不是这个值（别人刚改过）就拒绝（409 `changed_meanwhile`），页面重新加载，让人按现状重新决定 |

## 前提

runbook 26、27 已完成。**56-alerting 还没在这台机器上跑过**（没有 `oss911gw` 账户、没有 `alertpath.conf`、没有两个定时器），
运行状况页上 `OSS911HeartbeatCheckMissing`（urgent）与 `OSS911DigestStateMissing` 两条告警即由此而来——告警是对的。
按 runbook 21 跑一次 56，两条会在约 15 分钟内消失。

## 执行

```bash
sudo -v
cd ~/src/nexora_bi/infra
ansible-playbook playbooks/21-connection.yml -e ansible_connection=local -K   # pgBouncer HBA 列入 svc_admin；HAProxy 加 /v1/admin/ 路由
ansible-playbook playbooks/40-schema.yml     -e ansible_connection=local -K   # 结构变更 0020；登录 svc_admin、svc-admin.env、账户 oss911admin
ansible-playbook playbooks/30-python.yml     -e ansible_connection=local -K   # 接入程序 0.5.3（加可热调参数清单 hot_params）
ansible-playbook playbooks/60-svc.yml        -e ansible_connection=local -K   # venv-svc 补 PyYAML、装 oss911-ingest；起 oss911-admin-svc 并验证
ansible-playbook playbooks/62-portal.yml     -e ansible_connection=local -K   # 门户：运行状况页、源详情页
```

60 会自动补取锁文件里新加的 PyYAML 轮子（要联网一次）：现在它会逐项核对锁文件里的包在 wheel 目录里有没有，缺哪个就取，
不再需要记得加 `-e wheelhouse_refresh=true`。

**21 必须在 40 之前**：40 建好登录后要以它的真实身份确认会话池 `oss911` 拒绝它（DD-93），而这条拒绝写在 21 按 inventory
生成的 HBA 里，不依赖登录是否已存在。先跑 40 就会停在 `svc_admin: assert oss911 rejected it`（`connected`）；
此时 0020 与登录都已落好，补跑 21 再跑一遍 40 即可，不需要回退。

每个剧本第二遍应为 `changed=0`。

## 核对

| 剧本 | 应看到 |
| --- | --- |
| 21 | HBA 与 haproxy.cfg 各 `changed`，pgBouncer reload、HAProxy reload |
| 40 | 0020 `executed`；`svc_admin: does not exist yet, will be created`，随后经 pgBouncer 以 `oss911admin` 身份登录核对通过，`svc_admin: rejected on oss911, as it should be` |
| 60 | `List the lock entries without a wheel` 列出 `PyYAML==6.0.3`，随后取到；`contracts/openapi/admin-v1.json matches the installed program`；`The administration API answers on http://127.0.0.1:8092 ... (401)`；最后一条 `adm1 gets the run status page directly and through the front end; sup1 is refused (admin_only)` |
| 62 | 新发布目录，门户重启 |

然后浏览器（或端到端测试）：

```bash
cd ~/src/nexora_bi
test/e2e/run.sh tests/admin.spec.ts     # 6 passed
test/e2e/run.sh                          # 34 passed（原 28 项 + 管理 6 项）
```

`admin.spec.ts` 在开发机上是安全的：停用对话框只打开、核对说明、取消，**从不真停**（停一下也不该在共用的开发机上随手做；
2026-12-21 起停用期间的回扫记为「跳过」、恢复后夜间自动补齐，见 runbook 29）；热调只把回看从 15 调到 20 再撤销，最后源恢复原状。若 `lookback_minutes` 上已有别人设的热调值，相关两项
自动跳过，不动它。

## 出错时

| 现象 | 原因与处置 |
| --- | --- |
| 40 停在 `svc_admin: assert oss911 rejected it`，输出 `connected` | 21 还没跑，HBA 里没有 `svc_admin`。跑 21，再跑 40 |
| 60 停在 `Assert the administration API is for administrators only`，只列出 `adm1|admin|direct|…` 一行 | 首次部署时 HAProxy 要两次健康检查（间隔 5 秒）才把新后端标为可用，此前前端自己回 503 页，探针原先解析不了 HTML 就中止。剧本已改为先等前端转到管理接口再探；旧版剧本遇到时重跑 60 即可 |
| 60 停在 `svc-admin.env is missing` | 40 没跑，或 inventory 里没有 `svc_admin` 这一行 |
| 60 取 PyYAML 失败 | 这一步要联网；离网机器上 wheel 目录须随介质带来（runbook 90） |
| `front` 一项得到 404 或查询接口的错误码 | 21 没跑：HAProxy 还没有 `/v1/admin/` 路由 |
| `alerts:false` | 管理接口读不到 Prometheus（`SVC_PROMETHEUS_URL`）：`journalctl -u oss911-admin-svc -n 60` |
| 热调被拒 `param_invalid` | 契约的规则拒绝，正文里列出原因（如回看只能调大）。这不是故障：要调小走发布 |
| 改动时 409 `changed_meanwhile` | 别人刚改过；页面已重新加载，按现状重新决定 |

## 开发侧怎么验的

- 连库测试：`tools/svc_testdb.sh` 建的测试库多了一个 `zz_admin` 登录（属 `oss911_admin_svc`），管理接口测试以它运行——
  与生产同一角色，少授一项权限测试就失败。16 项（谁能用、每次留痕、运行状况在 Prometheus 有无两种情况、热调的规则、
  「照所见改」、无留痕即无改动、启停）；查询接口原 91 项照旧，加两份 OpenAPI 的核对，共 109 项全过（用重新建的测试库）
- 浏览器：替身环境（真门户、真查询接口与真管理接口连测试库，只有 Keycloak 是假的；告警读开发机上真的 Prometheus）
  跑 `admin.spec.ts` 6 项全过，并看过英文与阿语截图（阿语下时间与「旧值 → 新值」保持从左到右）

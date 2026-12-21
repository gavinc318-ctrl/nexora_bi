# 假 ICP 接口服务

开发期测试工具，**不交付**（AS-32）。开发机连不上真实的 ICP，接入程序在开发期调用它。

## 原则

- **照接口文档实现**与真实接口相同的请求与响应：鉴权、`cmsgateway-token`、窗口上下限
  （≤24 小时、≥5 秒）、不支持并发、CSV 附件、`result` 响应头。
- **接入程序里不得有「合成模式」分支**。调用假接口与调用真实接口的唯一差别，是部署时注入的
  地址与账号。否则鉴权、窗口与并发这些代码路径在开发期一次都没被执行过。
- 文档没写清、只能猜的行为，在代码里标为「猜 N」，编号对应 NOTES.md「假设登记草稿」第三节。
  **每一条都是联调核实项**：联调时必须逐条主动核实，不能以「跑通了」为准。
- 合成数据的比例是编的，**不得用于性能结论或指标口径结论**，只用于验证代码路径。

## 启动

开发机上用脚本，账号与端口从 `/etc/oss911/icp.env` 读（接入程序读的同一份，30-python 生成）：

```bash
test/fake_icp/start.sh [种子]
```

要一直开着（开机自启、退出登录或关终端都不停），装成系统服务 `oss911-fake-icp`：

```bash
sudo test/fake_icp/install-service.sh [种子]     # 装好并启动；改种子就带新种子再跑一次
systemctl status oss911-fake-icp                 # 日志：journalctl -u oss911-fake-icp -f
sudo systemctl restart oss911-fake-icp           # 改了 server.py 等之后（服务直接跑工作副本里的代码）
sudo test/fake_icp/install-service.sh --remove   # 停止并删除
```

不用用户服务（`systemctl --user`）：口令在 `/etc/oss911/icp.env`（airflow 所有、0600），用户服务读不到，
只能把口令复制出 `/etc/oss911`；开发账号也没开 linger，退出登录用户服务就停。系统服务用 `LoadCredential`
由 systemd 读这份文件、交给进程私有的凭据目录（`--env-file`），进程以调用 sudo 的用户运行，口令不上命令行。
重启后 `/_fake/control` 调过的「此刻」与注入回到默认。

不经脚本、手工指定账号时：

```bash
python3 test/fake_icp/server.py --port 18080 --seed 1 --account <工号>:<口令>
```

账号必须显式给出，仓库里不留任何口令，哪怕是假接口的。只监听 127.0.0.1。

| 参数 | 含义 |
| --- | --- |
| `--seed` | 合成数据的种子。同一种子、同一窗口、同一「此刻」，返回内容完全相同 |
| `--token-ttl` | token 有效期（秒），默认 600。开发期设短，让鉴权重取的路径常被走到 |
| `--emit-mode` | `on_leave`（默认）：腿离开设备时才出现；`on_enter`：一进入设备就出现，字段随时间补齐，整通结束时末腿由正序号改为 -1（猜 15） |

## 测试用的控制端点（真实接口没有，接入程序永远不调）

```bash
# 把「此刻」固定在某个时间（不传则用真实 UTC 时间）
curl -s -X POST localhost:18080/_fake/control -d '{"now": "2026-10-14 12:00:00"}'

# 下一次下载混入边界数据（用一次即清）
curl -s -X POST localhost:18080/_fake/control \
  -d '{"inject": ["inversion", "null_waitbegin", "unknown_calltype", "dup_callidnum", "comma_in_callerno"]}'

# 其余：让现有 token 全部失效 / 下几次下载直接失败 / 人为延时以制造并发冲突 / 切换出现模式
curl -s -X POST localhost:18080/_fake/control \
  -d '{"expire_tokens": true, "fail_next": ["300-015"], "delay_seconds": 1.0, "emit_mode": "on_enter"}'

curl -s localhost:18080/_fake/state
```

### 配置同步（synwas，if03d · DD-94）

九个 GET 照接口文档 p.907–933（`reference.py`），读的是一份「网关副本」；类型不一致照文档原样（ccId 为字符串、
versions 的时间是毫秒数字、result 是对象）。改动副本即模拟网关做了一次同步：

```bash
curl -s -X POST localhost:18080/_fake/control -d '{"ref": {"rename": {"agentNo": "101", "agentName": "New"}}}'
curl -s -X POST localhost:18080/_fake/control -d '{"ref": {"remove": "102"}}'          # 删坐席并升版本
curl -s -X POST localhost:18080/_fake/control -d '{"ref": {"add": {"agentNo": "170"}}}'
curl -s -X POST localhost:18080/_fake/control -d '{"ref": {"bump": true}}'            # 只升版本、内容不变（Q34）
curl -s -X POST localhost:18080/_fake/control -d '{"ref": {"set_version": 5}}'        # 版本倒退
curl -s -X POST localhost:18080/_fake/control -d '{"ref": {"status": 1}}'             # 同步进行中（3 = 失败）
curl -s -X POST localhost:18080/_fake/control -d '{"ref": {"end_time": "2026-10-01 00:00:00"}}'   # 副本多日未刷新
```

### 坐席历史指标（hindex/agent，if03b / if03c · DD-98）

`POST /cmsgateway/resource/hindex/agent` 照接口文档 p.935–936、p.1035（`agent_index.py`）。接口没有日期参数，假接口答
「当日至今」，平台的日按 UTC+3 切（Q36 未答，这是假设）：

- `IDX_04_03_001`：当日 inTime 的签入区间，到「此刻」为止；仍在线的 outTime 为空串、duration 算到此刻（Q37 未答）。
  话单把呼叫分给任意时刻的任意坐席，故每名坐席几乎全天在线（两段，中间休息）；少数坐席第二段跨过午夜（Q38）
- `IDX_04_02_*`：当日至今的累计。呼入数与呼入时长取自同一天的假话单，与话单的坐席腿对得上；其余状态是编的。
  值一律为字符串，空闲时长写成「n.0」（照文档样例）
- 工号不在 101–160：全部指标为 null（照文档样例）

```bash
curl -s -X POST localhost:18080/_fake/control -d '{"agent_inject": ["day_bad_value"]}'     # 一个日累计值为 "12.5"
curl -s -X POST localhost:18080/_fake/control -d '{"agent_inject": ["session_inverted"]}'  # 一段区间签出早于签入
curl -s -X POST localhost:18080/_fake/control -d '{"agent_inject": ["extra_agent"]}'       # 多返回一个没请求的工号
curl -s -X POST localhost:18080/_fake/control -d '{"agent_inject": ["agent_missing"]}'     # 少返回第一个请求的工号（登记，不隔离）
```

某坐席某天的某一项日累计一直返回 null（不是用一次即清：那一天每次请求都是 null，当天就以空值封账；平台的日过去后自动不再生效）。
用来验证状态时长 M-R10 至 M-R15 的分子与分母都不计这一坐席日（DD-101 注 2026-11-25）。传 `[]` 清除：

```bash
curl -s -X POST localhost:18080/_fake/control \
  -d '{"agent_null": [{"day": "2026-11-26", "agent": 101, "index": "IDX_04_02_010"}]}'      # 101 当天的事后处理时长
```

## 覆盖的边界情况（NOTES.md 草稿第二节）

| # | 情况 | 怎么造出来 |
| --- | --- | --- |
| 1 | 通话进行中，尚无 -1 腿 | 「此刻」落在通话中途 |
| 2 | 时序倒置 | 注入 `inversion` |
| 3 | 回看窗口内重复取到 | 相邻窗口重叠；同一通呼叫在任何窗口取到的内容都一致 |
| 4 | 超过回看长度的长通话 | 约 5% 的通话长 16–45 分钟 |
| 5 | WAITBEGIN 为空 | 注入 `null_waitbegin` |
| 6 | CALLTYPE 不在值表内 | 注入 `unknown_calltype` |
| 7 | 同一 CALLID 内 CALLIDNUM 重复 | 注入 `dup_callidnum` |
| 8 | 腿恰在窗口边界上 | 部分呼叫恰在整分开始；窗口按 [起, 止) 半开区间 |
| 9 | 空结果 | 窗口在「此刻」之后，只返回表头 |

## 自测

```bash
python3 test/fake_icp/test_fake_icp.py -v
```

22 项，验的是假接口自己守住了约束、也真能造出上面的边界情况。这些测试做过反向验证：
把假接口的窗口上限、并发拒绝、乱序、半开区间、-1 腿判定逐一改坏，对应的测试都会失败。

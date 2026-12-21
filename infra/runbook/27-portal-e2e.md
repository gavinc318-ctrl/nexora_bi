# 第 27 步 —— 门户端到端测试（DD-102 第 ④ 块）

## 这一步在做什么

用 Playwright 驱动真浏览器，走开发机上真实部署的整条路径：浏览器 → HAProxy（8000）→ 门户与查询接口，登录走真 Keycloak（8080）
的登录页。不模拟服务层：权限判定、行过滤、拒绝码全是真代码在真库上给的（DD-102 第九条；测试的路径须与部署一致，DD-93）。

`test/e2e/`，开发工具，不交付、不进 MANIFEST（Playwright 属开发工具链，Mac 侧 2026-11-25 注八）。28 项：

| 文件 | 查什么 |
| --- | --- |
| `roles.spec.ts` | ct101 · sup1 · disp1 · adm1 各自的首页、报表目录（与 `reports/*.yaml` 给该角色的逐一相等）、指标字典；接警员只见本人一行且只见工号，主管见全部坐席与姓名 |
| `refusals.spec.ts` | 接警员改地址栏开 R-21：页面「不可用」、接口 403；不存在的报表同一个 403；地址里塞 `filter.agent=102`、或直接拿自己的令牌调接口查 102：只回自己的行；中心级、不存在、未实现的指标同为 `metric_not_permitted` 且不含表名；要坐席姓名 `field_not_permitted`；`/v1/me` 不列读不了的表。调度员一张话务表都读不了。工号对不上的接警员（ct_unknown）得到拒绝而不是空页。没有令牌 401 |
| `session.spec.ts` | 刷新三个页面：每次整页跳回 Keycloak 再回来，**登录表单一次都不出现**，地址（报表、范围、筛选）原样保留；浏览器存储里没有令牌。退出后再访问要密码 |
| `arabic.spec.ts` | 阿语：`dir=rtl`、页头与表格镜像、全页没有东阿拉伯数字、草稿提示；五个页面的阿语截图附在报告里给人看；日期选择器周日起始 |
| `csp.spec.ts` | 响应头的策略；首页、目录、字典与主管能看的七张报表逐页：CSP 拒绝**只有**已知的那一种（每张表格两条，表格测滚动条宽度），数目精确等于表格数 × 2 |
| `report-page.spec.ts` | 慢请求后返回不覆盖新条件（Mac 侧要的那一例：拦截接口、让旧条件的回答晚 4 秒到）；改条件旧数即清、打印禁用；同条件刷新保留并标「Updating…」、此时打印只出提示；数据未就绪的日期标「Incomplete result」而非「无数据」；打印版式 |

## 前提（只做一次）

Chromium 在这台机上缺九个系统库（`ldd` 查出来的，只在开发机装，不进 MANIFEST）：

```bash
sudo apt-get install -y libasound2t64 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libgbm1 \
  libxcomposite1 libxdamage1 libxfixes3 libxrandr2
```

第一次运行时 `run.sh` 会 `npm ci` 装 Playwright（约 20 MB），并把 Chromium 下到 `~/.cache/ms-playwright`（约 700 MB；
本机账户下已有，跳过）。Node 用 62 装好的 `/opt/oss911-build/node-v26.13.1-linux-x64`。

被测的是**已部署**的东西：先按 runbook 26 部署完，再跑。

## 执行

```bash
cd ~/src/nexora_bi
test/e2e/run.sh
```

会要一次 sudo 口令：读 `/etc/oss911/keycloak-test-users.env` 里的测试用户口令，只放进测试进程的环境变量，不上命令行、不落文件。
约一分半。末尾应为 `28 passed`。

只跑一个文件：`test/e2e/run.sh tests/csp.spec.ts`。

## 看报告与阿语截图

结果在 `test/e2e/playwright-report/`（HTML）。从 Mac 看：

```bash
# 在开发机
cd ~/src/nexora_bi/test/e2e && PATH=/opt/oss911-build/node-v26.13.1-linux-x64/bin:$PATH \
  npx playwright show-report --host 127.0.0.1 --port 9323
# 在 Mac 另开隧道 ssh -L 9323:127.0.0.1:9323 <开发机>，浏览器开 http://127.0.0.1:9323
```

`arabic.spec.ts` 那一项展开，「Attachments」里是五张阿语整页截图（首页、R-09、R-04、R-05、指标字典）。失败的用例另附失败瞬间的截图与
trace（`npx playwright show-trace <文件>`）。

## 出错时

| 现象 | 原因与处置 |
| --- | --- |
| `error while loading shared libraries` | 上面的 apt 没装 |
| `KC_TEST_xxx is not set` | 没经 `run.sh` 跑，或口令文件里没有这个用户（23 建的七个：ct101 ct102 ct_noagent ct_unknown disp1 sup1 adm1） |
| 停在 `#username` 找不到 | 门户 `config.json` 里的 Keycloak 地址打不开，或已登录（不该发生：每项一个新浏览器上下文） |
| roles 的目录比对失败 | 46 没跑：库里的报表定义与仓库的 `reports/` 不一致 |
| csp 多出别的拒绝 | 某个组件开始注入样式或脚本。**不要放宽策略**，看是哪一条、哪个组件（Mac 侧 11-25 注七） |
| R-04 / ct101 没有行 | 近 7 天没有 101 的话单：假 ICP（18080）没在跑。`systemctl status oss911-fake-icp`；没装就 `sudo test/fake_icp/install-service.sh`（runbook 10） |

## 开发侧怎么验的

开发这些测试时我拿不到测试口令，所以另搭了一套：真门户程序、**真查询接口（本仓库代码）连 `tools/svc_testdb.sh` 建的测试库**，
只有 Keycloak 是假的（RS256 签名、发 JWKS，登录页与真 Keycloak 同样的 `#username` `#password` `#kc-login`）。28 项全过，连跑三遍
（84 次）无一失败。真 Keycloak 这一段——登录页、会话 cookie、刷新时不出表单、退出——要在本 runbook 的真实运行里才算验过。

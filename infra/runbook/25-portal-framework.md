# 第 25 步 —— 门户框架（DD-102 第 ③ 块）

## 这一步在做什么

门户从占位页变成可用的框架。全部经服务层取数，门户自己不算任何数（LD-05 5.2）：

- **登录**：经 Keycloak，授权码加 PKCE（S256）。令牌和刷新令牌**只在内存里**；刷新页面会整页跳回 Keycloak，
  会话还在就立刻跳回来，**不出登录表单**。页面开着时用刷新令牌续期，不用隐藏页面
- **按角色的首页**：接警员看「我今天至今」（R-04、R-26 的当天临时值），主管看中心趋势（D-06），调度员和管理员看报表目录。
  首页里的报表也必须在该角色的目录里，否则退回目录
- **阿英切换与从右至左**：页头切换，记在本浏览器。阿语时整页镜像，图表的时间轴从右往左、数值轴在右；数字一律西阿拉伯数字，
  日期年-月-日（LD-05 3.3、3.4）；日期选择器按周日起始
- **报表目录**：`GET /v1/reports` 给什么就列什么，按域分组
- **报表页**：按定义通用渲染。时间范围（预设或自选）、数据版本（定稿 / 最新含临时）、该角色可用的筛选；表与图；
  元字段按 LD-05 第 4 章分级——临时值标记、「映射未验证」、数据截至时刻常驻，口径版本在每列指标的提示里并链到指标字典；
  来源标注常驻并随页脚打印；定时刷新的页面（D-06）每 5 分钟重取。范围、版本、筛选都在地址里，可收藏、可刷新
- **指标字典**：`GET /v1/metrics`，**只列本角色能读的指标**（未实现的、所在表本角色读不了的都不列，由服务层过滤，LD-05 2.2），
  每个指标的版本、生效日、所在表
- **第三方声明**：在右上角用户菜单里（MIT 与 Apache 许可要求随软件提供，不必每页都挂）
- **打印**：A4，方向按报表定义；导航和按钮不打印；表头跨页重复

不做（DD-102）：导出、订阅、保存的视图、大屏、移动端、记录检索。

## 执行

服务层（0.4.2：指标字典与 `/v1/me` 只回答本角色能读的，查询对读不了、未实现、不存在的指标同一个拒绝）与门户的源码变了，Keycloak、HAProxy 不用动：

```bash
sudo -v
cd ~/src/nexora_bi/infra
ansible-playbook playbooks/60-svc.yml    -e ansible_connection=local -K
ansible-playbook playbooks/62-portal.yml -e ansible_connection=local -K
```

两个剧本再各跑一遍，应为 `changed=0`。

| 步骤 | 预期 |
| --- | --- |
| 60 | 服务层重装（0.4.2）、OpenAPI 一致；最后一条验证里 disp1 一行变为 `disp1|403|metric_not_permitted`，断言全过 |
| 62 | 新的发布目录（`src/portal` 的树哈希变了）；锁文件变了，所以 npm 缓存和物料包都是新的一版（约多 10 MB）。`Assert the build passed` 显示 `licenses: 150 packages, 51 distributed; list matches`；构建里多了 `npm run test`（11 项）；最后四条断言照旧全过 |

## 在浏览器里看

门户和 Keycloak 是两个源，浏览器两个都要能到。从 Mac：

```bash
ssh -L 8000:127.0.0.1:8000 -L 8080:127.0.0.1:8080 <开发机>
```

浏览器打开 `http://127.0.0.1:8000/`。测试用户的口令：

```bash
sudo cat /etc/oss911/keycloak-test-users.env
```

| 用户 | 应看到 |
| --- | --- |
| `sup1` | 首页「Centre performance」：D-06 三张图，近 30 天，今天那一格颜色淡、顶部「Today's figures are provisional」；目录里七张；指标字典 22 个 |
| `ct101` | 首页「My day so far」：R-04 与 R-26 只有 101 一行、标「Your own records only」；目录里只有 R-04、R-26；指标字典只有 12 个（自己那几张表上的）；地址栏改成 `/reports/R-21` 显示「This report is not available」（服务层 403，不是门户藏起来的） |
| `disp1` | 首页「No reports are available for your role yet.」；指标字典「No metrics are available for your role yet.」（调度类 mart 等 CAD 线） |

逐项核对：

1. **刷新不出登录表单**：在任一报表页按 F5，页面闪一下回到原处，不出现 Keycloak 登录页
2. **阿语**：页头切到「العربية」，整页镜像；R-09 的折线图时间从右往左；日期选择器周日起始、数字是 0-9；
   报表标题仍是英文并带「الترجمة العربية قيد الإعداد」（阿语标题尚未给出）
3. **控制台**：开发者工具的控制台里，每张表格会有两条 CSP 拒绝（表格测滚动条宽度，见 `src/portal/src/antd-root.tsx`），
   **除此之外**不应有任何 CSP 报错
4. **打印**：任一报表页点「Print」，预览为 A4，R-01、R-26 横向，其余纵向，没有导航和按钮
5. **退出**：右上角用户名 → Sign out，回到门户后要求重新登录

## 出错时

| 现象 | 原因与处置 |
| --- | --- |
| 打开门户就是「The portal could not start」 | 下面一行是原因。`/config.json` 取不到：门户进程（`journalctl -u oss911-portal -n 40`）；Keycloak 发现文档取不到：隧道没带 8080 |
| 登录后报表都显示「This panel could not be loaded」，错误 `unauthenticated` | 令牌的 iss 与服务层配置不一致：浏览器经的 Keycloak 地址必须是 `http://127.0.0.1:8080`（与 `svc.conf` 的 `SVC_OIDC_ISSUER` 同） |
| 登录页报 `Invalid parameter: redirect_uri` | 门户不是从 `http://127.0.0.1:8000` 打开的（回调地址只登记了这一个，23-keycloak-realm） |
| 阿语界面里分页、日期选择器是英文 | 见 troubleshooting「门户」一节 |

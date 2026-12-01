# 第 24 步 —— 门户的构建、许可扫描与同源上线（DD-102 第 ② 块）

## 这一步在做什么

门户（第 10 步）的工程骨架与上线路径，页面内容还只是占位页；登录、首页、报表页是第 ③ 块。

- **前端工程** `src/portal`：Vite + React + TypeScript + Ant Design，`package-lock.json` 入库，`npm ci` 安装，不跑任何依赖的安装脚本
- **Node** 只装在构建机：`/opt/oss911-build/node-v26.13.1-linux-x64`。取锁定时仍在支持期内最久的长期支持版——26「Lithium」，
  2026-10-28 进入长期支持，维护到 2029-04-30（Node 官方日程，2026-11-29 读取；24 到 2028-04-30 为止）。生产不装 Node
- **构建账户** `oss911build`：前端构建要执行上千个第三方文件，不以 root、也不在仓库里跑。源码取自提交（`git archive HEAD`），
  `src/portal` 有未提交改动时剧本停下
- **许可扫描**（`scripts/licenses.mjs`，构建的一部分）：锁文件里每个包都查，按「实际打进产物的模块」判定是否随产品分发。
  随产品分发的只许 MIT · Apache-2.0 · BSD-2/3-Clause · ISC · 0BSD · CC0-1.0 · OFL-1.1；只在构建期用的另许 MPL-2.0
  （`lightningcss`，Mac 侧 2026-12-01 认可）。清单外或缺许可即构建失败。结果登记 `compliance/portal-npm-licenses.csv`，与构建结果不一致也失败
- **第三方声明文件**：构建时生成 `third-party-notices.txt`（各包版权与许可原文），随静态文件交付，门户页脚有入口
- **严格的内容安全策略**：脚本、样式、字体、图片只许同源，连接只许同源与 Keycloak 一处，**没有任何内联样式或脚本**。
  Ant Design 默认在运行时注入样式，做法见 `src/portal/src/antd-root.tsx` 文件头
- **静态文件进程** `oss911-portal`：服务层包里的第二个程序（Starlette，已在 venv-svc 里，不新增组件），127.0.0.1:8091
- **同源分流**：HAProxy 加 HTTP 前端 127.0.0.1:8000，`/v1/` 进服务层，其余进门户
- **Keycloak**：门户 client 改为 PKCE S256 必须，回调只许 `http://127.0.0.1:8000/auth/callback`，跨源只许门户的源
- **构建物料包**：Node 安装包与这一版锁文件的 npm 缓存，带校验和与清单，放 `/opt/oss911-build/packages/`。
  不进 MANIFEST、不进生产介质，随源码交付——为八年内上游下架包或换维护方时仍能重建

## 前提

runbook 23（第 ① 块）已部署：60 的验证要看报表目录。

## 执行

```bash
sudo -v
cd ~/src/nexora_bi/infra
ansible-playbook playbooks/21-connection.yml     -e ansible_connection=local -K   # HAProxy 加门户前端（会重启 HAProxy）
ansible-playbook playbooks/23-keycloak-realm.yml -e ansible_connection=local -K   # 门户 client：PKCE、回调、跨源
ansible-playbook playbooks/60-svc.yml            -e ansible_connection=local -K   # 服务层 0.4.0（含门户程序）
ansible-playbook playbooks/62-portal.yml         -e ansible_connection=local -K   # 构建、扫描、安装、起服务、验证
```

21 改了 HAProxy 配置会**重启** HAProxy，经它的数据库连接会断一下：挑没有 DAG 在跑的时候。

四个剧本再各跑一遍，应为 `changed=0`（62 第二遍发现这一版已构建，不再构建）。

| 步骤 | 预期 |
| --- | --- |
| 21 | HAProxy 配置变更、重启；`haproxy -c` 通过 |
| 23 | `changed: client oss911-portal settings`；新增一行 `verified: portal flow oss911-portal: PKCE S256 required, redirect only to http://127.0.0.1:8000/auth/callback`；七个测试用户照旧 verified |
| 60 | 服务层重装（0.4.0）、OpenAPI 一致、断言照旧全过 |
| 62 | 首次：建 `oss911build`、下载 Node（约 30 MB）与 npm 包（约 44 MB）、构建约一分钟。`Assert the build passed` 显示 `licenses: 140 packages, 31 distributed; list matches`；最后四条断言全过：页面与安全头、运行时配置·声明文件·带哈希的资源·应用路由、`/v1/me` 经分流到服务层得 401 |

可选：从 Mac 用 `ssh -L 8000:127.0.0.1:8000 <开发机>` 后在浏览器打开 `http://127.0.0.1:8000/`，应看到占位页与页脚的
「Third-party notices」链接；开发者工具的控制台**没有**任何「Content Security Policy」报错。

## 核对

```bash
curl -sI http://127.0.0.1:8000/ | grep -i -E "content-security-policy|cache-control"
curl -s  http://127.0.0.1:8000/config.json
curl -s  http://127.0.0.1:8000/v1/me                 # {"error":"unauthenticated",...}：经分流到了服务层
ls -l /opt/oss911/portal/ /opt/oss911/portal/releases/
ls -l /opt/oss911-build/packages/
sudo tar -tf /opt/oss911-build/packages/oss911-portal-build-materials-*.tar | head
```

`/opt/oss911/portal/current` 指向 `releases/<src/portal 的树哈希前 12 位>`；`releases/<同名>.source` 记来源。

## 构建物料包与离线重建

`/opt/oss911-build/packages/oss911-portal-build-materials-<锁文件哈希前 12 位>.tar`，旁边是它的 `.sha256`。包里：

| 内容 | 说明 |
| --- | --- |
| `node-v26.13.1-linux-x64.tar.xz` | 校验和与 inventory 的 `portal_node_sha256` 一致（取自该版本官方 SHASUMS256.txt） |
| `npm-cache-<锁文件哈希前 12 位>/` | 这一版锁文件的 npm 缓存；每个包由 npm 按锁文件里的 sha512 校验。完整性已由 `npm ci --offline` 构建证明 |
| `package-lock.json` `.npmrc` | 缓存所属的锁文件与 npm 设置 |
| `BUILD-MATERIALS.txt` | 清单 |

缓存只含 linux-x64 的平台包（构建机是 linux-x64）；换构建机架构需要重新取料。

离线重建（构建机没有外网）：

```bash
sha256sum -c oss911-portal-build-materials-<哈希>.tar.sha256
sudo mkdir -p /opt/oss911-build/materials
sudo tar -xf oss911-portal-build-materials-<哈希>.tar -C /opt/oss911-build/materials node-v26.13.1-linux-x64.tar.xz npm-cache-<哈希>
ansible-playbook playbooks/62-portal.yml -e ansible_connection=local -K -e portal_build_fetch=false
```

`portal_build_fetch=false` 时缺任何东西都直接失败，不会去联网。

## 改依赖（开发侧）

1. 改 `src/portal/package.json`（版本一律写死），`npm install` 更新锁文件
2. `npm run build`；许可扫描失败就停下——清单外的许可要在 LD-09 定，不在脚本里放宽
3. `npm run licenses:write` 重写 `compliance/portal-npm-licenses.csv`，看差异，与锁文件一起提交；直接依赖登记 `compliance/components.csv`
4. 随包分发的包若没带许可文件，从它的上游仓库取原文放 `src/portal/licenses-supplement/<包名，/ 换成 __>.txt` 并注明出处

**Node 的支持期到 2029-04-30**，合同期八年，期间至少要换两次长期支持版：改 inventory 的 `portal_node_version` 与
`portal_node_sha256`、`package.json` 的 `engines`，重新构建与打包物料。

## 出错时

| 现象 | 原因与处置 |
| --- | --- |
| `Uncommitted changes in the portal's source` | 构建取提交，不取工作区；先提交 |
| `venv-svc has no oss911_svc.portal` | 先跑 60 |
| `node-...tar.xz is missing` | 离线时缺物料：按上节放入物料包；有外网时去掉 `-e portal_build_fetch=false` |
| `npm ci --offline failed` | 缓存缺这一版锁文件的包：锁文件变了而物料包是旧的 |
| `licenses: ... is not on the ... list` | 出现清单外许可：停下，提需定（LD-09） |
| `compliance/portal-npm-licenses.csv differs` | 依赖或打包结果变了而清单没重生成：`npm run licenses:write` 后提交 |
| 62 最后：`Nothing on http://127.0.0.1:8000` | 21 没跑（HAProxy 还没有门户前端） |
| `/v1/me` 得 404 `API paths are not served by the portal` | HAProxy 把 `/v1/` 送进了门户：21 的配置不是新的 |
| 503 | 后端没起：`journalctl -u oss911-portal -n 40`、`systemctl status oss911-svc` |
| 23：`accepted an authorization request without PKCE` | client 的 PKCE 属性没生效：在 Keycloak 管理台看 oss911-portal 的 Advanced → PKCE Method |

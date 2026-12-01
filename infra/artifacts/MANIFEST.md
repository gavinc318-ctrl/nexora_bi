# 外部物料清单

离网重建的物料依据。**每引入一个外部依赖就加一行，当场加。**

## 记录规矩

- **当场加，不事后补。** 事后补一定漏，而漏的恰恰是当时觉得「这个很常见」的那些
- **校验和必填。** 没有校验和的物料在离网导入时无法验证完整性，等于来源不明
- **「为什么是这个版本」必填。** 两年后有人问「能不能升」，这一列是唯一的答案来源。
  写「最新版」等于没写——要写清是被什么约束定住的：与 OS 默认仓库一致、
  与某组件的兼容矩阵、还是踩过某个坑
- **不删行。** 换版本是**加一行新的并把旧行标为「已替换」**，不是改原行。
  历史要可追溯——出问题时第一个要查的就是「上次是什么版本，什么时候换的」

## 类别

| 代号 | 供给链 | 离网导入方式 |
| --- | --- | --- |
| OS | Ubuntu 包源 | 内网 apt 镜像 |
| CT | 容器镜像 | 内网镜像仓库 |
| PY | PyPI | 内网 PyPI 镜像 |
| NPM | npm | 内网 npm 镜像 |
| MVN | Maven | 内网 Maven 镜像 |
| ISO | 安装介质 | 离线介质直接携带 |

五条供给链对应 LD-09 第 7 章。**任一条断供都会使补丁停滞**，
所以每条都要有明确的维护责任人（在 LD-08 中落实到人）。

---

## 清单

| 类别 | 物料 | 版本 | 来源 | SHA-256 | 引入 | 为什么是这个版本 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ISO | ubuntu-24.04.5-live-server-amd64.iso | 24.04.5 | releases.ubuntu.com/24.04/ | 97f3d7ffb032c3eb3b23d2c8be9cc76e60c2c1f2c0146ba5ba9fe01cafae0fd8 | 2026-09-28 | 24.04 LTS 的当前点版本。选 24.04 而非 26.04：默认仓库即 PG 16，与已验证的 DDL 一致，零返工；生态成熟两年半（DD-62） | 在用 |
| OS | 基线包集（见 inventory/dev.yml 的 base_packages） | 随 24.04 仓库 | Ubuntu noble 官方源 | 由 apt 源签名保证 | 2026-09-29 | 四组：基础操作、编辑器、卷管理、排障工具、Ansible 运行时。版本不单独钉——跟随 OS 源，由 24.04 的冻结版本保证一致性 | 在用 |
| OS | ansible-core | 2.16.3-0ubuntu2 | Ubuntu noble 官方源 | 由 apt 源签名保证 | 2026-09-29 | 控制节点装在开发机自身而非 Mac：Ubuntu 源是离线环境唯一有对应物的供给链，Homebrew/pipx 在离网环境没有。用 ansible-core 而非 ansible 全家桶——后者含约百个 collection，与「只用 ansible.builtin」的纪律冲突 | 在用 |
| OS | swap: /swap.img | 8 GB 文件 | 安装器创建 | — | 2026-09-29 | 装机默认。保留作兜底，但 vm.swappiness=10 使其不成为常规内存层；生产的库虚机按 RS-01 禁用交换 | 在用 |
| OS | podman | 4.9.3+ds1-1ubuntu0.2 | Ubuntu noble 官方源 | 由 apt 源签名保证 | 2026-09-30 | 随 24.04 仓库，不单独钉版本。rootful 运行（共享机器，见 runbook/03）；网段隔离依赖 netavark 的 isolate 选项，该选项在本版可用并已实测生效 | 在用 |
| OS | postgresql-16 | 16.15-0ubuntu0.24.04.1 | Ubuntu noble 官方源 | 由 apt 源签名保证 | 2026-09-30 | 24.04 默认仓库即 PG 16，与已验证的 DDL 一致，零返工且少一条离网供给链（DD-62）。注意 PG 16 的上游支持到 2028-11，八年合同期内必然经历一次大版本升级，演练规程在 LD-08 | 在用 |
| OS | postgresql-16-postgis-3 | 3.4.2+dfsg-1ubuntu3 | Ubuntu noble 官方源 | 由 apt 源签名保证 | 2026-09-30 | 随 PG 16 的配套版本。空间聚合（网格化、点在面内判定）依赖它；升级 PG 大版本时 PostGIS 须同步评估，二者的兼容矩阵是硬约束 | 在用 |
| OS | ICU（随 PostgreSQL 引入） | 随 noble 基线 | Ubuntu noble 官方源 | 由 apt 源签名保证 | 2026-09-30 | DD-63 的列级 collation 依赖 ICU。ICU 版本变化会改变排序结果，升级时须检查 PostgreSQL 的 collation version 并按需 REINDEX——这是记在这里的原因 | 在用 |
| OS | skopeo | 随 noble 仓库 | Ubuntu noble 官方源 | 由 apt 源签名保证 | 2026-10-08 | 容器镜像跨墙传递的唯一可用工具。`podman save/load` 会丢掉多架构 manifest list，导致 `load` 直接拒绝（2026-10-08 实测），skopeo 做的是 manifest 的逐字节拷贝。**墙内也要装**，因为导入与复验都靠它，所以它必须进 apt 闭包 | 在用 |
| CT | Keycloak | 26.0.8 | quay.io/keycloak/keycloak:26.0 | sha256:09a381c715ab0b111835b70f2905955274843a219c6f27efb348e4d9f4086858 | 2026-10-07 | 身份与令牌（LD-07 第 6 章）。26.x 是 KC_BOOTSTRAP_ADMIN_* 环境变量与独立管理端口 9000 的版本线；开发机用 start-dev，生产用 start --optimized。按 digest 钉死——tag 会被重新发布，digest 不会 | 在用 |
| CT | SeaweedFS | 3.80 | docker.io/chrislusf/seaweedfs:3.80 | sha256:1055999e08eed1789b0ae45d235126e4495e23d3fb9d6396293fd42539b1ae6a | 2026-10-07 | 对象存储：现场媒体、发布制品、导出文件。选它而非 MinIO 的理由见 DD-46（上游健康度优先于许可）。开发机单机 server 模式，生产三节点（PL-04） | 在用 |
| CT | Prometheus | v2.55.1 | docker.io/prom/prometheus:v2.55.1 | sha256:2659f4c2ebb718e7695cb9b25ffa7d6be64db013daba13e05c875451cf51b0d3 | 2026-10-07 | 可用性与指标采集。不用 Grafana（AGPL，见组件选型），看板由本方门户承担。开发机留存 15 天，生产按 LD-08 的留存要求另定 | 在用 |
| CT | Alertmanager | v0.34.2 | docker.io/prom/alertmanager:v0.34.2 | sha256:39d8bb3966c694a124428a3a88fbcffd40bd069129ecd47c059f8a3f17c55f3b | 2026-11-24 | 告警投递（DD-100 第三块）：分组、静默、重复，经 webhook 交给投递端（开发机为假网关，生产为统一投递服务）。单实例、关闭集群通信；配置部署前由镜像自带 amtool 检查 | 在用 |
| PY | Airflow 官方 constraints 文件 constraints-3.3.2/constraints-3.12.txt | 对应 Airflow 3.3.2 / Python 3.12 | raw.githubusercontent.com/apache/airflow/constraints-3.3.2/constraints-3.12.txt | 821effd0f491975682f2774fca3427d7bc2f59ca6de68dcb413ad2c8f890e58c | 2026-10-08 | 这一行是整个 Airflow 依赖树的冻结依据（DD-69）。上游为每个版本发布经 CI 验证的约束集；不用它就等于让 pip 在装机时自行解析数百个包，同一份剧本在不同时间装出的环境会不同。文件名中的 py 版本必须与目标机的 python3 次版本一致（本机 3.12），换 OS 时要同步换 | 在用 |
| PY | apache-airflow（含 postgres / celery 等 extras） | 3.3.2 | PyPI，经 constraints 解析后下载至 wheelhouse | 由 constraints 文件（上一行）与 wheelhouse 内各 wheel 自身的哈希保证 | 2026-10-08 | 调度。3.2.0 起支持 Python 3.10–3.14，组件为 api-server / scheduler / dag-processor / triggerer（不再是 webserver），剧本与 systemd 单元按此编排。版本钉在 3.3.2 而非跟随最新：constraints 是按版本发布的，升级意味着换一整套约束并重新验证 | 在用 |
| PY | dbt-core 与 dbt-postgres（连同 dbt-adapters / dbt-common / agate / psycopg2-binary 等 59 个包） | dbt-core 1.12.5 · dbt-postgres 1.11.0（全部 59 个包的钉死版本见 infra/dbt-requirements.lock） | PyPI，由本方解析一次后冻结 | 由 lock 文件内各包的钉死版本保证 | 2026-10-08 | 模型构建。dbt 没有上游 constraints，故由本方在有网环境解析一次、pip freeze 冻结入库（DD-69）。**这是一项长期运维义务**：升级 dbt 时要自己重新解析并复核组合可用，没有上游替我们验证 | 在用 |
| PY | 接入程序 venv-ingest 的依赖（psycopg 3.3.6 · psycopg-binary 3.3.6 · PyYAML 6.0.3 · setuptools 84.0.0 · typing_extensions 4.16.0，共 5 个包） | 见 infra/ingest-requirements.lock | PyPI，由本方解析一次后冻结（30-python 的 -e ingest_relock=true） | 由 lock 文件内各包的钉死版本保证 | 2026-10-14 | 接入程序（DD-84）。驱动选 psycopg 3 而非 pg8000：上游健康度优先于许可（DD-86）；psycopg 为 LGPL-3，按修订后的 LD-09 4.2 只 import、不修改、不打成单文件可执行。setuptools 在 lock 里是因为离网构建本方的包要用它（--no-build-isolation）。与 dbt 的 psycopg2 并存于 wheelhouse，互不替代 | 在用 |
| PY | 服务层 venv-svc 的依赖（fastapi 0.163.1 · starlette 1.10.0 · uvicorn 0.54.0 · pydantic 2.14.3 · pydantic_core 2.50.4 · PyJWT 2.15.1 · cryptography 50.0.2 · psycopg 3.3.9 · PyYAML 6.0.3 等，共 22 个包） | 见 infra/svc-requirements.lock | PyPI，由本方解析一次后冻结（60-svc 的 -e svc_relock=true） | 由 lock 文件内各包的钉死版本保证 | 2026-11-17 | 查询 API（DD-99）。许可：FastAPI、pydantic、pydantic_core、PyJWT、annotated-types、annotated-doc、anyio、h11、typing-inspection 为 MIT；Starlette、uvicorn、click、idna、pycparser 为 BSD-3；cryptography 为 Apache-2.0 / BSD-3 二选一；opentelemetry-api 为 Apache-2.0（新版 FastAPI 引入）；cffi 为 MIT；typing_extensions 为 PSF；psycopg 为 LGPL-3（同 venv-ingest 的条件）。uvicorn 不带 [standard]（不引入 uvloop、httptools）。测试用的 pytest、httpx 不进 lock。【2026-12-01 第 11 步】加 PyYAML 6.0.3（MIT，与 venv-ingest 同一版本）：管理接口 import 接入程序的契约校验（DD-88 第十四条，一套规则），60-svc 把本方的 oss911-ingest 包以 --no-deps 装进 venv-svc，只用其 contract 模块；本方包不从任何索引解析，不单列 | 在用 |
---

## 待补

这些是已知会引入、但尚未落地的物料，先占位以免遗漏：

- pgBouncer、HAProxy（OS 源）— 已安装，待补本清单
- Apache Superset（PY 或 CT）
- WeasyPrint、python-docx（PY）
- Node.js 工具链、React、TypeScript（NPM）
- FreeTDS 驱动链（OS 源，迁移期组件）
---

## 容器镜像的三条纪律

**一、按 digest 钉死，不按 tag。** tag 会被重新发布——同一个 `keycloak:26.0`
今天和半年后可能是两个不同的镜像，而离网环境里你无从发现。digest 不会变。
剧本首次按 tag 拉取时会把解析出的 digest 打印出来，**当场填回 inventory 与本清单**。
这一步刻意保持手工：自动写回就没人看了，而「这是不是同一个镜像」正是要有人看一眼的事。

**二、本机上不该有本清单之外的镜像。** 未登记的镜像在重建时不会被带过去，
而依赖它的东西会悄悄失败。定期用下面这条对账，出现清单外的镜像就追一下来源，
要么登记要么删除：

```bash
sudo podman images --digests --format '{{.Repository}}:{{.Tag}} {{.Digest}}'
```

**三、跨墙传递用 skopeo + OCI 目录，不用 `podman save`。**
2026-10-08 实测：`podman save --format oci-archive` 之后 `podman load` **直接失败**——

```
oci-archive: Digest of source image's manifest would not match destination reference
```

原因是上游 tag 是多架构 **manifest list**，本清单记的 digest 是 list 的 digest；
而 `save` 只导出当前平台那一份 manifest，list 没了，于是归档内容算出的 digest
与归档里记着的引用名对不上。**这不是配置问题，是这条路径本身不保 digest。**

skopeo 做的是 manifest 的逐字节拷贝，`--all` 把整个 list 一起带走：

```bash
# 墙外：从仓库拷到介质上的 OCI 目录
skopeo copy --all \
  docker://quay.io/keycloak/keycloak@sha256:09a381c7... \
  oci:/media/oss911/images/keycloak:26.0

# 复验（离网可做，不需要仓库）：应等于本清单记的 digest
skopeo inspect --raw oci:/media/oss911/images/keycloak:26.0 | sha256sum

# 墙内：导入本机镜像库。导入时**不能**带 --all——
# containers-storage 存不下一组镜像，必须指定一个平台
skopeo copy --override-os linux --override-arch amd64 \
  oci:/media/oss911/images/keycloak:26.0 \
  containers-storage:quay.io/keycloak/keycloak:26.0
```

**为什么 `skopeo inspect --raw | sha256sum` 就是复验：** digest 的定义就是
manifest 自身的 SHA-256。所以这一条命令不需要联网、不需要仓库、不需要信任任何
中间环节，只看介质上那几个字节——这正是离网环境里唯一还成立的验证方式。

导入之后 `podman images --digests` 显示的仍是 list 的 digest（2026-10-08 实测确认），
与本清单一致，**不需要另记一个平台级的值**。

---

## ISO 的校验方式

`sha256sum` 算出来的值只能证明「这个文件没有在复制过程中损坏」，
**不能证明它就是 Canonical 发布的那个文件**——两者差一个签名。离网环境里拿不到签名就只能靠这一步，
所以必须在**还能联网的机器上**做完，并把结论记在这里。

```bash
# 在联网机器上，与 ISO 放在同一目录
curl -LO https://releases.ubuntu.com/24.04/SHA256SUMS
curl -LO https://releases.ubuntu.com/24.04/SHA256SUMS.gpg

# 1) 验签名：SHA256SUMS 确实由 Ubuntu CD 签名密钥签发
gpg --keyid-format long --keyserver hkps://keyserver.ubuntu.com \
    --recv-keys 0x843938DF228D22F7B3742BC0D94AA3F0EFE21092
gpg --verify SHA256SUMS.gpg SHA256SUMS

# 2) 再比对本地 ISO 的哈希
sha256sum -c SHA256SUMS 2>/dev/null | grep live-server
```

密钥指纹 `8439 38DF 228D 22F7 B374  2BC0 D94A A3F0 EFE2 1092`（Ubuntu CD Image Automatic Signing Key (2012)）
已记在本清单中，离网环境中以此为准。

顺序不能颠倒：先验签名再比哈希。反过来做等于用一个未经验证的清单去验文件。

**当前状态：已验证（2026-10-06）。**

- `gpg --verify` 结果 `Good signature`，签发时间 2026-09-15，
  主密钥指纹 `8439 38DF 228D 22F7 B374  2BC0 D94A A3F0 EFE2 1092`，与上述记录一致
- `sha256sum -c` 结果 `ubuntu-24.04.5-live-server-amd64.iso: OK`，
  与清单中记录的 `97f3d7ff…` 一致

关于那条 `WARNING: This key is not certified with a trusted signature`：
它说的不是签名无效，而是**本机的信任网中没有人为这把密钥背书**——
密钥是刚从 keyserver 取来的，本地没有给它签过信任。
判定依据因此落在**指纹比对**上：指纹与本清单中独立记录的值逐字相同，即可接受。
离网环境中没有 keyserver，这一步只能靠清单里的指纹，所以那一行必须留着。

输出里另外两行 `FAILED open or read` 是 SHA256SUMS 中列出的 24.04.3 与 24.04.4 的 ISO
在本地不存在，不是校验失败。只有列出的文件存在时才会被实际比对。

---

## PyPI 侧的取料与安装

Python 依赖不在装机时解析，分两步（DD-69）：

```bash
# 取料：需要联网，只在更新 wheelhouse 时做
ansible-playbook playbooks/30-python.yml -e ansible_connection=local -K -e wheelhouse_refresh=true

# 安装：不联网，pip --no-index --find-links 从 wheelhouse 读
ansible-playbook playbooks/30-python.yml -e ansible_connection=local -K
```

`wheelhouse_refresh` 默认为 **false**，这是刻意的。取料虽然不会重复下载已存在的
字节，但**仍会每次连 PyPI 重新解析依赖树**——若不加这个开关，剧本在真正离网的
机器上会卡在取料阶段跑不起来。开发机有网，会把这个问题盖住。

**取料用 `pip wheel`，不是 `pip download`。** 2026-10-08 实测：`pip download`
取下来的 190 个包里混着一个源码包 `dbt_core_experimental_parser-2.0.5.tar.gz`
（上游没发轮子）。源码包要在装机时现场编译，等于把编译器、`-dev` 头文件和一次
可能失败的构建带进生产网。`pip wheel` 在取料这台有网的机器上就把它构建成轮子，
装机侧因此只会遇到轮子。剧本在取料之后有一条断言守着这件事：

```bash
find /var/cache/build/wheelhouse -name '*.tar.gz' -o -name '*.zip'   # 应为空
```

同理，`build-essential` 与 `libpq-dev` 只为**取料侧**服务。生产机若由平台基线
交付且不含编译器，这两项可以不装——届时取料必须在另一台有网的同版本机器上完成。

离网重建时，把介质上的 `wheelhouse/` 整个目录（airflow、dbt、ingest 三个子目录）连同
`constraints-airflow-3.3.2-py312.txt` 放到 `/var/cache/build/wheelhouse/` 下，直接跑安装那一条。
dbt 与接入程序的 lock 在 `infra/` 里随介质交付，不放 wheelhouse（DD-83）。
wheelhouse 为空而本次又没取料时，剧本会断言失败并把这段话打出来，不会让 pip 抛
一句难读的 `no matching distribution found`。

读取这个目录需要 root：它是 `0750 root:root`。注意 `sudo sha256sum .../constraints-*.txt`
这种写法不行——通配符由调用者那个非 root 的 shell 展开，`sudo` 只作用于命令本身。
要让展开也发生在 root 下：`sudo bash -c 'sha256sum .../constraints-*.txt'`。

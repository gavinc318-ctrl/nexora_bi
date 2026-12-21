# 排障手册

边搭边写。**每解决一个问题就加一条**——当时觉得「这么明显下次肯定记得」的，
三个月后一定不记得，而离网环境里没有搜索引擎。

## 条目格式

每条四段，缺一不可：

- **现象** —— 看到的原话（报错原文、日志片段），不是你对它的概括。
  概括之后就搜不到了
- **原因** —— 真正的原因，不是「重启一下就好了」
- **处置** —— 可复制粘贴的命令
- **预防** —— 有没有写进剧本让它不再发生。**没有的话这条就没完**

---

## 磁盘

### 现象：`could not extend file ... No space left on device`

- **原因** —— pgdata 卷满。注意与 pgwal 卷满区分：后者报的是
  `could not write to log file` 一类，两者处置完全不同
- **处置** —— `df -h /var/lib/postgresql` 确认是哪个卷；
  `lvextend -L +20G /dev/vg0/pgdata && resize2fs /dev/vg0/pgdata`（用预留的 80G）
- **预防** —— 监控加卷水位告警；扩容后把新尺寸回填 `inventory/dev.yml`

---

（以下边搭边加）

## 重建与漂移

### 「这台机器上有什么是剧本没覆盖的？」

- **现象** —— 怀疑有人手敲过命令，或重建出来的机器与现有的不一致
- **原因** —— 手工操作未写进剧本
- **处置** ——
  ```bash
  zgrep -h 'Commandline: apt' /var/log/apt/history.log* | sort   # 所有手敲的 apt
  ansible-playbook playbooks/99-verify.yml                        # 与剧本的差异
  ```
  APT 的 history 会记下每一条手敲的安装命令，不用凭记忆。安装器自己跑的那些
  （`grub-pc`、`linux-generic`、`openssh-server`，以及 unminimize 的大批 `--reinstall`）
  可以忽略，要看的是 `apt install` 那几条
- **预防** —— 把发现的包加进 `inventory/dev.yml` 的 `base_packages`，重跑 00-base

---

## 系统

### 现象：`locale-gen: command not found`

- **原因** —— minimal 装机不含 `locales` 包
- **处置** —— `sudo apt install -y locales`
- **预防** —— 已在 `base_packages` 中

### 现象：改了 `/etc/ssh/sshd_config` 里的 PasswordAuthentication 但不生效

- **原因** —— Ubuntu 24.04 的 `sshd_config` 末尾有 `Include /etc/ssh/sshd_config.d/*.conf`，
  该目录里的设置覆盖主文件。主文件里那些是被注释掉的默认值，grep 出来会误导
- **处置** —— 写进 `/etc/ssh/sshd_config.d/60-hardening.conf`；
  用 `sudo sshd -T | grep passwordauthentication` 看**实际生效值**，不要 grep 配置文件
- **预防** —— 99-verify 用 `sshd -T` 断言

### 现象：重启后网络配置 / 主机名被改回去了

- **原因** —— 若虚机由云镜像创建，`cloud-init` 会在每次启动时按其数据源重写
  netplan 与 hostname
- **处置** —— 确认是否装有 cloud-init（`systemctl status cloud-init`）；
  确需固定配置时按 cloud-init 的方式声明，或按官方方式禁用它，不要只改 netplan
- **预防** —— 尚未处理。若这台机器是云镜像来的，需在 00-base 中显式处置

### 现象：`sar` 查不到历史数据

- **原因** —— `sysstat` 装了但默认不采集，`/etc/default/sysstat` 里 `ENABLED="false"`
- **处置** —— 见 00-base 的 sysstat 任务
- **预防** —— 已在 00-base 中，99-verify 会断言服务为 active

## Ansible

### 现象：某个 command 任务每次跑都是 changed

- **原因** —— `changed_when` 用「命令输出里有没有某个字符串」来判断，而猜错了字符串。
  本项目已经踩过一次：`locale-gen` 的 `changed_when` 写成
  `'up-to-date' not in stdout`，但 `locale-gen` 根本不输出这个词
  （它输出 `Generating locales... done`），条件恒为真
- **处置** —— 不要猜输出。改成**检查实际状态**：先用一个 `changed_when: false` 的
  只读命令取当前状态（`locale -a`、`timedatectl show -p Timezone --value`、
  `systemctl is-enabled`），再用 `when:` 决定要不要执行变更命令
- **预防** —— 每次改完剧本连跑两遍，第二遍 `changed=0` 才算过。
  这是 runbook/02 里那条「跑第三遍」的理由，不是手滑写重了

### 现象：时区看起来对，但换台机器就不对了

- **原因** —— 用 UTC 偏移判断时区。`+03` 是 Asia/Riyadh、Europe/Moscow、
  Asia/Baghdad、Africa/Nairobi 共用的偏移，比偏移会让设错时区的机器悄悄通过
- **处置** —— 比时区名：`timedatectl show -p Timezone --value`
- **预防** —— 已改入 00-base 与 99-verify

### 现象：`--check` 跑失败，断言里的值是空的

例如：`podman 存储在「」，不在 /var/lib/containers 卷上`——注意引号里是空的。

- **原因** —— `ansible.builtin.command` 在 `--check` 模式下**默认被跳过**
  （Ansible 无法判断一条任意命令有没有副作用，所以一律不执行）。
  跳过之后 `register` 的变量是空的，后面用它的断言就拿空串去比，必然失败。
  这不是环境的问题，是剧本的问题
- **处置** —— 给**只读**查询任务加 `check_mode: false`，让它在 check 模式下也真跑。
  只读命令这么做是安全的；会改变状态的命令**不要**加
- **额外一层** —— 若该查询依赖的东西在 check 模式下还不存在
  （例如 apt 在 check 模式没真装，`podman info` 必然失败），
  再加 `failed_when: false`，并给断言加 `when: not ansible_check_mode`
- **预防** —— 已在 00-base（3 处）、10-runtime（3 处）、99-verify（9 处）全部处理。
  **新增任何 command 任务时先问一句：它在 --check 下会怎样**

判断口诀：**只读 → `check_mode: false`；会改状态 → 什么都不加，让它在 check 下跳过。**

### 现象：剧本说网络已创建，`podman run --network internal` 却报 network not found

- **原因** —— rootful 与 rootless 是两套独立的 podman。剧本带 `become: true`，
  网络建在 root 那套（`/etc/containers/networks/`）；不加 sudo 敲 `podman`
  走的是 rootless 那套（`~/.local/share/containers`），两者互不相通。
  一个旁证：rootless 下 `podman run` 会**重新拉一遍镜像**——若是同一套存储，
  镜像早就在了
- **处置** —— `sudo podman network ls` 确认网络在 root 那套；
  本环境所有 podman 命令一律加 `sudo`
- **附带风险** —— rootless 的镜像存储在家目录，也就是**根卷**上，
  正是「镜像存储必须落独立卷」那条断言要防的情况。误用 rootless
  拉几个大镜像就能撑满根卷。清理：`podman rmi <镜像>`（不加 sudo，清的是 rootless 那套）
- **预防** —— 已写入 runbook/03 开头。新人上手先读那一段

### 现象：`Error: netavark: No such file or directory (os error 2)`

网络明明已创建（`sudo podman network ls` 看得到），起容器却报这个。

- **原因** —— **报错信息是误导性的**。缺的不是 netavark 自己，是 netavark 配置
  网桥时要调用的 `iptables`——Ubuntu Server minimal 装机不含 `iptables` 用户态包。
  netavark 找不到它，把错误原样往上抛，于是看起来像 netavark 不存在
- **确认** ——
  ```bash
  ls -l /usr/lib/podman/netavark    # 二进制在，说明不是 netavark 的问题
  which iptables                     # 无输出即确诊
  ```
- **处置** —— `sudo apt install -y iptables`，或重跑 10-runtime（已加入 container_packages）
- **预防** —— 已在 `container_packages` 中。这类**非正式依赖**（不在 Depends 里、
  但缺了就不工作）尤其要写进剧本与 MANIFEST：离网重建时没人会想到要导入 iptables

这是本项目第二次被 minimal 装机的缺包绊住（第一次是 `locales` 缺 `locale-gen`）。
规律是：**minimal 镜像缺的不是「工具」，是「别人默认你有」的东西**，
而报错往往指向调用方而不是缺失方。

### 现象：容器名被占用，但 `podman ps -a` 里没有它，`podman rm` 也删不掉

```
Error: creating container storage: the container name "t-int" is already in use by <id>
```

- **原因** —— 容器创建分两层：先在存储层占名建层，再登记进 podman 的容器数据库。
  若在两者之间失败（本项目实测：netavark 缺 iptables，网络配置那步报错），
  **名字被存储层占住但没进数据库**。于是 `podman ps -a` 看不到、`podman rm` 删不掉，
  而创建时的重名检查却查得到
- **处置** ——
  ```bash
  sudo podman rm --storage t-int        # 专清存储层残留
  sudo podman rm --storage <报错里的 ID>  # 名字也对不上时用 ID
  ```
- **预防** —— 起临时容器时带 `--replace`（注意是 `--replace`，不是 `-- replace`；
  多一个空格会让 podman 把后面的词当镜像名去拉）
- **顺带** —— `sudo podman ps -a` 看不到不等于不存在。存储层的实况用
  `sudo podman ps -a --storage` 查

### 现象：两个 podman 网段之间居然是通的

- **原因** —— podman 的桥接网段**默认不做网段间隔离**。两个网桥都在同一台宿主机上，
  宿主机会在它们之间路由。本项目实测：未加 `isolate=true` 时，
  dmz 的容器可直接 ping 通 internal 容器的 IP
- **为什么容易漏掉** —— 跨网段按**名字**访问会失败（`ping: bad address`），
  因为 aardvark-dns 按网段划分解析范围。这看起来像隔离生效了，
  但它只证明名字查不到，不证明包过不去。**必须按 IP 验证**
- **处置** —— 网段创建时加 `--opt isolate=true`；已建的要删掉重建
  （`podman network rm -f <名>` 会断开挂在其上的容器）
- **预防** —— 10-runtime 创建时已带该选项，并对已有网段断言 `isolate` 为真。
  runbook/03 的验证步骤以按 IP 的那条为准

这一条是本项目「断言通过 ≠ 功能正确」的最好例子：剧本能断言网段存在、
名字解析正常，但这些全对的情况下，安全边界仍然可以是零。
**凡是「隔离」「拒绝」「不可达」类的设计，验证时必须让它真的失败一次。**

### 现象：`--check` 跑 20-database.yml，在「建立 WAL 目录」报 `failed to look up user postgres`

- **原因** —— check 模式没有真的 `apt install postgresql-16`，
  而 `postgres` 这个系统用户是**装包时由 postgresql-common 的 postinst 建的**。
  包没装 → 用户不存在 → 下一步 `owner: postgres` 找不到人。
  同理不存在的还有 `/etc/postgresql/16/main/`、`postgresql@.service` 单元
- **不要逐个打补丁** —— 这已经是本项目 check 模式第三次绊人
  （前两次：`command` 任务被跳过导致断言读到空串；`locale -a` 查询同理）。
  本质是 **`--check` 无法模拟「装包 → 包建用户/目录/服务 → 下一步配置它们」这条链**。
  对一个「先装软件再配置软件」的剧本，check 模式**天生只能验到安装之前**
- **处置** —— 装包之后的任务整段放进
  ```yaml
  - name: 集群创建与配置
    when: not ansible_check_mode
    block:
  ```
  装包之前的任务（createcluster.conf、包列表）不加护栏，让 check 真正发挥作用
- **预防** —— 写剧本时先问一句：这个任务依赖的用户 / 路径 / 服务，
  是不是同一个 play 里前面某个包装出来的？是就必须加护栏。
  硬凑只会让人学会忽略 `--check` 的失败，那比没有 check 更糟
- **代价说明** —— 因此 20-database.yml 的 `--check` 只能告诉你
  「配置文件会写成什么、包列表对不对」，**不能告诉你集群能不能建起来**。
  集群是否正确，靠真实执行后 runbook/04 的人工核验（`\l` 三列 + ICU 排序实测）

### 现象：`下发 PostgreSQL 参数` 报 conf.d 不存在；补了目录后又发现 postgresql.conf 里没有 include_dir

- **根因（一个，不是两个）** —— 本剧本在装包前整份写了
  `/etc/postgresql-common/createcluster.conf`，只放了 `create_main_cluster = false`。
  发行版自带的同名文件里还有 `add_include_dir = 'conf.d'`，
  **整份覆盖等于把它一起抹掉**。于是 `pg_createcluster` 既不建 conf.d 目录，
  也不往 postgresql.conf 里写 `include_dir`
- **为什么不是装完就报错** —— 参数文件没地方放时才会暴露。
  更糟的分支是：目录被手工建出来、文件也写进去了，但 `include_dir` 仍然缺，
  于是参数**静默不生效**，`\l` 正常、服务正常、一切看起来对。
  与网段隔离那次同一性质
- **处置** ——
  1. createcluster.conf 补回 `add_include_dir = 'conf.d'`（对**将来**重建的集群有效）
  2. 剧本补 `建立 conf.d 目录` 与 `确保 postgresql.conf 引入 conf.d`（lineinfile，幂等），
     救**已经建好**的集群——集群一旦创建，改 createcluster.conf 不会回头生效
  3. 下发参数后 `flush_handlers` 重启，再 `SHOW shared_buffers` 断言实际值为 8GB，
     验的是「加载了」而不是「写成功了」
- **通用教训** —— **凡整份覆盖发行版自带的配置文件，必须先看原文件里还有什么仍然需要的项。**
  离网重建时这类坑没有网可查，只能靠这份记录
- **排查用** ——
  ```bash
  sudo -u postgres psql -tAc "SELECT setting, sourcefile FROM pg_settings WHERE name='shared_buffers'"
  ```
  `sourcefile` 指向哪个文件，哪个文件才是真正生效的

### 现象：`启用扩展` 每次都 changed，剧本永远不收敛到 changed=0

- **原因** —— `CREATE EXTENSION IF NOT EXISTS postgis` 即使**什么都没做**，
  也照样返回命令标签 `CREATE EXTENSION`（"没做"只体现在 stderr 的 NOTICE 里）。
  原来的 `changed_when: "'CREATE EXTENSION' in _ext.stdout"` 于是恒为真
- **处置** —— 改成先查后建：`SELECT extname FROM pg_extension` 取现状，
  再用 `when: item not in (...)` 决定是否执行
- **通用教训** —— **SQL 的命令标签只说明语句执行成功，不说明状态发生了变化。**
  凡 `IF NOT EXISTS` / `OR REPLACE` / `CREATE ... IF NOT EXISTS` 这类幂等语句，
  都不能靠输出判断 changed，只能先查现状。
  后面写 DDL 部署剧本时会大量遇到这个问题
- **为什么要在意** —— 一个永远 changed 的任务会让「第二遍 changed=0」这条
  验收标准失效，而那是离网重建时判断"环境是否已就位"的主要手段

### 现象：`断言 HAProxy 这一跳可用` 失败，但手工按提示查下来一切正常

- **原因** —— 不是环境的问题，是**检查写错了**。原来那一步用的是
  `psql -h 127.0.0.1 -p 5000 -d oss911`，而 psql 走 TCP 要过 `pg_hba` 的身份认证；
  以 `postgres` 身份走 TCP 会被要求口令（`local` 才是 peer），于是认证失败，
  被断言读成「链路不通」。HAProxy 的统计页当时显示 `pg_local` 为
  `L7OK / Layer7 check passed`、累计 3 个会话——链路一直是通的
- **处置** —— 这一步改用 `pg_isready -h 127.0.0.1 -p 5000`。它只需要服务端回应握手，
  不过认证，验的恰好就是「HAProxy 这一跳能不能把 TCP 送到库」。
  端到端带认证的查询留给 pgBouncer 那一步，用已知口令的池用户去连
- **通用教训** —— **一个会因为「它声称要测的事情之外的原因」而失败的检查，
  比没有检查更费时间。** 写断言时要问：这条命令除了我想验的那件事，
  还依赖什么？依赖越多，失败时的指向越模糊
- **第二条** —— 断言失败时要把**真实错误**带出来，而不是替人猜原因。
  原来的 `fail_msg` 直接给了三条排查建议，其中还有一条指向
  `/var/log/haproxy.log`——那个文件在本机根本不存在（HAProxy 日志进 journal）。
  现在改为先回显 `stdout` / `stderr` / `rc`，再给排查顺序，并把日志入口改成
  `journalctl -u haproxy -n 50`

### 现象：21-connection 重跑时池模式断言失败，首次运行却是好的

- **原因** —— 池用户的口令只在**首次创建角色时**生成。重跑时角色已存在，
  `_pgb_password` 未定义，于是校验用的 psql 拿着空口令去连，失败
- **处置** —— 重跑时从 `/etc/pgbouncer/userlist.txt` 读回口令再校验
- **规律** —— 「只在创建时生成一次」的东西（口令、密钥、token），
  凡后续步骤还要用它，就必须有一条「已存在时取回」的路径，否则剧本只有首次可用。
  这和幂等性是两件事：剧本可以幂等，但校验步骤拿不到凭据照样会红

### 现象：容器连宿主机 PostgreSQL 报 `Connection refused`，而 `SHOW listen_addresses` 看着是对的

```
Datasource '<default>': Connection to 10.89.10.1:5432 refused.
```
```
$ sudo ss -lntp | grep 5432
LISTEN 127.0.0.1:5432                      ← 只有这一个
$ psql -tAc "select setting, pending_restart from pg_settings where name='listen_addresses'"
localhost,10.89.10.1|f                      ← 设置是对的，且不待重启
```

- **先读错误类型** —— `Connection refused` 表示包**到达了**对端并被 RST：
  那个地址上没有程序在监听。网段隔离或防火墙 DROP 会表现为**超时**，不是 refused；
  `pg_hba` 拒绝会报 `no pg_hba.conf entry for host`。
  三者的现象不同，先分清再查，能省掉大半时间
- **原因** —— PostgreSQL 对**绑不上的监听地址是跳过并继续**的，只有一个地址都绑不上
  才拒绝启动。日志里会有一行 `could not create listen socket for "10.89.10.1"`，
  但服务照常 running，`pg_settings` 也照常显示配置值——
  **配置「已加载」与地址「已绑上」是两回事**
- **为什么绑不上** —— podman 的网桥只在**有容器挂着时**才存在，
  而 systemd 启动 postgresql 一定早于容器。重启 PG 的那一刻网桥不在，地址就不在。
  这个问题每次开机都会重现，调启动顺序救不了——容器要等 PG，PG 又要等网桥
- **处置** —— 不让容器直连 PostgreSQL，改走宿主机的 pgBouncer（DD-67 的拓扑本来
  就是「应用 → pgBouncer → HAProxy → 库」，Keycloak 也是应用，不该有例外）。
  pgBouncer 监听 `0.0.0.0`，没有这个顺序依赖。PG 随之退回只监听 localhost，
  暴露面也小一分
- **通用教训** —— **一个「监听地址」只有在那个地址存在的时候才绑得上，
  而地址的生命周期可能比服务短。** 凡是把服务绑在动态创建的接口上，
  都要问一句：这个接口在服务启动时在不在？

### 现象：`ss -lntp` 里只有 6432，没有 6433，容器连 6433 报 Connection refused

- **原因** —— 设计写错了，不是没就绪。**pgBouncer 一个实例只有一个 `listen_port`。**
  「两个池」不是两个端口，而是 `[databases]` 段里的两条库名，都在同一个端口上，
  **由客户端连哪个库名决定用哪种池模式**：
  ```
  oss911      → transaction      （2026-10-27 起：oss911 → session、oss911_txn → transaction，DD-93、第 33 条）
  oss911_etl  → session
  keycloak    → session
  ```
  连接串里换的是 `dbname`，不是端口
- **处置** —— 统一为单端口 6432，Keycloak 的 JDBC URL 指向 `…:6432/keycloak`
- **要两个端口怎么办** —— 起两个 pgBouncer 实例，两份配置、两个 systemd 单元。
  本项目没有这个必要：按库名区分已经够用，而多一个常驻进程就多一处要监控、
  要轮换口令、要在离网清单里登记的东西
- **怎么早点发现** —— `ss -lntp` 列出的端口与设计文档对不上时，先怀疑设计。
  本项目里 SeaweedFS 与 Prometheus 的端口都在，唯独少了一个「应该有」的端口，
  这种「少一个」比「全都没有」更能说明是配置理解错了，而不是服务没起来

### 现象：经 pgBouncer 连库报 `FATAL: SASL authentication failed`

- **原因** —— `pgbouncer.ini` 里缺 `auth_query`。pgBouncer 只认 `userlist.txt` 中的用户，
  而那里只有 `pgbouncer` 自己；其余用户（keycloak、业务用户、dbt 用户）都要靠
  `auth_query` 现查 `pg_shadow` 才能认证。函数建了、授权了，但配置文件里没引用它，
  等于没建
- **处置** —— `pgbouncer.ini` 的 `[pgbouncer]` 段补三项：
  ```
  auth_user   = pgbouncer
  auth_query  = SELECT * FROM public.pgbouncer_get_auth($1)
  auth_dbname = oss911
  ```
  `auth_dbname` 不配的话，auth_query 会在**客户端要连的那个库**里执行，
  于是函数要在每个库里各建一份；指定之后只在一个库里执行，函数也只需建一处
- **为什么拖了一轮才发现** —— 原来的验证用 `pgbouncer` 用户执行 `SHOW DATABASES`，
  而它是 userlist 里唯一的用户，**走的恰好是绕过 auth_query 的那条路径**。
  验证用了一条不经过待验机制的路径，所以机制整个缺失也照样通过
- **通用教训** —— **用于验证的身份不能是被验机制的例外。** 现在改成临时建一个
  只在库里存在、不在 userlist 中的用户去连一次，验完即删

### 现象：任务失败，但输出是 `censored: ... no_log: true`

```
fatal: [dev01]: FAILED! => changed=false
  censored: 'the output has been hidden due to the fact that ''no_log: true'' was specified'
```

- **原因** —— 剧本在该任务上加了 `no_log: true`。它挡住了口令，也挡住了错误信息
- **这是剧本的设计问题，不是操作问题。** `no_log` 的用处是「本不该出现在日志里的东西」，
  不是「失败时必须读到的东西」。加在**携带凭据的任务**上是对的；
  加在**失败时需要排查的任务**上，等于把排障通道关掉
- **正确的做法** —— 让命令本身不含凭据，再对输出做掩码：
  ```yaml
  - name: 初始化元数据库
    ansible.builtin.shell:
      cmd: |
        set -a; . /etc/oss911/airflow.env; set +a      # 从 0600 的文件现读
        .../airflow db migrate 2>&1 |
          sed -E 's#(postgresql[^ ]*://[^:]+:)[^@]+@#\1***@#g'
    failed_when: false
  ```
  口令不进命令行、不进 Ansible 的环境变量，于是不需要 `no_log`，
  失败时能看到真实错误，而连接串里的口令已被掩码
- **临时绕过** —— 急着看原因时可以手工复现那一条命令：
  ```bash
  sudo -u airflow bash -c 'set -a; . /etc/oss911/airflow.env; set +a; \
    /opt/oss911/venv-airflow/bin/airflow db migrate'
  ```

### 现象：以服务账号执行 venv 里的二进制报 `Permission denied`

```
$ sudo -u airflow /opt/oss911/venv-airflow/bin/airflow db migrate
bash: /opt/oss911/venv-airflow/bin/airflow: Permission denied
```

- **原因** —— 不是程序的问题，是**目录权限**。`/opt/oss911` 建成了 `0750 root:root`，
  `airflow` 用户不在 root 组，连进不去这个目录
- **处置** —— `venv_root` 改 `0755`。**权限按「谁要用」给，不按「越紧越好」给**：
  venv 里没有秘密（口令都在 `/etc/oss911` 下，0600），把它锁成 0750 换不来安全，
  只换来一个看起来像程序损坏的故障
- **定位手法** —— `namei -l <完整路径>` 一行行列出路径上每一级的权限，
  比逐级 `ls -ld` 快得多：
  ```bash
  namei -l /opt/oss911/venv-airflow/bin/airflow
  ```
- **为什么拖到 db migrate 才暴露** —— 之前的版本检查是以 **root** 跑的，
  而 root 进得去任何目录。**用于验证的身份不是实际使用的身份**，
  于是这条路径从来没被真正验过。现在改为以 `airflow` 身份验一次——
  这和 auth_query 那次（用 userlist 里唯一的用户去验 auth_query）是同一类错误，
  本项目已出现两次，值得当成一条检查清单：
  **写验证时先问——我用的身份、路径、网络位置，和真正使用它的那一方一样吗？**

### 现象：`sudo sha256sum /某个只有 root 能读的目录/*.txt` 报 `No such file or directory`，但 `sudo ls` 能列出那个文件

```
$ sudo sha256sum /var/cache/build/wheelhouse/constraints-*.txt
sha256sum: '/var/cache/build/wheelhouse/constraints-*.txt': No such file or directory
$ sudo ls /var/cache/build/wheelhouse/
airflow  constraints-airflow-3.3.2-py312.txt  dbt  dbt-requirements.lock
```

- **原因** —— **通配符是调用者的 shell 展开的，`sudo` 只提权它后面那个命令**。
  wheelhouse 是 `0750 root:root`，非 root 的 shell 读不进去，glob 匹配不到任何文件；
  按 shell 的惯例，匹配不到时把模式**原样**传下去，于是 `sha256sum` 真的去找了一个
  名叫 `constraints-*.txt` 的文件。`sudo ls` 能成功是因为那条命令里没有通配符，
  目录是由 root 的 `ls` 自己读的
- **处置** —— 让展开也发生在 root 的 shell 里：
  ```bash
  sudo bash -c 'sha256sum /var/cache/build/wheelhouse/constraints-*.txt'
  ```
- **同一个坑的其它形态** —— 重定向符也一样由调用者的 shell 处理：
  `sudo echo x > /root/f` 会以**你**的身份去写 `/root/f` 而失败，
  要写成 `sudo bash -c 'echo x > /root/f'`。管道同理——`sudo cat a | grep b` 里
  只有 `cat` 是 root。`rsync`、`scp` 也是以你的身份读源文件，
  取 root-only 目录里的东西要先 `sudo cat ... | tee ~/文件名` 落到自己家目录
- **归类** —— 这是本项目第三次踩同一个家族的问题：
  **执行某个动作的身份，和该动作所要求的身份，不是同一回事。**
  前两次是 auth_query（用 userlist 里唯一免验的用户去验 auth_query）
  与 venv 权限（以 root 验一条只有 airflow 会走的路径）。
  这次换了个外壳——命令行的一部分由谁来求值——但本质相同

### 现象：剧本在开发机上一路通过，却在离网机器上跑不起来

- **原因** —— `30-python.yml` 的取料阶段用 `pip download`。重复执行**不会**重新下载
  字节（已存在的文件只打印 `File was already downloaded`，`changed_when` 盯的是
  `Saved`，所以第二遍确实 `changed=0`），但 pip **仍会每次连 PyPI 重新解析依赖树**。
  离网时这一步直接失败
- **处置** —— 取料由 `wheelhouse_refresh` 控制，默认 false；仅在显式打开或 wheelhouse
  为空时执行。安装阶段 `--no-index --find-links`，完全不联网。细节见
  `artifacts/MANIFEST.md` 的「PyPI 侧的取料与安装」
- **预防** —— **`changed=0` 不等于幂等。** 「跑两遍、第二遍 changed=0」这条纪律
  检查的是*有没有重复改动*，检查不出*这一步在目标环境里能不能执行*。
  开发机有网，把这个缺陷整整盖住了一个阶段。凡是为离网环境写的剧本，
  都要再问一遍：**它依赖的外部可达性，在目标环境里存在吗？**
  这类问题在开发环境里永远验不到——和 DD-68 漏掉传输加密是同一个成因
  （开发机三者同机、回环不出网卡，所以 TLS 这一项在开发环境里不可能暴露）

### 现象：`podman save` 之后 `podman load` 报 `Digest of source image's manifest would not match destination reference`

```
$ podman save --format oci-archive -o kc.tar quay.io/keycloak/keycloak@sha256:09a381c7...
Writing manifest to image destination           # 保存是成功的
$ podman --root /var/tmp/altstore load -i kc.tar
Error: payload does not match any of the supported image formats:
 * oci-archive: Digest of source image's manifest would not match destination reference
```

- **原因** —— 上游 tag 是**多架构 manifest list**，我们记录的 digest 是 list 的 digest。
  `podman save` 只导出当前平台那一份 manifest，list 丢了；归档内容算出的 digest
  与归档里记着的引用名对不上，`load` 于是拒绝。**不是配置问题，是 `save/load`
  这条路径本身不保 digest**
- **处置** —— 改用 `skopeo copy --all` 到 OCI 目录（逐字节拷贝 manifest，list 一起带走）。
  导入时**不能**带 `--all`——`containers-storage` 存不下一组镜像，要用
  `--override-os linux --override-arch amd64` 指定一个平台。完整命令见
  `artifacts/MANIFEST.md`「容器镜像的三条纪律」第三条
- **顺带学到的** —— `skopeo inspect --raw <OCI 目录> | sha256sum` 就是 digest 的复验：
  digest 的定义即 manifest 自身的 SHA-256，所以这条命令**离网可做、不需要仓库**。
  这是跨墙交付里唯一还成立的验证方式
- **为什么值得现在验** —— 如果按原计划把 `podman save` 写进交付规程，
  这个问题会在现场才暴露，而那时已经没有网可以重拉镜像了。
  **交付路径上的每一个工具，都要在还有退路的时候实际跑一遍。**

### 现象：wheelhouse 里混着 `.tar.gz`，装机时却要编译

```
$ find /var/cache/build/wheelhouse -name '*.tar.gz'
dbt/dbt_core_experimental_parser-2.0.5.tar.gz
```

- **原因** —— `pip download` 对只发源码包的上游（这个包 PyPI 上没有轮子）会把
  `.tar.gz` 原样存下。190 个包里就这一个漏网
- **处置** —— 取料改用 `pip wheel`：它在取料那台有网的机器上把源码包构建成 `.whl`。
  并加一条断言「wheelhouse 中不许有源码包」，让这件事由剧本保证而不是靠人记得查
- **改完第一次跑仍然失败,因为取料是增量的** —— `pip wheel` 把轮子建出来了,
  但上一轮 `pip download` 留下的那个 `.tar.gz` 还躺在同一个目录里,没有谁去删它。
  **换一种取料方式时要记得:新方式不会清理旧方式的产物。** 现在取料之后有一步
  专门清掉遗留的源码包,且只在取料时清——离网从介质安装时一个文件都不该删,
  那种情况下断言失败就该让它失败,因为问题在介质,不在本机
- **为什么不逐个核对「删掉的源码包是否都有对应轮子」** —— 真正的兜底在安装一段:
  `--no-index` 的 pip 装不到就当场失败,不会默默上网取来。那个失败比在清理处
  做包名匹配更可靠(包名归一化规则很绕),也更好读
- **为什么重要** —— 源码包意味着装机时要有编译器与各种 `-dev` 头文件，
  也就是**把构建能力搬进了生产网**；而且构建失败时现场排查极难。
  通用原则：**凡能在墙外完成的构建，就不要把构建能力带进墙内**——
  带进去的每一样东西都是八年的维护义务
- **同一原则的另一处应用** —— 门户前端的 Node / TypeScript 工具链是构建期依赖，
  只带编译产物 `dist/` 进墙，整条 npm 供给链因此不进生产网

### 现象：Ansible 任务的 `when:` 写在注释块之后，静默挂到了上一个任务上

- **原因** —— YAML 的注释不占结构。写成下面这样时，`when:` 并没有开启一个新任务，
  它仍属于**上一个**任务的映射：
  ```yaml
  - name: 甲
    ansible.builtin.command: ...
    register: _x

  # 这里是一段说明……
    when: _do_fetch | bool      # ← 挂在「甲」上，不是下面那个任务
  ```
  `yaml.safe_load` 不会报错，`--syntax-check` 也过，所以它能一直活着
- **本项目的实际后果** —— 30-python 里出现过两处：一处恰好挂对了目标，
  另一处把「断言离线安装的前提已具备」变成了只在取料时才执行，
  也就是**这条断言永远不会在它该生效的那种情况下运行**
- **定位手法** —— 不要靠读缩进，让解析器自己说。这段脚本把每个任务的 `when`
  打印出来，一眼就能看出谁身上挂了不该有的条件：
  ```bash
  python3 - <<'PY'
  import yaml
  for play in yaml.safe_load(open('playbooks/30-python.yml')):
      def walk(ts, d=0):
          for t in ts or []:
              if 'block' in t:
                  print("  "*d + "[block] when=%s" % t.get('when')); walk(t['block'], d+1)
              else:
                  print("  "*d + "%-40s when=%s" % (str(t.get('name'))[:40], t.get('when')))
      walk(play.get('tasks'))
  PY
  ```
- **预防** —— 条件写在任务的 `name` 之后、紧挨着它；说明文字放在任务**之前**，
  不要夹在任务的键之间。**凡是「语法正确但语义错位」的东西，都要用解析器复核，
  不能用肉眼复核。**

### 现象：inventory 里钉了镜像 digest，实际运行的容器却不是按它拉的

- **发现经过** —— 2026-10-13 执行轮换前的「应为 changed=0」那一遍，22-containers 却改写了
  三个 Quadlet 单元并重启了三个组件。剧本、模板、inventory 逐项比对都无差异，旧内容已被
  覆盖，从仓库推不出原因。最后从 podman 的 journal 查到：10-07 以来容器一直按 **tag**
  建（`keycloak:26.0` 763 次——早期崩溃循环反复重建；另两个各 4 次），按 digest 建的只有
  10-13 这一次：
  ```bash
  sudo journalctl -t podman --since 2026-10-07 --no-pager | grep -E "container create" \
    | grep -oE "image=[^,)]+" | sort | uniq -c
  ```
- **原因** —— 10-07「三个镜像 digest 钉死并登记」把 digest 填进了 inventory 与 MANIFEST，
  **此后没有重跑 22**。磁盘上的单元仍是 tag 写法。这六天里 MANIFEST 登记的 digest 与实际
  运行的镜像之间没有任何对应关系，而没有任何东西报错
- **教训，两句** ——
  - **改了 inventory，就要重跑用到它的剧本，而且那一遍应该看到 changed**
  - **改了值之后重跑却是 `changed=0`，说明这个值根本没被任何任务用上**——这本身就是要查
    的信号，不是「一切正常」
- **同类（「只在纸面上钉死」）** —— 同一天发现的另两处同属此类，已按 DD-83 修正：
  dbt 的 lock 仓库一份、wheelhouse 一份，安装读的是 wheelhouse 那份，仓库那份没有任何环节
  使用；Airflow constraints 的 SHA-256 记在 MANIFEST，剧本只打印、从不比对。
  **钉死一个值，必须有一个环节在它不符时失败**；没有这个环节，钉死只是一句话
- **预防** —— 预期 `changed=0` 的那一遍一律加 `--diff`：万一真有变化，差异当场留在输出里，
  不必事后去 journal 里考古（旧内容一旦被覆盖就无从查起）。写口令的任务都是 `no_log`，
  `--diff` 不会把口令打出来

### 现象：剧本停在 `RUNNING HANDLER [restart pgbouncer]` 一分半不动，之后自己继续

- **原因** —— 发行版的 pgbouncer.service 以 `KillSignal=SIGINT` 停止，这是 pgBouncer 的
  「安全关闭」：**等所有客户端主动断开**才退出。Airflow 与 Keycloak 走会话池，连接从不主动
  断开，于是一直等到 `TimeoutStopSec`（90 秒）被 systemd 以 SIGKILL 杀掉再拉起。journal 里是
  `State 'stop-sigterm' timed out. Killing.`。2026-10-13 轮换 pgbouncer 口令时遇到
- **处置** —— 不需要处置，等它过去即可；数据库不受影响，客户端自动重连
- **预防** —— 改 `userlist.txt`（口令）只需 **reload**（SIGHUP），pgBouncer 重读 auth_file，已建立
  的连接一条不断。21-connection 已改为 userlist 变化走 reload；只有 pgbouncer.ini 里须重启才生效
  的设置（如监听地址与端口）变化才 restart，那时等 90 秒是预期内的

### 现象：剧本停在第一个要 root 的任务上不动（如 30-python 的 `TASK [Install build dependencies]`），不报错

- **原因** —— **提权口令输错了**。以本地连接（`-e ansible_connection=local`）运行时，`-K` 收到的口令错误，
  sudo 回一句「Sorry, try again」后第二次要口令、在标准输入上等；Ansible 只送一次、也没认出这是重新要口令，
  双方互相等，**不报错、不超时**。另开终端 `ps aux | grep -E '[s]udo|[A]nsiballZ'` 可见：只有 `sudo` 进程，
  下面没有以 root 运行的 `AnsiballZ_*.py`——任务本身还没开始。2026-10-24 重跑 30-python 时遇到，随后用
  `sudo -k` 加故意输错复现。注意 `-K` 的提示本身不校验口令，输什么都先收下
- **处置** —— Ctrl+C 中断（任务尚未开始，中断是安全的），先 `sudo -v` 确认口令，再重跑剧本
- **预防** —— 每次跑剧本之前，在同一个终端里先：

  ```bash
  sudo -v
  ```

  口令错了当场看得见；之后 15 分钟内本终端的 sudo 不再要口令，剧本里的提权直接通过。**副作用要知道**：这 15 分钟
  里 `-K` 输错输对都能跑通，所以「剧本跑通了」不证明输进 `-K` 的口令是对的。没能写进剧本：卡住发生在 Ansible
  取得 root 之前，剧本里的任何检查都还没机会运行

### 现象：DAG 任务每次都失败，任务日志只有一行 `::group::Pre Execute`；scheduler 日志里是 `Server error detail: {'error': 'Unable to find matching target resource method'}`

- **原因** —— Airflow 3 的任务进程运行时要向执行 API（`[core] execution_api_server_url`）汇报，默认地址是
  `http://localhost:8080/execution/`。开发机的 8080 是 **Keycloak**，Airflow 的 API server 当初为此改到了 8081
  （inventory `airflow_api_port`），**但汇报地址没有跟着改**。任务一汇报就打到 Keycloak 上，回的那句就是 Keycloak
  （RESTEasy）找不到路径时的报错，任务进程随即被判失败，日志里留不下原因。接入程序一次都没被调到，`meta.run_log`
  没有新行。第 7 步只验证了组件能启动、能连元数据库，「任务真正执行」这条路径直到第一个 DAG 才走到。2026-10-24 遇到
- **处置** —— 30-python 在 `airflow.env` 里写入 `AIRFLOW__CORE__EXECUTION_API_SERVER_URL=http://127.0.0.1:<airflow_api_port>/execution/`
  并重启四个组件；手工核对：

  ```bash
  curl -s http://127.0.0.1:8081/execution/health     # {"status":"healthy"}
  curl -s http://127.0.0.1:8080/execution/health     # Keycloak 的报错——汇报若打到这里就会出事
  ```

- **预防** —— 30-python 启动 Airflow 后断言该地址回的是执行 API 的 `{"status":"healthy"}`，不只是「有东西应答」——
  Keycloak 也会应答。**改一个端口时，要把所有指向它的地方一起找出来**：这是 CLAUDE.md 第 5 节第四类错误（换了做法，
  旧做法的依赖不会自己消失）

### 现象：`airflow.env` 里加的设置对 Airflow 服务生效，在命令行（`af …`、剧本里的 `set -a; . airflow.env`）却不生效

- **原因** —— 同一个 env 文件有**两种读者**：systemd 的 `EnvironmentFile` 把等号后整行当值；shell 的 `. 文件` 按 shell
  语法解析，**值里的空格会把它截断**。2026-10-24 加的 `PYTHONWARNINGS=ignore:Could not import graphviz:UserWarning`
  对服务有效，在 shell 里却只赋了 `ignore:Could`，再把 `not` 当命令执行（`not: command not found`，被 `2>/dev/null`
  吞掉），graphviz 警告照打。当时只用「直接设环境变量」验证过过滤条件，没有经过「`. 文件`」这一步——又一次验证路径与
  真实使用路径不同（CLAUDE.md 第 5 节第二条）
- **处置** —— 值加双引号：`PYTHONWARNINGS="ignore:Could not import graphviz:UserWarning"`。systemd 与 shell 都会去掉引号
- **预防** —— 凡是被 systemd 与 shell 两边读的 env 文件，**含空格的值一律加双引号**；验证时两种读法各试一次：

  ```bash
  bash -c 'set -a; . /etc/oss911/airflow.env; set +a; printenv PYTHONWARNINGS'
  sudo systemctl show airflow-scheduler -p Environment | tr ' ' '\n' | grep -c PYTHONWARNINGS   # 只数，不打印口令
  ```

### 现象：dbt 报 `cross-database references are not implemented: "oss911_etl.staging.stg_icp_cdr_voice"`

- **原因** —— dbt 连的是 pgBouncer 会话池的**别名** `oss911_etl`，进了 PostgreSQL 是 `oss911` 库。dbt-postgres 把每个表写成
  「库名.schema.表名」，库名取 profile 的 `dbname`；PostgreSQL 见到与当前库不同的库名，当作跨库引用拒绝。dbt 内部绕不过去：
  它还校验每个表的库名必须等于 `dbname`，改写库名会被 dbt 自己拒绝。开发机最初在临时库上直连真实库名测试、没经过别名，
  所以没测出来；2026-10-27 真机首次构建时出现，随后在开发机起本地 pgBouncer 原样复现
- **处置** —— 会话池改名为真实库名 `oss911`，事务池改名 `oss911_txn`（DD-93）；dbt profile 与 `ingest.conf` 都连 `oss911`。
  21 / 30 / 40 重跑，pgBouncer 重启一次
- **预防** —— 一、**测试的连接路径必须与真实部署一致**：dbt 的测试经 pgBouncer、用部署的库名连接（CLAUDE.md 第 5 节第二条已加
  这个实例）。二、pgBouncer 以 HBA 拒绝「池 × 用户」错配，连错池在第一次连接时就 `login rejected`；40-schema 以 ingest、dbt 的
  身份各连一次事务池，断言被拒。三、服务层的 SQL 不写三段式名字；Superset 的 `allow_multi_catalog` 保持 false（DD-93 核查注）

### 现象：50-dags 的 `Parse the DAGs into the metadata database now` 失败，`duplicate key value violates unique constraint "dag_pkey"`，`Key (dag_id)=(某个新 DAG) already exists`

- **原因** —— 剧本把 DAG 文件拷进 `/var/lib/airflow/dags` 后立即执行 `airflow dags reserialize`；常驻的 dag-processor 也看见了新文件。
  文件里有**新的 DAG id** 时，两边几乎同时往元数据库插这个 DAG 的行，后到的一方撞主键。只在新增 DAG 的那一次出现
  （2026-11-16 新增 `maintenance_checks` 时）。DAG 本身没问题：赢的那一方已经把它写进去了
- **处置** —— 重跑 50。第二遍行已存在，reserialize 只做更新
- **预防** —— 该任务失败自动重试两次（间隔 5 秒），同一情况第一次重试就过

### 现象：`resweep_icp_cdr_voice` 每天都失败，日志是 `POST /cmsgateway/resource/userauth/auth: [Errno 111] Connection refused`

- **原因** —— 回扫在每天 02:00（源端时区）运行，那时假 ICP 接口没开：它在某个终端里手工启动，终端关了或机器重启就停了。
  白天的增量不受影响（开着假接口时从上次的位置接着取），所以只有回扫一天天失败（2026-11-02 至 11-16 发现）
- **处置** —— 假接口开着时，把失败的回扫清掉重跑，它们按日期依次排队，每次几秒：

  ```bash
  sudo -u airflow bash -c "set -a; . /etc/oss911/airflow.env; set +a; /opt/oss911/venv-airflow/bin/airflow tasks clear resweep_icp_cdr_voice -s <第一个失败的日期> -e <今天> --only-failed -y"
  ```

  mart 的封账靠回扫判断（runbook 17），回扫补齐之前封账停在第一个没回扫的日子；补跑成功后的下一次 nightly 自动补上
- **预防** —— 开发机上假接口须常驻：`sudo test/fake_icp/install-service.sh` 装成服务 `oss911-fake-icp`（2026-12-21，此前
  又停过 18 天无人发现）；生产没有这个问题，真实 ICP 一直在
- **2026-12-21 起（DD-103，runbook 29）不再需要上面的 `tasks clear`**：回扫每晚补齐所有欠着的源端日（每晚至多 7 日），假接口
  恢复后的第一个夜里自动补上。一晚补不完或某一天连续两晚失败，`OSS911ResweepMissing` / `OSS911ResweepFailing` 告警；
  想不等到夜里：`af dags trigger resweep_icp_cdr_voice`

### 现象：nightly 只封账到某一天就不往后封了，回扫那几天都是 `success`

- **原因** —— 某天的回扫有一个批次一直没被 `fact_call_leg` 登记。回扫会把整天重抓一遍，绝大多数行和 raw 里已有的完全相同，
  入库时去重不写；某个批次（常见是最后 15 分钟那批）如果全是重复行，它 `row_count > 0` 而 `rows_written = 0`，raw 里一行也没有。
  2026-11-16 之前 staging 只把 `row_count = 0` 的批次当空批次登记，这种批次就永远不登记，它那天也就永远不算「回扫已进 core」，
  而封账不跳天（runbook 17），后面的日子全停住（真机停在 10-29 之前）。已修：staging 与 fact_call_leg 都按 `rows_written = 0` 登记
- **查** —— 回扫批次里没进 core 的：

  ```bash
  sudo -u postgres psql -d oss911 -P pager=off -c "
  SELECT b.run_id, b.batch_seq, b.window_from, b.window_to, b.row_count, b.rows_written, q.state AS quarantine
    FROM meta.ingest_batch b
    LEFT JOIN meta.quarantine_batch q ON q.run_id = b.run_id AND q.batch_seq = b.batch_seq
   WHERE b.source_id = 'icp_cdr_voice' AND b.mode = 'resweep'
     AND NOT EXISTS (SELECT 1 FROM meta.staging_batch_state s WHERE s.model = 'fact_call_leg'
                      AND s.run_id = b.run_id AND s.batch_seq = b.batch_seq)"
  ```

  `rows_written = 0`：部署修复后下一次构建自动登记，下一次 nightly 接着封。`quarantine = pending`：批次在隔离里等人处理（M-03），
  这一天按设计不封，放行或丢弃之后才往后走
- **预防** —— `maintenance_checks` 每晚跑 `batches_reach_core`：满一天还没进 `fact_call_leg` 的批次（隔离待定的除外）列出来，测试 FAIL

## 门户

### 现象：62-portal 最后 `http://127.0.0.1:8000/ answered 503`；`journalctl -u oss911-portal` 是 `ConfigError: /opt/oss911/portal/current has no index.html`，而 `sudo ls` 看得见 index.html

- **原因** —— 发布目录本身是 `drw-r--r--`（0644，目录没有 x），门户进程以无特权用户（DynamicUser）运行，进不去，
  `isfile` 返回假。来自剧本里的 `copy`：`remote_src` 拷整个目录时，`mode: "0644"` 也施加到**目标目录自身**，
  `directory_mode` 只管子目录。2026-11-29 首次真机运行时遇到；单元测试以开发者本人身份读临时目录，测不出来——
  CLAUDE.md 第 5 节第二条：验证用的身份要和真正使用它的一方一样
- **处置** —— 现已修好：重跑 62。若遇到 systemd 已因连续失败拒绝再启动（`Start request repeated too quickly`），先

  ```bash
  sudo systemctl reset-failed oss911-portal
  ```

- **预防** —— 62 改用符号权限 `u=rwX,go=rX`（X 只给目录加执行位），并在构建块之外每次按此递归修正发布目录。
  同类做法：给目录树设权限时不用数字模式

### 现象：阿语界面里 Ant Design 组件的文字（分页、日期选择器）是英文或不对，日期选择器的周从周六开始，改了语言包也不生效

- **原因** —— `import arEG from 'antd/locale/ar_EG'` 取到的是 CommonJS 版，经打包器后默认导出外面多包了一层 `default`，
  传给 `ConfigProvider` 的对象里没有 `DatePicker` 等键，Ant Design 不报错、静默回落到英文默认值；
  在这个对象上做的覆盖（星期短名等）自然也全部无效。2026-11-29 第 ③ 块开发时，在浏览器里把对象挂到 window 上才看出来
- **处置** —— 改从 ES 模块路径引入：`antd/es/locale/ar_EG`、`antd/es/locale/en_US`（`src/portal/src/app/i18n.ts`）
- **预防** —— i18n.ts 里注明了原因；端到端测试（第 ④ 块）核对阿语日期选择器的周起始日与星期名，语言包失效会在那里暴露

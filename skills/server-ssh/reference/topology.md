# yuan 服务器拓扑（明细参考）

> 最近核对：2026-11-23。**这份清单会过期，动手前用 SKILL.md 里的命令实测一遍。**
> 记录来源：2026-11-15 / 11-20 的实测，加上当时的踩坑结论。

## 硬件与磁盘

| 设备 | 容量 | 挂载 | 说明 |
|---|---|---|---|
| sdb2 (SSD) | 109 GB | `/` | 系统盘，约 37% 已用（39G） |
| sdb1 | 1.1 GB | `/boot/efi` | — |
| sda (机械) | 2.7 TB | `/data` | 数据盘，约 20% 已用（501G） |

`/data/kodbox` 是数据盘的主要占用者（约 467G，网盘文件）。
`/data/minecraft` 是指向 `/opt/minecraft` 的**符号链接**，`du -sh` 会返回 0，别被误导。

## 站点

**本地站**（内容在磁盘上）

| 域名 | 类型 | 根目录 | 实际内容 |
|---|---|---|---|
| www.miaoyuan.xyz | PHP 8.2 | `/www/wwwroot/www.miaoyuan.xyz` | 苗远的综合工具终端 |
| miaoyuan.xyz | PHP 8.2 | 同上（同 server 块） | 同上 |
| pan.miaoyuan.xyz | PHP 8.2 | `/www/wwwroot/pan_miaoyuan_xyz` | kodbox 网盘 |
| tv.miaoyuan.xyz | 反代 | `/www/wwwroot/tv.miaoyuan.xyz` | → LibreTV 容器 :8899 |

**反代到 Docker**（根目录在 `/www/dk_project/wwwroot/`，由宝塔 dk_project 部署）

| 域名 | 后端 | 实际服务 |
|---|---|---|
| dsh.miaoyuan.xyz | `127.0.0.1:3080` | DeepSeek Harness |
| long.miaoyuan.xyz | `127.0.0.1:15700` | 青龙面板（定时任务） |
| office.miaoyuan.xyz | `127.0.0.1:8081` | OnlyOffice 文档服务 |
| mc.miaoyuan.xyz | `127.0.0.1:23333` | MCSManager Web 面板 |
| mcd.miaoyuan.xyz | `127.0.0.1:24444` | MCSManager Daemon |

另有 `25565` 对外端口（Minecraft 游戏服，走 mcd 的 daemon）。

**遗留**：`/www/dk_project/wwwroot/down.miaoyuan.xyz/` 有 `index.html` 但已无 nginx 配置——站点删了、文件留着。

### 重新核对站点

```bash
# 域名清单
grep -rhoE "server_name[^;]+;" /www/server/panel/vhost/nginx/ | sed 's/server_name//;s/;//' | tr -s ' ' | sort -u

# 每个站点的根目录与后端
for f in /www/server/panel/vhost/nginx/*.conf; do
  case "$(basename $f)" in 0.*|phpfpm*|waf*) continue;; esac
  echo "$(basename $f .conf) | root=$(grep -oE 'root[[:space:]]+[^;]+' $f | head -1 | sed 's/root[[:space:]]*//') | $(grep -oE 'proxy_pass[^;]+' $f | head -1)"
done

docker ps --format "{{.Names}} | {{.Ports}}"
```

## 关键服务

`nginx`、`bt`（宝塔）、`mysqld`、`cron`、`docker`、`tailscaled`、`cloudflared`、`frpc-minecraft`。
Docker 下跑 6 个容器：DSH、MCSManager（web + daemon）、OnlyOffice、LibreTV、青龙。

### 已处理的遗留问题（2026-11-15）

`frpc-web.service` 与 `frpc-web-http.service` 曾自 10 月 19 日起无限崩溃重启（各约 4.2 万次），
原因是 SakuraFrp 侧隧道 29597389 / 29597480 已被删除，而 unit 的 `ExecStart` 仍指向旧隧道号，
报 `[404] 没有找到符合查询条件的隧道`。用户确认不再需要，已 `systemctl disable --now` 停用
（**unit 文件保留**；要恢复就在 SakuraFrp 重建隧道、改 `ExecStart` 隧道号，再 `enable --now`）。
`frpc-minecraft`（隧道 29208310）未受影响，仍 enabled + active。

### journald

`/etc/systemd/journald.conf` 未设 `SystemMaxUse`，journal 会无限增长（清理前曾到 709M，
`journalctl --vacuum-size=100M` 后 88.5M）。任何服务陷入崩溃重启循环都会快速吃盘，
`df -h /` 异常时先查 `journalctl --disk-usage`。

## Minecraft

正在跑的服务在 `/opt/minecraft`（12G）：Paper `26.3-37` + JDK 25，`-Xms2G -Xmx4G`（2026-11-29 从 6G/8G 调低，实测 RSS≈3G），
由 MCSManager daemon 容器 `mcsmanager_daemon_nphb-mcsmanager_daemon-1` 托管，25565 对外，经 `frpc-minecraft` 走 SakuraFrp 隧道。

**改配置（内存/启动命令等）必须走 daemon API，不能直接改文件**：实例 UUID `0ceb92052d5f45c4bb5f36f07f7a7ce5`，
配置文件 `.../daemon/data/InstanceConfig/<uuid>.json` 只是 daemon 的落盘副本，直接改会被内存中的旧配置覆盖回原值。

- 现成工具（容器内）：`node /opt/mcsmanager/daemon/data/mcctl3.js overview|stop|open|restart|command "list"`；
  宿主机同文件在 `/www/dk_project/dk_app/mcsmanager_daemon/mcsmanager_daemon_NPHb/daemon/data/mcctl3.js`。
- Socket.IO 协议：emit 一律包 `{ uuid, data }`；连上后先 `emit("auth", { uuid: null, data: <global.json 的 key> })` 才通过鉴权
  （握手的 `auth:{key}` 不算）；`instance/stop|open|restart` 用 `data.instanceUuids` 数组。
- 容器入口为 `sleep 120 && exec node app.js`：**重启容器后有 2 分钟空窗**，期间实例不会自启，属正常。
- 改内存流程：`mcctl3.js stop` → 等 java 进程退出（Paper 存世界约 40s）→ `instance/update` 下发新 config →
  `instance/restart`（或重启容器，但要等那 2 分钟）。

另有 `/www/minecraft`（2.5G）为历史实例。
`/data` 下 `mc-backups`（15G）、`minecraft-hdd-20260930`、`mc-world-snapshot-20260929-0342`
是备份与快照，**除非明确要求不要动**。

## 事故记录：crontab 被污染（已修复）

**时间**：2026-11-15 13:44–13:47

**现象**：`crontab -l` 出现非法行 `None None * * * ...`，cron 报 `Error: bad minute`，
**忽略 root 的全部计划任务**（`mc-world-backup.sh`、`miaoyuan_backup.sh`、`acme.sh` 全停）。

**原因**：用宝塔 `AddCrontab` 接口绕道执行命令，调度参数不完整，宝塔把
`where_hour`/`where_minute` 的 `None` 原样写进系统 crontab。

**修复**：通过文件 API 重写 `/var/spool/cron/crontabs/root` 为干净内容并重启 cron；
05:47:23 之后日志不再出现 `bad minute`。

**当前 crontab（已确认干净）**：

```
LANG=en_US.UTF-8
LC_ALL=en_US.UTF-8

21 18 * * *  /www/server/cron/3ab48c27ec99cb9787749c362afae517 >> ...   # 续签证书
0 20 * * *   /usr/local/bin/mc-world-backup.sh >/dev/null 2>&1          # MC 备份
0 3 * * *    /opt/acme/acme.sh --cron --home /opt/acme >/dev/null 2>&1  # acme
30 3 * * *   /www/backup/scripts/miaoyuan_backup.sh >> ... 2>&1         # 站点备份
```

**教训**：执行命令只走 SSH；系统级写入先备份再改。

**当时的备份文件**：

- `E:\ai\server\crontab_backup.json` — 事故前宝塔任务记录
- `E:\ai\server\crontab_broken_backup.txt` — 事故中含坏行的版本
- `E:\ai\server\authorized_keys_backup.txt` — 部署公钥前的原文件（空的）

## 宝塔 API（只读兜底）

SSH 万一不通时，可以用只读接口看状态和文件：

```powershell
$py = "C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"
& $py E:\ai\server\bt.py sys      # 系统总览
& $py E:\ai\server\bt.py disk     # 磁盘详情
& $py E:\ai\server\bt.py sites    # 站点列表
& $py E:\ai\server\bt.py cron     # 计划任务列表
& $py E:\ai\server\bt.py files /www/wwwlogs   # 列目录
& $py E:\ai\server\bt.py read /etc/hostname   # 读文件
```

⚠️ **`bt.py exec` 已废弃，不要使用**（就是它引发了上面的事故）。执行命令一律走 `srv.ps1 exec`。

## 回滚

| 要回滚什么 | 怎么做 |
|---|---|
| SSH 访问 | `ssh yuan "sed -i '/dsh-agent@local/d' /root/.ssh/authorized_keys"`，或删本机私钥 |
| crontab | 内容见上节，或对照 `crontab_broken_backup.txt` |
| 本机 ssh config | 已备份为 `config.bak-*`，`Copy-Item` 回去即可 |
| 宝塔 API Key | 面板 → 设置 → API 接口 → 重置 |

## 其他

- 服务器公网 IP 为 `183.193.35.93`（来自宝塔证书 CN），但当前只走局域网，未验证公网可达性。
- 面板自签证书，浏览器告警属正常。

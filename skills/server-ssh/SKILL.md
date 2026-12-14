---
name: server-ssh
description: 操作已接入的远程服务器（SSH 别名 yuan / 192.168.3.23，Ubuntu + 宝塔面板）时使用：查状态、跑命令、读日志、改配置、传文件。含服务器拓扑、红线操作与排障顺序。
---

# 远程服务器（yuan / 192.168.3.23）

一句话：**所有服务器操作都走 `ssh yuan`**，常用动作已封装成 `scripts/srv.ps1`。
这是纯技能 + 脚本，**不需要、也不要为此安装任何插件**。

## 0. 先确认通不通

```powershell
ssh -o BatchMode=yes -o ConnectTimeout=8 yuan "hostname; uptime"
```

不通时按顺序查：是否同一局域网 → `C:\Users\Administrator\.ssh\config` 里有没有 `Host yuan`
→ 私钥 `dsh_bt_ed25519` 是否存在。**不要**因为一次连不上就换方案（改用宝塔接口执行命令）。

## 1. srv.ps1 速查

脚本：`E:\ai\dsh-local-kit\skills\server-ssh\scripts\srv.ps1`

| 动作 | 命令 | 改服务器？ |
|---|---|---|
| 看状态 | `srv.ps1 status` | 只读 |
| 跑命令 | `srv.ps1 exec "<shell 命令>"` | **会** |
| 读文件 | `srv.ps1 read /path [-Lines 100] [-Grep 关键字]` | 只读 |
| 写文件 | `srv.ps1 put /path -FromFile .\local [-Mode 644]` | **会**（自动 `.bak-时间戳`） |
| 下载 | `srv.ps1 get /remote/path -To .\local` | 否 |
| 上传 | `srv.ps1 push -FromFile .\local -Target /remote/path` | **会** |
| 测连通 | `srv.ps1 ping` | 只读 |

调用示例：

```powershell
$s = "E:\ai\dsh-local-kit\skills\server-ssh\scripts\srv.ps1"

& $s status
& $s exec "systemctl is-active nginx bt mysqld cron"
& $s exec "ss -tlnp | grep :80"
& $s read /www/wwwlogs/www.miaoyuan.xyz.error.log -Lines 100 -Grep 502
& $s put /www/server/nginx/conf/xxx.conf -FromFile .\xxx.conf -Mode 644
& $s get /www/wwwlogs/www.miaoyuan.xyz.log -To .\site.log
& $s exec "systemctl reload nginx"          # reload 优于 restart
& $s exec "tar czf /data/backup/x.tgz /www/x" -TimeoutMs 600000   # 长任务调超时
```

要点：
- `exec` 后的命令是**一个字符串**，管道、重定向、`&&`、`$()` 都会交给远端 shell，不用自己转义。
- 默认超时 60s；备份、打包、构建用 `-TimeoutMs` 调大，否则会返回 `[exit code: 124]`。
- 输出超过 20000 字符会保留头尾并标注截断——要看全就先 `grep`/`tail` 过滤，别直接读大日志。
- `read` 只接受绝对路径且只读文件；列目录用 `exec "ls -la /path"`。
- `put` 会先 `cp -a` 出一份 `.bak-YYYYMMDD-HHMMSS`，并回报备份路径。
- `get`/`push` 走 scp，二进制文件不会损坏；`read`/`put` 是文本专用的。
- 非 Windows 环境没有 `srv.ps1` 时，直接用 `ssh yuan "<命令>"`、`scp`，语义完全一样。

## 2. 服务器概况

| 项 | 值 |
|---|---|
| SSH 别名 / IP | `yuan` / `192.168.3.23`，端口 22，root |
| 系统 | Ubuntu 26.04.1 LTS x86_64，Xeon E5-2666 v3 / 20 线程 / 15 GB |
| 磁盘 | `/` = 109G（约 37% 用）；`/data` = 2.7T（约 20% 用） |
| 面板 | 宝塔 13.2.0，`https://192.168.3.23:40733/a3bafeb4`（直接访问 `/` 会 404） |

站点、容器、Minecraft、事故记录、回滚方案见 `reference/topology.md`——**动手前先读它，且以实测为准**。

## 3. 红线（踩过坑的）

1. **绝不用宝塔计划任务接口执行命令。** 宝塔 13.x 移除了 `ExecuteShell`，用 `AddCrontab` 绕道会把
   `None None` 写进系统 crontab，导致 cron 忽略 root 的**全部**任务（备份、证书续签静默停摆，
   2026-11-15 真实发生过）。要执行命令就用 `srv.ps1 exec`，它走 SSH，不碰 crontab。
2. **重启服务优先 reload。** `systemctl reload nginx` 不断连接，`restart` 会断。
3. **改关键配置前先 `read` 看现状再写。** Nginx / PHP / MySQL 尤其如此，`put` 的自动备份只是兜底。
4. **站点探活必须用真实域名。** `curl -H "Host: ..." https://127.0.0.1/` 对面板类站点会误判（SNI 不同）。
5. **磁盘和目录大小先实测。** 用户与旧文档的记录都可能过期（曾把 2.7TB 记成 300GB），
   涉及搬迁/删除/格式化前先跑 `lsblk`、`df -h`，把真实数字摆出来再说。
6. **`/data/minecraft` 是符号链接到 `/opt/minecraft`**，`du -sh` 返回 0 不代表空；
   `/data` 下的 `mc-backups`、`*-snapshot*` 是备份，**除非明确要求不要动**。

## 4. 排障顺序

| 症状 | 先看什么 |
|---|---|
| 根分区突然涨 | `journalctl --disk-usage`（`journald.conf` 没设 `SystemMaxUse`，崩溃循环会快速吃盘） |
| 服务异常 | `systemctl status <svc>` → `journalctl -u <svc> -n 100 --no-pager` |
| 站点 502/504 | `docker ps` 看后端容器、`srv.ps1 read /www/wwwlogs/<域名>.error.log` |
| 端口占用 | `ss -tlnp \| grep <port>` |
| 磁盘明细 | `du -x -h -d1 / \| sort -rh \| head -15` |

## 5. 凭据

| 内容 | 位置 |
|---|---|
| SSH 私钥 | `C:\Users\Administrator\.ssh\dsh_bt_ed25519` |
| SSH 配置 | `C:\Users\Administrator\.ssh\config`（Host: `yuan`） |
| 宝塔 API Key | `C:\Users\Administrator\.dsh\secrets\bt-panel.json`（仅只读兜底，**不用它执行命令**） |

吊销 SSH 访问：`ssh yuan "sed -i '/dsh-agent@local/d' /root/.ssh/authorized_keys"`。

## 6. 边界

- 本技能**不是插件**。不要把它注册成 bundle / plugin / profile 依赖，也不要为了"让工具更好用"
  去装插件——需要新能力就改脚本或加一节说明。
- 旧的 `@local/dsh-server-ssh` 插件已于 2026-11-23 卸载，`server_status` / `server_exec` /
  `server_read` / `server_put` 四个工具**不再存在**，别在会话里等它们出现，用 `srv.ps1` 对应动作。
- `srv.ps1` 必须存成 **UTF-8 带 BOM**：这台机器的 `pwsh` 实际是 Windows PowerShell 5.1，
  无 BOM 会把中文字符串读乱并报一堆语法错误。改完脚本后验证：
  `[void][System.Management.Automation.Language.Parser]::ParseFile($path,[ref]$null,[ref]$errs)`，`$errs.Count` 应为 0。

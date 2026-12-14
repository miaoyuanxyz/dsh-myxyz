# 青龙面板：路径、工具、任务规则

## 容器与路径（实测 2026-11）

| 项 | 值 |
|---|---|
| 面板地址 | `https://192.168.3.23:40733/a3bafeb4` |
| 容器名 | `qinglong_yma5-qinglong_YMa5-1`（`whyour/qinglong:2.21.0`，Alpine） |
| 宿主数据目录 | `/www/dk_project/dk_app/qinglong/qinglong_YMa5/data` |
| 容器内数据目录 | `/ql/data` |
| 运行脚本目录 | `/ql/data/scripts/` |
| 运行日志 | `/ql/data/log/<任务名>/<YYYY-MM-DD-HH-mm-ss-ms>.log` |
| 任务 / 环境变量 | `/ql/data/db/database.sqlite` 的 `Crontabs` / `Envs` 表 |
| 面板内部 API | `http://127.0.0.1:5700`（容器内直连） |
| OpenAPI token | `/ql/data/config/token.json`（`value` + `expiration`） |
| Python | 容器内 `python3` 3.11，依赖在 `/ql/data/dep_cache/python3` |
| Node | 依赖软链 `/ql/data/scripts/node_modules -> /ql/data/dep_cache/node/libs/node_modules` |

## 五个运维脚本（都在容器 `/ql/data/scripts/`）

| 脚本 | 用法 | 作用 |
|---|---|---|
| `_qlctl.py` | `list` / `create <名字> '<命令>' '<cron>'` / `run <id>` / `log <id>` / `envs` | 建任务、触发、看日志、列环境变量 |
| `_setenv.py` | `<NAME> '<value>' ['备注']` 或 `<NAME> --from-file <path>` | 新建/更新环境变量，走面板接口 |
| `_ql_envdel.py` | `<NAME>` | 删除环境变量（按名字，删全部启用条目） |
| `_ql_crondel.py` | `<id> [id...]` | 删除任务 |
| `_ql_update.py` | 见脚本头 | 改任务命令/定时 |

统一调用方式（不要用 `sh -c` 套引号，容易串到宿主机执行）：

```powershell
$s = "E:\ai\dsh-local-kit\skills\server-ssh\scripts\srv.ps1"
& $s exec "docker exec qinglong_yma5-qinglong_YMa5-1 python3 /ql/data/scripts/_qlctl.py list"
```

## 上传 / 下载

```powershell
# 上传：末尾多一个换行属正常，比对用「逐字节前缀一致」判断内容是否相同
& $s put "/www/dk_project/dk_app/qinglong/qinglong_YMa5/data/scripts/xxx.py" -FromFile "E:\Work\服务器\青龙脚本\xxx.py" -Mode 644

# 读远端文件（只读、文本）
& $s read /ql/... -Lines 80

# 大日志：先过滤再读，别整文件拉
& $s exec "docker exec ... tail -60 '/ql/data/log/<任务名>/<文件>.log'"
```

## 任务与日志规则

- **日志目录名 = 任务名**（不是脚本名）。任务名建议短 ASCII（`dtai`、`kgfb`），脚本名可用中文。
- 日志末尾：`## 完成 ✅` / `## 失败 ❌(退出码 1)`。
- 任务命令写 `task <脚本名>`（青龙内置 `task` 命令），也可写 `python3 xxx.py`。
- cron 用标准五段表达式，注意容器时区是 Asia/Shanghai。
- 定时错峰：现有 08:05 / 08:10 / 09:10 / 09:15 / 09:20 / 09:30。

## 环境变量命名惯例

| 脚本 | 变量 |
|---|---|
| 雨云 | `RAINYUN_USERNAME` / `RAINYUN_PASSWORD` |
| 百度推荐官 | `BD_ACCOUNTS`（账号#手机号#密码）、`BD_WITHDRAW`、`BD_WITHDRAW_MIN` |
| 智选宝 | `YYB_SERVER` / `YYB_PROTOCOL_TOKEN` / `YYB_REFS` |
| 酷狗 | `KGFB`（备注#token#userid#android_id#android_id） |
| 花生日记 | `HSRJ_TOKEN` / `HSRJ_DEVICEID` / `HSRJ_DELAY` |
| 电信 AI 奇遇 | `chinaTelecomAccount`（手机号#密码[#16位AndroidID]） |

通用可选：`PUSHPLUS_TOKEN`（推送）。改环境变量后**要重新触发任务**才生效。

## 调试探针

复杂逻辑写成独立文件上传再执行，避免 PowerShell / ssh / sh 三层引号打架：

```powershell
& $s put "/www/dk_project/dk_app/qinglong/qinglong_YMa5/data/scripts/_probe_xx.py" -FromFile ".\_probe_xx.py" -Mode 644
& $s exec "docker exec qinglong_yma5-qinglong_YMa5-1 python3 /ql/data/scripts/_probe_xx.py"
```

探针统一用 `_` 前缀命名，收尾时一并删掉。

## 改脚本的固定顺序

1. `read` 看现状（别凭记忆改）
2. 本地改 → `python -m py_compile <file>` 必须通过
3. 上传（`put` 自动留 `.bak-时间戳`）
4. 比对：本地与远端字节前缀一致（尾部换行差异可忽略）
5. 触发任务 → 读日志 → 循环直到 `## 完成 ✅` 且有真实收益

## 错误码速查

| 码 / 现象 | 含义 | 处理 |
|---|---|---|
| `3002` | 账号或密码错 | 让用户核对/重置 |
| `3006` | 新设备风控 | 需要一次设备授权（短信/滑块） |
| `0007` | 登录态失效 | 重新登录换 ticket/token |
| `10007` | 同 IP 高频 | 停本轮、加间隔、上代理 |
| `10014` | 次数用完 | 找额度发放接口，别硬重试 |
| `10003` | 库存不足（兑换类） | 优雅降级、下次再试 |
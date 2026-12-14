# 微信小程序通道：YYB 协议取码

## 是什么

`YYB-Go-Enhanced` 跑一个常驻容器，里面存着**扫码登录过的微信账号**。小程序脚本需要
`wx.login` 的 `code` 和手机号授权码 `phoneCode` 时，找它要就行——不需要真机、不需要抓包。

一次扫码 ≈ **25~30 天**有效，控制台会提示过期。

## 服务信息（实测）

| 项 | 值 |
|---|---|
| 项目 | YYB-Go-Enhanced v0.3.13 |
| 容器 | `yyb-go`，镜像 `ghcr.io/525815266/yyb-go-enhanced:latest` |
| 网络 / 地址 | `baota_net`，青龙容器内直连 `http://yyb-go:8000` |
| 宿主访问 | `http://192.168.3.23:8000/`（Web 控制台，管理员 `miaoyuan`） |
| 仓库 / 数据 | `/www/dk_project/dk_app/yyb/repo`，数据 `data/db`、`data/avatars`、`data/qr` |
| 令牌 | `.env` 里的 `YYB_PROTOCOL_TOKEN`（如 `mvhw6qPdOIcglB2W7HpyGrkx`，以实际为准） |

## 接口

```http
POST http://yyb-go:8000/wxapp/getCode
Authorization: Bearer <YYB_PROTOCOL_TOKEN>
Content-Type: application/json
{"ref": "<YYB账号ID>", "app_id": "wx06e7f75695cf12b1"}
→ data.result.code          # wx.login 的 code

POST http://yyb-go:8000/wxapp/getPhoneNumber
{"ref": "<YYB账号ID>", "app_id": "wx06e7f75695cf12b1"}
→ data.result.code          # 64 位 hex，手机号授权码 phoneCode
```

多账号：`YYB_REFS=1,2`（逗号分隔），对应控制台里的账号 ID。

## 典型用法（小程序登录换 token）

```js
const login = await yybPost('/wxapp/getCode', { ref, app_id: APP_ID });
const phone = await yybPost('/wxapp/getPhoneNumber', { ref, app_id: APP_ID });
// 目标平台：通常要双码
POST /auth/wxmini/login?code=<code>&phoneCode=<phoneCode>
```

要点（踩过的坑）：

1. **只要 code 不够**：智选宝只传 code 会 401「微信手机号授权码不能为空」，必须带 `phoneCode`。
2. **token 位置看平台**：智选宝返回的 token 在**顶层**（`json.token` / `json.refreshToken`），不在 `data` 里。
3. 拿到的 token 常常是短效 JWT（如 2 小时），所以**每次跑都重新取码**，不要缓存 token。
4. YYB 取码走的是微信协议登录，**有风控风险**，建议用小号。

## 青龙环境变量

```
YYB_SERVER=http://yyb-go:8000
YYB_PROTOCOL_TOKEN=<见 .env>
YYB_REFS=1
```

## 排查

| 现象 | 处理 |
|---|---|
| `HTTP 401` | `YYB_PROTOCOL_TOKEN` 与容器 `.env` 不一致 |
| 取码返回空 | 微信登录态过期 → 打开控制台重新扫码 |
| `unable to open database file` | `data/` 权限不是 777 → `chmod -R 777 /www/dk_project/dk_app/yyb/repo/data` |
| 8000 端口外网可达 | 先查宝塔防火墙，别把协议服务暴露公网 |

## 没有 appid 怎么办

脚本里一般写死了小程序 appid（`wx` 开头 18 位）或 `/auth/wxmini/login` 之类接口；都没有就：
1. 看脚本注释里的平台名 → 微信里搜小程序 → 抓包一次拿 appid；
2. 或者直接问用户小程序叫什么名字。

## 无 token 自动登录（推荐，2026-12 塔斯汀验证）

平台脚本只认 `user-token`/cookie、又不提供账号密码登录时，不要急着抓包：

1. **桥接**：容器内跑 `wx_bridge.py`（`/ql/data/scripts/wx_bridge.py`，监听 `127.0.0.1:8787`），
   `POST /wx/code {appid, openid}` → 转 YYB `POST /wxapp/getCode {ref, app_id}` → 返回
   `{status:true, data:{code, openid}}`（wx_server 兼容格式）。`config/extra.sh` 加自启。
2. **找登录接口**：翻脚本/抓包/文章，通常叫 `/api/.../login`、`/auth/wxmini/login`；
   参数名可能是 `code`、`jsCode`、`js_code`（逐个试，报错会直接告诉你缺哪个）。
3. **必带 Referer**：`https://servicewechat.com/<appid>/<页面版本>/page-frame.html`，缺了返回 `no referer`。
4. **appid**：脚本注释、`page-frame.html` 的 Referer、微信雷达（`appid.gqmg.com`）都能查到。
5. 换到的 token 直接喂原脚本的环境变量（如 `tsthbck`），或写一体脚本先登录再签到。

实测：塔斯汀 `wx557473f23153a429` → `/api/intelligence/member/login {jsCode}` → `sss...` token → 签到 1 元券。

注意：品牌小程序（康师傅/可口可乐/OPPO/全棉时代/海尔/蜜蜂等）多数要求微信账号先在该小程序绑过会员，否则报 `phone/memberId 为空`、`alreayBinded:false`、`未注册`、`用户手机号未授权`；这类先让用户绑一次，绑好加 openid 变量即可跑。

## 备用方案（YYB 不可用时）

以前用 mitmproxy 抓包拿 token：代理端口 18085，addon `C:\Users\Administrator\zxb_addon.py`，
根证书已导入 `LocalMachine\Root`；启动时**必须** `--ignore-hosts` 排除会破坏证书校验的第三方 SDK
（腾讯滑块 `turing.captcha.*` 等），否则滑块加载不出、短信发不出。只作应急。
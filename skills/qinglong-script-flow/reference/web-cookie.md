# 网页 / H5 通道：取 Cookie 与账号密码

## 两条路

| 脚本要什么 | 走法 |
|---|---|
| cookie / session（网页登录态） | 让用户在调试 Chrome 里登录一次 → `cdp_cookie.py` 导出 cookie |
| 手机号 + 密码 / token | 直接要凭据，写进青龙环境变量 |

## 调试 Chrome（端口 9222）

Chrome 136+ 必须指定**非默认** user-data-dir 才能开远程调试：

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --remote-debugging-port=9222 `
  --user-data-dir="C:\Users\Administrator\.dsh\chrome-debug"
```

然后让用户在打开的窗口里正常登录目标站点（要过人机验证/短信就用户自己过）。

## 导出 Cookie

```powershell
python E:\Work\服务器\cdp_cookie.py <域名>
# 例：python E:\Work\服务器\cdp_cookie.py 1kf.com
```

脚本连 `http://127.0.0.1:9222`，打印该域名下所有 cookie。
其他动作：

```powershell
python E:\Work\服务器\cdp_cookie.py <域名> nav <url>    # 打开页面
python E:\Work\服务器\cdp_cookie.py <域名> shot <file>  # 截图
```

把 cookie 拼成脚本要的格式（常见是 `k=v; k2=v2`），写进青龙环境变量，例如
`KF_COOKIE=PHPSESSID=...; session_token=...`。

## 用 Playwright MCP 代替

需要点页面、填表、读 DOM、截图时，直接用内置 playwright MCP（`browser_navigate` /
`browser_snapshot` / `browser_evaluate`），不必自己造轮子。适合：

- 确认活动页有哪些按钮/入口
- 从页面 JS bundle 里找接口名（`browser_network_requests` 拿 js 文件 → 下载 → grep 接口路径）
- 页面 `document.body.innerText` 里读活动规则、收益、提现门槛

## 从页面 JS 里挖接口（很实用）

当脚本漏了关键步骤（例如额度发放接口）时：

```powershell
# 1) 浏览器打开活动页，列出 js 资源
#    playwright: browser_network_requests(filter="\.js", static=true)
# 2) 下载 bundle 后 grep
Select-String -Path .\*.js -Pattern "IsmpApi/[A-Za-z]+" -AllMatches |
  ForEach-Object { $_.Matches.Value } | Sort-Object -Unique
# 3) 找到接口名后，用探针调用并打印原始 JSON
```

## 账号密码类

- 先确认平台是否**需要注册**（很多是 App/小程序账号，网页端不能用密码登）
- 用户从未注册过 → 先给「去哪注册、要什么资料」，再要凭据
- 密码写进青龙环境变量，**不要**写进脚本源码

## 常见坑

| 现象 | 处理 |
|---|---|
| cdp 连不上 | 确认 Chrome 带 `--remote-debugging-port=9222` 且 user-data-dir 不是默认目录 |
| cookie 导出为空 | 用户没登录 / 域名匹配错（试试主域和子域） |
| cookie 一跑就失效 | 站点绑设备指纹或 UA，需要连 UA/device id 一起带 |
| 页面接口加密 | 找 bundle 里的加密函数（AES/RSA），照抄参数生成逻辑 |
# 安卓 App 通道：雷电模拟器

## 环境

| 项 | 值 |
|---|---|
| 模拟器 | 雷电模拟器 14，路径 `E:\leidian\LDPlayer14\` |
| adb | `E:\leidian\LDPlayer14\adb.exe`（**用这个，不要用系统 adb**） |
| 控制台 | `E:\leidian\LDPlayer14\ldconsole.exe`（启停、改分辨率/CPU） |
| 设备序列号 | `emulator-5554`（`adb devices` 确认） |
| 截图目录 | `E:\Work\服务器\temp\` |
| 控制脚本 | `E:\Work\服务器\ldctl.py`（纯 adb 封装）、`ldctl2.py`（uiautomator2，语义化） |
| root | `adb root` 后 `/data/data/` 可读 |

## 标准流程

### 1. 让用户装 App
先告诉用户要装哪个 App（名称 + 应用商店搜索词 + 包名），用户装好并登录后再说「装好了」。
不要自己瞎猜包名去装。

### 2. 第一步先读本地存储（最重要的经验）

**App 类脚本不要一上来抓包**，绝大多数 App 把 token 明文存在 shared_prefs：

```powershell
$adb = "E:\leidian\LDPlayer14\adb.exe"
& $adb devices
& $adb -s emulator-5554 root
& $adb -s emulator-5554 shell "ls /data/data/com.xxx.app/shared_prefs/"
& $adb -s emulator-5554 shell "cat /data/data/com.xxx.app/shared_prefs/token_uid.xml"
```

找 `token*`、`login*`、`*user*`、`*account*`、`*session*` 这类文件名直接 `cat`。
酷狗就是这么 5 分钟解决的；快手因为读不到存储才去折腾 Frida。

### 3. 读不到再上手段
- uiautomator2 点按填表（`ldctl2.py`）
- Frida hook（`E:\Work\服务器\ks_frida.py` 是快手遗留样例）
- 抓包（mitmproxy，必须处理证书固定）

## 控制脚本用法

### ldctl2.py（推荐，语义化，不依赖坐标）

```powershell
python E:\Work\服务器\ldctl2.py install <apk路径>
python E:\Work\服务器\ldctl2.py launch <包名>
python E:\Work\服务器\ldctl2.py shot 主界面
python E:\Work\服务器\ldctl2.py find "登录"
python E:\Work\服务器\ldctl2.py tap "登录"
python E:\Work\服务器\ldctl2.py pkgs
```

Python 内使用：

```python
from ldctl2 import LD
ld = LD(); ld.connect(); ld.say_hello()
ld.tap_text("登录"); ld.type_text("13800138000"); ld.wait_text("验证码", timeout=120)
```

依赖：`pip install uiautomator2`（已装过）。

### ldctl.py（纯 adb，App 改版也不怕，但按坐标）

```powershell
python E:\Work\服务器\ldctl.py shot <名>     # → temp/<名>.png
python E:\Work\服务器\ldctl.py tap <x> <y>
python E:\Work\服务器\ldctl.py text <内容>
python E:\Work\服务器\ldctl.py key 4         # 4=返回 3=Home
python E:\Work\服务器\ldctl.py launch <包名>
python E:\Work\服务器\ldctl.py focus
python E:\Work\服务器\ldctl.py find <关键字>
```

### 看界面
截图 → 用视觉模型识别，或 `ldctl2.py find` 直接拿控件文字。

## 模拟器管理

```powershell
# 启动 / 关闭 实例（索引 0 = 第一个）
& "E:\leidian\LDPlayer14\ldconsole.exe" launch --index 0
& "E:\leidian\LDPlayer14\ldconsole.exe" quit --index 0
& "E:\leidian\LDPlayer14\ldconsole.exe" list2
```

## 抓包（证书）

- mitmproxy 11.0.2，端口 18085，addon `C:\Users\Administrator\zxb_addon.py`
- 系统证书装法：root 后 bind mount 到 `/apex/com.android.conscrypt/cacerts`
- **启动必须带 `--ignore-hosts`** 排除破坏证书校验的第三方 SDK（`turing.captcha.*` 等），否则滑块/短信都会失效

## 红线

1. **真机（荣耀手机）绝不碰 `global http_proxy`**。任何 `settings put` 之后必须回读三个键确认。
2. 优先用模拟器，真机只作应急。
3. App 内花钱的操作（开通会员、下单）先确认幂等，再让脚本跑。
4. 模拟器 root / 装证书属于改设备状态，做完记一笔，别留下影响下次抓包的环境。
# AutoDL Radar

AutoDL 本地 GPU 空闲监控与自动抢卡工作台。Python 3.8+ 纯标准库零依赖，卡片大盘 + 右侧抽屉配置界面。

## 功能

- **算力大盘**：按卡型实时汇总空闲卡数、可用机器数、最低单价与空闲趋势，点击卡片即时筛选列表
- **在线校验**：对候选机器逐台在线校验，过滤市场列表缓存中的离线机器
- **自动下单与克隆**：支持新建镜像实例或克隆已关机实例（校验架构 / CUDA / 数据盘），支持按量、包日/周/月、开抢窗口与抢到即停
- **实例开机监控**：查看已有实例与宿主机空卡状态，支持可开机提醒与自动开机
- **多通道通知**：网页声音报警、浏览器桌面通知、自定义 Webhook（`{msg}` 占位）与低余额提醒
- **本地存储与亮暗主题**：仅监听 `127.0.0.1`，Windows 下 Token 通过 DPAPI 加密保存，内置亮色/深色主题切换

## 快速开始

需要 Python 3.8+，无需安装第三方依赖：

```bash
git clone https://github.com/Sane-04/autodl-radar.git
cd autodl-radar
python run.py
```

常用启动参数：

```bash
python run.py --port 8920        # 指定监听端口（也支持环境变量 AUTODL_PORT）
python run.py --no-browser       # 不自动打开浏览器（也支持 AUTODL_NO_BROWSER=1）
```

Windows 可直接双击 `start.bat`，macOS / Linux 可运行 `./start.sh`。

启动后访问 `http://127.0.0.1:8920`：

1. 点击顶部账号胶囊打开账号浮层，导入 AutoDL Token（支持自动读取浏览器登录态或粘贴官网开发者 Token）
2. 点击右上角「配置」打开右侧抽屉，选择卡型、区域、筛选条件及自动下单/提醒策略
3. 点击「开始监控」

## 主要配置

页面配置自动保存至本地 `config.json`（已被 `.gitignore` 忽略），模板见 [config.example.json](config.example.json)：

| 字段 | 说明 |
| --- | --- |
| `interval` | 轮询间隔（秒），下限 2 秒，触发 429 自动退避 |
| `gpu_names` / `region_sign_list` | 监控卡型与区域（区域留空自动查询全部公开区域） |
| `auto_create` / `auto_stop_after_create` | 自动下单开关（默认关闭）/ 抢到一台后自动关闭 |
| `grab_mode` | `image` 新建镜像实例 / `clone` 克隆已有实例 |
| `watch_boot` / `auto_power_on` | 宿主机空卡开机提醒 / 自动开机 |
| `low_balance` | 余额预警阈值（元），`0` 为关闭 |
| `monitor_enabled` | 记录启停状态，手动停止后刷新或重启不自动恢复 |

## 目录结构

```text
run.py                # 启动入口
radar/
  config.py           # 配置存储与 Windows DPAPI 加密
  client.py           # AutoDL 接口封装
  token_reader.py     # 本机 Chromium 浏览器 Token 读取
  engine.py           # 轮询监控、退避与下单引擎
  server.py           # 本地 HTTP 服务与静态托管
web/
  index.html          # 主工作台与右侧抽屉结构
  tokens.css          # 亮/暗双色系 Design Tokens
  styles.css          # 页面与抽屉样式
  app.js              # 前端交互与状态轮询
```

## License

[MIT](LICENSE)

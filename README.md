# GPU Radar

[![LINUX DO](https://img.shields.io/badge/Community-LINUX%20DO-18181b?style=flat-square)](https://linux.do)
[![License](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](LICENSE)

本地多平台 GPU 挂机盯卡、自动抢卡小工具，现已支持 **AutoDL** 与 **智川云 (gpuhome.cc)**。两套平台集成在同一个本地网页里，顶部一键切换，后台各自独立运行、互不干扰。

![主界面](docs/preview-main.png)

![右侧配置抽屉](docs/preview-drawer.png)

## 能干啥

- **双平台统一面板**：顶部一键切换 **AutoDL** / **智川云**，各自独立启停、独立配置，也能同时挂机盯卡
- **按地区 / 机房多选卡型**：点上面任意地区或机房查看该区实际有的卡型，支持跨地区自由组合多选（比如同时盯北京B区的 4090 + 西北B区的 5090），后端精准匹配不串区
- **自动盯空卡与提醒**：后台定时轮询，有符合条件的空卡立刻响铃、桌面弹窗或发 Webhook 通知；AutoDL 还会自动二次校验过滤掉官网缓存里的下线机器
- **自动下单 / 克隆换机**：抢到空卡可直接按选好镜像下单，AutoDL 还支持把已关机的旧实例直接克隆到同区新机器（自动检查架构、CUDA 和数据盘）
- **实例开关机管理**：支持查看两平台实例，AutoDL 可盯着关机实例的宿主机一有空卡就提醒或自动开机；智川云支持直接开/关机
- **只在本地运行**：仅监听 `127.0.0.1`，Token 只存在你电脑里（Windows 下 DPAPI 加密落盘），不上传任何第三方

## 怎么跑起来

电脑装了 **Python 3.8+** 就行：

```bash
git clone https://github.com/Sane-04/gpu-radar.git
cd gpu-radar
python run.py
```

- **依赖说明**：AutoDL 全部功能纯标准库零依赖；智川云**手动填 Token** 也零依赖，如需**自动同步智川云浏览器登录态**安装 `pip install cryptography` 即可。
- **Windows**：也可以直接双击 `start.bat`
- **macOS / Linux**：运行 `./start.sh`
- **可选参数**：换端口加 `--port 8920`（或环境变量 `GPU_RADAR_PORT`），不想自动弹浏览器加 `--no-browser`（或 `GPU_RADAR_NO_BROWSER=1`）

## 怎么用

启动后浏览器会自动打开 `http://127.0.0.1:8920`（访问 `/gpuhome` 可直接切到智川云页）：

1. **选平台 & 连账号**：顶部切到 `AutoDL` 或 `智川云`，点账号状态胶囊「同步浏览器登录态」自动读取 Chrome / Edge 登录态；也可以展开手动粘贴 Token。
2. **按地区 / 机房选卡**：点右上角「配置」，点上面任意地区/机房查看可选卡型并多选（可切到其他地区继续加选）。默认只提醒不花钱；想自动抢就打开「启用自动下单」，再选好镜像（或克隆源）和计费方式。
3. **开始挂机**：点右上角「开始监控」，有卡会自动响铃或直接帮你抢下来。

## 几个小说明

- **轮询间隔**：每隔几秒查一次，最低 2 秒，遇到限流会自动退避稍后再试。
- **抢到即停**：默认开启，抢到一台后会自动关掉自动下单，不会一直重复买。
- **配置文件**：AutoDL 配置保存在本地 `config.json`（模板见 [config.example.json](config.example.json)），智川云配置保存在 `gpuhome_config.json`（模板见 [gpuhome_config.example.json](gpuhome_config.example.json)），均已加入 `.gitignore`。

## 社区与交流

有问题、建议或者新想法，欢迎到 [LINUX DO](https://linux.do) 或 GitHub [Issues](https://github.com/Sane-04/gpu-radar/issues) 交流反馈。

## License

[MIT](LICENSE)

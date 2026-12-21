# AutoDL Radar

[![LINUX DO](https://img.shields.io/badge/Community-LINUX%20DO-18181b?style=flat-square)](https://linux.do)
[![License](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](LICENSE)

AutoDL 挂机盯卡、自动抢卡的小工具。只要电脑有 Python 就能跑，不用装任何第三方库，打开浏览器就能点点点。

![主界面](docs/dashboard.png)

![右侧配置抽屉](docs/drawer.png)

## 能干啥

- **自动盯空卡**：选好想要的卡型和地区，后台一直帮你刷，有空卡立刻响铃、弹窗或发 Webhook 通知你
- **过滤假空闲**：官网列表经常有延迟，看着有卡点进去其实已经下线了——工具会先验一遍，只留真能租的
- **自动下单 / 克隆换机**：抢到空卡可以直接按选好的镜像下单，也能把你关机的旧实例直接克隆到新机器上（自动检查架构、CUDA 和数据盘够不够）
- **盯旧机器开机**：旧实例关机后宿主机没卡开不起来？可以一直盯着，一空出卡就提醒你，或者直接帮你开机
- **只在本机跑**：只监听 `127.0.0.1`，Token 只存在你电脑里（Windows 下自动加密），不会传给任何第三方

## 怎么跑起来

电脑装了 **Python 3.8+** 就行，不需要 `pip install`：

```bash
git clone https://github.com/Sane-04/autodl-radar.git
cd autodl-radar
python run.py
```

- **Windows**：也可以直接双击 `start.bat`
- **macOS / Linux**：运行 `./start.sh`
- **可选参数**：换端口加 `--port 8920`（或环境变量 `AUTODL_PORT`），不想自动弹浏览器加 `--no-browser`（或 `AUTODL_NO_BROWSER=1`）

## 怎么用

启动后浏览器会自动打开 `http://127.0.0.1:8920`：

1. **连账号**：只要你用 Chrome / Edge 登过 AutoDL，打开后会自动同步登录状态（不用自己找 Token）；没登录的话点左上角「去官网登录」登完也会自动接回。长期挂机也可以折叠展开手动填官网的开发者 Token。
2. **按地区选卡**：点右上角「配置」，点上面任意地区查看该区实际有的卡型，然后多选你要盯的卡（可以切到其他地区继续加选，勾了哪个地区的卡就自动把该地区纳入监控）。默认只提醒不花钱；想自动抢就打开「启用自动下单」，再选好镜像（或克隆源）和计费方式。
3. **开始挂机**：点右上角「开始监控」，有卡会自动响铃或直接帮你抢下来。

## 几个小说明

- **轮询间隔**：每隔几秒查一次，默认 3 秒、最低 2 秒，遇到官网限流会自动停一会儿再试。
- **按地区多选卡型**：上方按地区切换查看该区卡型，下方支持多选且可跨地区组合（比如同时盯北京B区的 4090 + 西北B区的 5090），后端精准按「地区 + 卡型」匹配不串区。
- **抢到即停**：默认开启，抢到一台后会自动关掉自动下单，不会一直重复买。
- **配置文件**：网页里改的所有设置会自动存在本地 `config.json` 里；完整字段参考 [config.example.json](config.example.json)。

## 社区与交流

有问题、建议或者新想法，欢迎到 [LINUX DO](https://linux.do) 或 GitHub [Issues](https://github.com/Sane-04/autodl-radar/issues) 交流反馈。

## License

[MIT](LICENSE)

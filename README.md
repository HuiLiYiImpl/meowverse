# MEOWVERSE · 喵喵召唤 V2
## Cat PNG Collector + PrismDeck Forge 裸眼 3D 全息抽卡系统

在 MEOWVERSE V1 基础上升级改造，集成 **Cat PNG Collector** 透明猫咪素材工坊后端代理与 **PrismDeck Forge** 真实三维 9 层裸眼 3D 全息卡牌渲染引擎，全程不依赖任何 AI 生图/AI 抠图或 GPU 服务器，可在 Linux 4核4G CPU 服务器稳定运行。

## 配置与启动

1. 安装轻量依赖（仅含 `sharp` 用于快速读取透明图宽高与 Alpha 包围盒，零 Python/AI 依赖）：

```bash
cd meowverse
npm install
```

2. 配置服务端环境变量：复制 `.env.example` 为 `.env` 并填写服务端专属工坊令牌（严禁提交 `.env` 到 Git，也不要在前端代码写入令牌）：

```bash
cp .env.example .env
# 编辑 .env 设置：
# CAT_COLLECTOR_BASE_URL=https://111.230.235.242/cats/integration/v1/
# CAT_COLLECTOR_TOKEN=你的真实工坊令牌
```

3. 启动同源 Node.js 服务：

```bash
# 生产/正式工坊模式（使用 .env 中的 CAT_COLLECTOR_TOKEN）
npm start

# 本地 Mock 联调与演示模式（明确标记 MOCK，仅用于无真实令牌时的本地测试）
npm run dev:mock
```

4. 浏览器访问：

- 正常交互模式：`http://127.0.0.1:8765/`
- 确定性渲染 / 逐帧测试模式：`http://127.0.0.1:8765/?render`（支持 `window.seek(t)`、`&rarity=UR|SSR`、`&bg=galaxy|forest|sakura|temple|moonlight|warm-room|ocean|aurora|cyber`）

5. 运行服务端自动化测试（覆盖 HTTP 409 / 401 / 超时 / 损坏图 / 授权拦截 / 防 SSRF 重定向 / 幂等防重复扣费 / 离线缓存 / 重启持久化）：

```bash
npm run test:server
```

## 开源与许可说明

详见根目录 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。上游 PrismDeck Forge（MIT License，固定提交 `82dbce681e507e175e6841e6d7be9314ebaf13be`）仅复用其软件渲染引擎与 `card.glb` 几何模型，所有无再分发授权的上游演示人物与特效贴图均已剔除或替换为原创合规素材。

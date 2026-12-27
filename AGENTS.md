# Chronos 验收

修改插件代码、构建或配置后，在包根目录执行 `npm run verify`。它调用 `~/.local/bin/dsh-dev test .`，在隔离临时环境中完成依赖安装（`npm ci --ignore-scripts`）、`npm test` 全部单元测试、临时插件挂载与配置合成验证。确认全部通过并报告失败或跳过；不得仅用 `npm test` 替代。

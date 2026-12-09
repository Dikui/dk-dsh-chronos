# 用仓库的 npm 锁文件准备 Chronos 隔离测试容器

在运行 Chronos 的主机上，用**已有本机 Docker 访问权**的管理员账号执行：

```sh
chronos-prepare-npm-container /path/to/repo
```

如果包的 bin 不在 `PATH`，直接执行 `node /path/to/dk-dsh-chronos/bin/prepare-npm-container.mjs /path/to/repo`；不要为了获得这个命令用 `npx` 下载陌生包。目标是你管理的本机 Git 仓库，不是 Issue 作者提交的路径或参数。

## 首次准备

- 主机需要 Node、`/usr/bin/git`、Docker CLI 和支持 **v1.44 API、classic 本机构建器**的 Linux Docker Engine（Docker 25+，可运行在 macOS 的本地 VM 中）。命令从 Docker 当前 context 或 `DOCKER_HOST` 识别 Unix endpoint，将链接解析成真实 socket 路径；不会连 TCP/SSH，也不扫描任意 socket。多引擎时可明确传 `--socket /absolute/path/to/docker.sock`，只选管理员信任的引擎，并确保 Chronos 进程原本就有权访问它。
- 默认查**本地** `node:22-bookworm` 并固定 inspect 得到的镜像 ID，不抓取、不发布镜像。首次没有这个镜像时，先按组织的镜像政策审查来源和平台，把可信镜像导入同一 Engine。例如从官方 Node 仓库拉取**已核实的发布摘要**：`docker pull node@sha256:<verified-digest>`，再通过 `--base node@sha256:<verified-digest>` 指定。也可用 `--base sha256:<local-image-id>` 锁定跨次构建使用的基底。需带 `/usr/local/bin/node`（22.19+）、`/bin/bash`、npm；不能带 `VOLUME`、`ONBUILD`、凭据或自定义 npm 配置。工具检查运行条件，不代替管理员核验来源。
- 默认取本地 `refs/heads/main`，不 fetch、不 checkout。要使用别的**已审查**提交，加 `--ref <commit-or-local-ref>`。确认 Git 管理目录可信，并先审查提交中的锁文件、依赖和 `scripts.test`；不要把 Issue 或候选补丁传入构建步骤。两个根清单必须是已提交的普通文件，不能在清单中嵌入凭据。

## 构建与成功门槛

1. 命令将 ref 冻结为提交 SHA。从 Git 对象读取 `package.json` 和 `package-lock.json`，与固定 Dockerfile 一起放入临时上下文；暂存区、工作树、`.git`、`.npmrc`、宿主缓存及凭据均不发送给构建器。Docker 镜像操作显式指定物理 socket、使用独立空客户端配置，不使用远端 builder。
2. **仅构建阶段需要下载依赖**：在 `/opt/chronos` 中 `npm ci --ignore-scripts --include=dev --no-audit --no-fund`。支持有明确 `test` 脚本的单包项目，v2/v3 锁文件，带 integrity 的公开 `registry.npmjs.org` tarball；不支持 workspaces、overrides、本地文件、Git、私有 registry 或必须运行安装脚本的依赖。需要其他工具链时由管理员另行准备可信镜像，不要把本机目录或凭据挂入容器。
3. 用构建产生的**本地镜像 ID**调用 Chronos 自身的 `verifySolverCommit`，在全新、断网、不挂载宿主目录的容器中，对**同一提交**运行 `npm test`。测试可用镜像中的 `node_modules`，临时写入不回传。stderr 给出冻结提交和镜像 ID；构建成功不等于测试通过。
4. 只有验证成功（退出 0），stdout 才有一份 JSON：`{"solverContainer":{"socket":"…","image":"sha256:…","testCommand":"npm test"}}`。把**实际输出**的 `solverContainer` 放入对应仓库条目；若配置使用 YAML，可直接复制该 JSON 中的对象值到 `solverContainer:` 后（JSON 对象也是 YAML 流式映射）。命令不会改 profile、发起派工或更新旧任务。设置的作用范围见[管理员手册](./operator.md)。

## 锁文件或基底更新

审查并提交新清单/锁文件，再运行同一命令（若固定了旧 `--ref`，换成新 SHA）。Docker 可复用未变的层；任一清单变化都会重新准备依赖。保留当前使用的本机镜像至相关任务结束。新验证通过后才手动替换该仓库的 `solverContainer`。不要用移动标签代替输出 ID，不要自动清理在用镜像或扩大旧任务批准范围。

| 失败阶段 | 管理员下一步 |
| --- | --- |
| 读不到 ref、清单或锁文件 | 确认目标是可信本地仓库，使用 `git show <ref>:package-lock.json` 检查提交，而不是仅查看工作树；核对锁文件格式和来源。 |
| socket / 镜像不可用 | 用 `docker context inspect --format '{{.Endpoints.docker.Host}}'` 确认本机 Unix endpoint；检查引擎运行状态、API 版本和当前账号既有访问权，用 `docker --host unix:///physical/path image inspect <base>` 核对本机镜像。不要 `chmod 666`、不要开放远端 Docker API。 |
| 构建失败 | 检查 Engine 是否支持 classic 本机构建、基底 Node/npm/bash 版本、锁文件与清单是否一致，以及构建容器能否连公开 registry。不会回退为带宿主凭据的 builder 或开启安装脚本。 |
| 验证失败或不可用 | 不应用配置。核对 stderr 的 SHA、离线 Linux 测试条件和快照限制（不接受 symlink/submodule/已跟踪 node_modules，最多 10,000 文件、32 MiB、120 秒）。检查命令失败与引擎/快照不可用不是同一结果。验证不返回原始测试日志，不改为在宿主执行。若容器清理未能确认，先在选定引擎检查残留的 `chronos-solver-…` 容器。 |

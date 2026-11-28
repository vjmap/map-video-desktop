# 唯杰地图动画平台

本分支用于制作唯杰地图动画平台的 Windows x64、macOS Apple 芯片和 macOS Intel 安装包。用户可在本机编辑三维地球和二维地图动画、插入绘图并导出有声影片。首次打开时通过官网账号授权。[安装与首次使用](atlas/安装说明.md)

## 构建和取件

业务工程导出桌面外壳、编译后的编辑器、Go 核心、CLI 和公开案例。构建所需输入位于 `atlas/`。向 `codex/atlas-studio-desktop` 推送提交后，GitHub Actions 会在三个原生系统分别打包，安装生成的程序，核对系统产品名、授权、窗口和菜单，并逐帧导出《北京到巴黎》。[工作流](.github/workflows/atlas-desktop.yml) · [构建记录](https://github.com/vjmap/map-video-desktop/actions/workflows/atlas-desktop.yml)

维护者在通过测试的提交上创建与包内版本匹配的 `atlas-v<版本号>` 标签。对应工作流将安装包、影片和检测结果放入 Release 草稿。Windows 使用 NSIS，Mac 每个芯片架构分别提供 DMG 和 ZIP。请用同批次的 SHA-256 清单核对下载文件。[发行列表](https://github.com/vjmap/map-video-desktop/releases)

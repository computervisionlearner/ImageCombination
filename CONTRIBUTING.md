# 参与开发

欢迎通过 Issue 提交问题。请注明操作系统、浏览器版本、图片数量和尺寸、复现步骤、预期行为与实际结果。请先尝试内置示例，避免公开包含人脸或敏感元数据的原始照片。

提交修改前请检查以下内容。

- 交互与输出语义的改变同步更新 README 和设计文档。
- 图像算法使用可复现的合成数据做回归测试，不提交私有照片。
- 运行 `gofmt -w *.go`、`go test ./...` 和 `npm test`。前端格式采用 Prettier 3。
- 改动画布、Worker 或下载流程后运行浏览器测试。界面改动附上截图，说明测试时的屏幕尺寸和浏览器。
- 发布前在实际 Windows x64 设备上双击 EXE，检查浏览器启动、中文路径导入、PNG 与 JSON 下载、关闭控制台后服务退出。

## Windows 网络目录测试

在 Windows 运行 `go test ./...` 会检查 UNC 共享及盘符的路径处理。若要实际验证网络读写，可在 PowerShell 中将 `$env:IC_TEST_SHARE` 指向已获授权的可写测试共享或映射目录，再运行 `go test -run TestWindowsShare -count=1 -v`。该用例在目标中创建专用临时子目录，测试索引、读取和默认路径写入，并清理本次临时文件。另需在 EXE 中手动检查目录选择、中文路径与网络中断时的保存提示。

## GitHub 发布附件

版本标签沿用 `vX.Y.Z`。手动上传的每个附件都带版本号和发布日期，日期格式为 `YYYY-MM-DD`，例如 `ImageCombination-v0.10.0-2026-12-31-Windows-x64.exe`。GitHub 自动生成的源码链接沿用标签名称。

将同一版本的 `ImageCombination.exe`、带执行权限的 `ImageCombination-macOS-universal`、`LICENSE` 与 `RELEASE.md` 放入 `dist/vX.Y.Z/`，确认 package.json 版本号与本地标签一致。用 Python 3.9 或更高版本运行 `python3 scripts/package_release.py`，默认采用本地日期，也可指定 `--date YYYY-MM-DD`。脚本从标签提取源码，生成 Windows 可执行文件、macOS 通用压缩包、含源码的双平台压缩包及 SHA-256 校验文件。上传前核对生成目录与发布标签，在发布草稿中核验四个附件后再公开。

## C++ 滤波与一致性

使用 WASI SDK 35.0 构建内嵌的 WebAssembly，或者使用带 wasm32 目标和 wasm-ld 的 Clang。模块不依赖系统调用和外部库。日常 Go 构建直接嵌入已提交的模块。

```sh
export WASI_SDK_PATH=/path/to/wasi-sdk
./scripts/build_wasm.sh
node --test tests/kernels.test.js
npm test
go build -trimpath -o ImageCombination .
node tests/acceleration.cjs ./ImageCombination /path/to/previous-release
```

提交 C++ 变动时一并提交生成的 web/filters.wasm。禁止使用会重排浮点运算的快速数学编译选项。基准中若成图、蒙版或颜色映射有差异，请先定位差异再发布。复测脚本及测试边界见 [v0.11.0 性能报告](benchmarks/v0.11.0.md)。

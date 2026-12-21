# JMComic 番号下载器

基于 **Electron** 与 [JMComic-Crawler-Python](https://github.com/hect0x7/JMComic-Crawler-Python) 的桌面下载器：把番号按行贴进去，程序会严格按输入顺序逐本下载，实时显示当前本、章节、页数进度，并支持失败重试、安全停止与断点续传。

![界面总览](docs/screenshots/overview.png)

## 功能亮点

- **按序下载**：番号之间逐本处理，上一本结束（成功或失败）后才开始下一本；某一本失败不会挡住后面的番号。
- **多种输入**：支持纯番号、`JM` 前缀、`p+章节号` 以及整段链接；自动去重、忽略空行，无法识别的行会给出提示。
- **清晰进度**：当前本进度环、章节/页数、用时、队列状态一目了然，运行日志可随时回看。
- **失败可重试**：失败或取消的番号保留在队列里，可只重试未完成的部分；已下载的图片会被复用，实现续传补全。
- **安全停止**：停止时等当前页处理完再退出，已下载内容不丢失；进程无响应时超时强制结束。
- **可选设置**：保存目录、图片格式（原图 / JPG / PNG / WebP）、章节并发、图片并发、失败重试次数、HTTP/HTTPS 代理。
- **开箱即用**：打包版本内置 Python 3.14.6 嵌入版与 `jmcomic 2.7.16`，目标机器无需安装 Python 或 Node.js；提供带图标的快捷方式与一键启动脚本，避开系统沙箱 / 临时目录限制。
- **本地优先**：设置与输入自动保存在本机；除下载请求外不会上传任何内容。

## 快速开始

> 如果你是从 GitHub 克隆源码：仓库不包含 `vendor/`、`node_modules/` 和 `dist/`。克隆后请先按下面的「从零安装依赖」装好环境，再用 `启动下载器.cmd` 或 `npm start` 启动；`一键启动.cmd`、`JMComic 下载器.lnk` 以及 zip 解压方式适用于当前已打包目录，或从 Releases 下载的压缩包。

### 方式一：快捷方式 / 一键启动（推荐，无需安装环境）

直接双击下面任意一个（推荐第一个，带应用图标、没有黑框）：

- 项目根目录的 **`JMComic 下载器.lnk`**
- 项目根目录的 **`一键启动.cmd`**
- 或者进入 `dist\win-unpacked\`，双击里面的 **`一键启动.cmd`**

这些入口专门处理了“双击没反应”的两类原因：

- 使用兼容模式（`--no-sandbox`）启动，避免当前环境里 Electron 默认沙箱导致进程启动瞬间退出；
- 把临时目录指向程序旁边的 `.launch-temp`，不依赖系统 `%TEMP%` 是否可写。

如果仍然打不开：请双击 **`一键启动.cmd`**，它会在失败时停住并显示具体错误，把那个窗口截图发给人家即可。

> `JMComic 下载器.lnk` 里记录的是当前文件夹的绝对路径；如果以后把整个项目搬到别处，请改用 `一键启动.cmd`，或在新位置手动给 `dist\win-unpacked\一键启动.cmd` 建一个快捷方式。

> 在普通的 Windows 桌面环境里，也可以直接双击 `dist\win-unpacked\JMComic 番号下载器.exe`；在受限环境（例如某些沙箱 / 远程会话）里请使用上面的快捷方式或 `一键启动.cmd`。

> 早期版本曾使用 NSIS 单文件便携 exe，但它在启动时需要往系统临时目录解压，临时目录不可写时会报 `NSIS Error` 或没有反应，因此已经移除，改为更稳定的“zip 解压 + 一键启动”方案。

### 方式二：解压即用 zip（适合拷贝到其他电脑）

把下面的压缩包拷走并解压：

```text
dist\JMComic-Downloader-1.0.0-win-x64.zip
```

进入解压后的文件夹，双击 **`一键启动.cmd`** 即可，不需要安装 Python 或 Node.js。

### 方式三：从源码启动（已安装 Node.js）

双击项目根目录的 **`启动下载器.cmd`**，或者在项目根目录执行：

```powershell
npm start
```

- 需要 Node.js 20 或更高版本（开发与测试使用 Node 24）。
- 首次启动若缺少 `node_modules` / Electron 运行时会自动安装或补齐。
- 用户数据保存在项目内的 `.userdata` 文件夹。
- 启动脚本会：
  - 自动清除 `ELECTRON_RUN_AS_NODE` 等宿主环境残留变量；
  - 先按 Electron 默认安全模式启动，如果当前环境的 Chromium 沙箱无法初始化（启动瞬间退出），自动以兼容模式（`--no-sandbox`）重试一次并给出提示。

### 从零安装依赖

当前目录已经包含完整的 `vendor/`（Python 运行时与依赖）和打包好的 `dist/`。如果删除了 `node_modules` 或 `vendor`，可以双击 **`安装依赖.cmd`**，或手动执行：

```powershell
npm install
node node_modules\electron\install.js
python -m pip install --target vendor -r requirements.txt
```

> 重新安装 `vendor` 需要 Python 3.14（`jmcomic 2.7.16` 支持 3.10+，但当前 `vendor` 里的二进制扩展是按 Python 3.14 编译的）。项目自带的 `vendor\python\python.exe` 不能被 pip 直接用于安装，请使用系统 Python 3.14。

## 使用说明

### 1. 输入番号

在左侧「番号列表」中每行输入一个番号或链接，队列会实时更新：

| 输入 | 含义 |
| --- | --- |
| `422866` | 下载整个本子 `422866` |
| `JM422866` / `jm-422866` | 同上，带 `JM` 前缀 |
| `p456` / `P456` | 只下载章节（photo）`456` |
| `https://.../album/422866/` | 从链接提取本子番号 |
| `https://.../photo/456/` | 从链接提取章节并只下载这一章 |
| 任意包含数字的文本 | 取最长的数字串作为本子番号（例如 `第2话 350234` → `350234`） |

说明：

- 空行自动忽略。
- 相同类型、相同番号只保留第一次出现的位置（`350234` 与 `JM350234` 视为同一个；`350234` 与 `p350234` 互不冲突）。
- 无法识别的行不会进入队列，提示条会显示忽略数量，鼠标悬停可查看具体内容。
- 在输入框内按 `Ctrl + Enter` 也可以开始下载。

### 2. 队列与顺序

- 点击「保存到」右侧的「选择…」更换保存目录；默认目录为 `下载\JMComic`（Windows 的“下载”文件夹下）。
- 点击 **开始按序下载** 后，按钮会变为「正在下载…」，当前本在右侧首屏大卡片展示，队列中的当前项高亮并显示进度条。
- **番号之间始终逐本按序下载**，队列顺序与输入顺序一致。
- 「更多设置」中：
  - **章节并发**：默认 `1（按序）`，同一本内的章节也按顺序保存；设为 2–4 时同一本的多个章节可以并行，但仍要等上一本全部结束后才开始下一本。
  - **图片并发**：同一章节内的图片并发数，默认 12。
  - **失败重试**：网络请求失败时的重试次数，默认 5 次。
  - **网络代理（可选）**：填写 `http://` 或 `https://` 代理，例如 `http://127.0.0.1:7890`；留空则跟随系统代理设置。
- 图片格式默认「保留原格式」，也可统一转为 JPG / PNG / WebP。

### 3. 结束、失败与重试

- 一轮结束后，顶部卡片显示完成 / 失败 / 用时（取消时还会显示待继续数量）。
- 失败的番号在队列中标记为「失败」，并显示失败原因（如「番号不存在或已失效」「网络请求失败，请检查网络连接、代理设置或稍后重试」「部分章节或图片下载失败」）。
- 失败不会中断后面的番号；整套完成后，未完成（失败、取消、尚未开始）的番号仍保留在队列里，主按钮会变成：
  - 「重试未完成 N 本」：存在失败项时；
  - 「继续下载剩余 N 本」：存在取消或已完成项、且没有失败项时。
- 只重新下载未完成的部分，已完成的番号不会重复下载。
- 每个番号右侧的 `↻` 可以把它单独重新放回队列（对已完成项则是重新下载）；待开始的项右侧 `×` 可将其从队列和输入框中移除。
- 「清除已完成」会把已完成的番号从队列和输入框中清掉，只留下未完成的。
- 「清空输入」会清空整个队列和输入框。

### 4. 停止与续传

- 点击 **停止** 或关闭窗口时，程序会请求下载进程优雅停止：当前页处理完成后退出，并把当前番号标记为「已取消」。
- 若 10 秒内进程仍未退出，会强制结束进程，避免卡死。
- 已下载的页面文件不会删除；下次继续时 `jmcomic` 会跳过本地已存在的图片，只补下缺失部分（断点续传）。
- 部分图片失败时，这个番号会标记为「失败」，但已成功的页面同样保留，重试时会自动续传。

### 5. 输出目录结构

采用 `jmcomic` 的 `Bd / Pname` 规则：

```text
<保存目录>\
  <本子标题>\
    <章节标题>\
      00001.jpg / 00001.webp / ...
      00002.jpg
      ...
```

- 单章下载（`p123`）也会保存在对应本子标题下的章节文件夹中。
- 实际文件名与扩展名由 `jmcomic` 与图片格式设置决定；保留原格式时不会重新编码图片。

### 6. 截图

| 一轮结束（含一个失败项） | 运行日志 |
| --- | --- |
| ![一轮结束](docs/screenshots/after-run.png) | ![运行日志](docs/screenshots/logs.png) |

> 上面两张流程图与日志图使用本地假数据（`tests/fake_vendor`）测试时截取，所以右上角显示 `jmcomic 0.0.0-fake`；正常运行时显示真实版本，例如 `Python 3.14.6 · jmcomic 2.7.16`。第一张总览图使用真实环境截取。

## 常见问题

**右上角显示「运行环境不可用」怎么办？**

点击右上角的状态胶囊会重新检测。请确认以下任意一项可用：

1. 项目内的 `vendor\python\python.exe` + `vendor\jmcomic` 完整（默认打包和当前目录都是这种情况）；
2. 项目根目录存在 `.venv`，且其中安装了 `jmcomic` 及其依赖；
3. 系统 `python` / `py -3.14` 能 `import jmcomic`。

如果提示依赖缺失，可双击 `安装依赖.cmd`，或用 Python 3.14 执行：

```powershell
py -3.14 -m pip install --target vendor -r requirements.txt
```

**为什么程序目录 / 用户数据不在 AppData？**

为了在更多环境下稳定运行并方便迁移，程序会优先使用可写的数据目录：

- `dist\win-unpacked` 与 zip 解压版：exe 同级的 `data\`；
- 源码开发：项目根目录的 `.userdata\`；
- 都不可写时退回 Electron 默认的用户数据目录。

其中 `requests\` 子目录存放运行期间的临时任务文件（每次任务结束会清理对应文件）。使用 `一键启动.cmd` 时还会在程序旁边创建 `.launch-temp\`，作为 Electron 的临时目录；它不影响下载结果，可以随时删除。

**下载很慢或网络请求失败？**

- 禁漫站点在不同网络环境下连通性差异较大，可以换网络、稍后重试，或在「更多设置」里填写可用代理。
- 失败重试次数可在「更多设置」里调高。
- 如果提示需要登录或权限不足：当前界面没有登录入口，只能下载无需账号权限的公开内容。
- 程序已处理 Windows 中文路径下 CA 证书加载失败的问题（自动改用相对 ASCII 路径加载 `certifi` 证书）。

**双击没反应怎么办？**

请双击项目根目录的 **`JMComic 下载器.lnk`** 或 **`一键启动.cmd`**（或 `dist\win-unpacked\一键启动.cmd`），不要直接双击 `dist\win-unpacked\JMComic 番号下载器.exe`——在某些环境里 Electron 的默认沙箱会让它启动即退出，看起来就像没反应。早期的 NSIS 单文件便携 exe 也因为依赖系统临时目录解压而被移除。如果快捷方式 / 一键启动仍然失败，直接双击 `一键启动.cmd` 并把它停住时的黑色窗口截图发给人家即可。

**为什么从命令行启动时先闪退、然后自动又打开了？**

`启动下载器.cmd` / `npm start` 使用的智能启动器会先尝试 Electron 默认安全模式；某些受限环境（例如宿主沙箱 / 某些远程桌面）无法初始化 Chromium 沙箱，进程会立即退出。启动器检测到后会自动用 `--no-sandbox` 兼容模式重启，这是预期行为。普通桌面环境不会触发；不带 Node 的 `一键启动.cmd` 和快捷方式则直接使用兼容模式。

**应用图标在哪更换？**

- `assets/icon-source.png`：你提供的原始图标备份；
- `assets/icon.png`：窗口/任务栏图标；
- `assets/icon.ico`：打包后的 exe 图标；
- `renderer/logo.png`：界面左上角标记与页面 favicon。

更换后重新执行 `npm run dist` 即可让 exe 也使用新图标。

## 项目结构

```text
.
├─ electron/
│  ├─ main.js              Electron 主进程：窗口、环境探测、IPC、下载进程管理
│  └─ preload.js           contextBridge 安全桥接
├─ renderer/
│  ├─ index.html           页面结构
│  ├─ styles.css           界面样式
│  ├─ app.js               界面状态、事件处理、渲染
│  ├─ parser.js            番号解析器（浏览器与 Node 测试共用）
│  └─ logo.png             界面左上角图标
├─ worker/
│  └─ downloader.py        Python 下载 worker：jmcomic 配置、回调、顺序执行、取消
├─ vendor/                 内置依赖：jmcomic 2.7.16、curl_cffi、Pillow、Python 3.14.6 嵌入版等
├─ scripts/
│  └─ start.cjs            智能启动器（清理环境变量、补齐运行时、沙箱兼容回退）
├─ launcher/
│  └─ 一键启动.cmd         打包进 win-unpacked 与 zip 的兼容模式启动脚本
├─ tests/
│  ├─ parser.test.js       番号解析测试
│  ├─ worker.test.js       worker 顺序 / 失败 / 取消测试
│  ├─ e2e.mjs              真实 Electron 窗口端到端测试
│  └─ fake_vendor/         测试用假 jmcomic，不访问网络
├─ assets/                 应用图标（PNG / ICO / 原图）
├─ docs/screenshots/       README 截图
├─ dist/
│  ├─ JMComic-Downloader-1.0.0-win-x64.zip   解压即用压缩包（约 173 MB）
│  └─ win-unpacked/                            已解压可运行版本（内含 一键启动.cmd）
├─ JMComic 下载器.lnk      本机快捷方式（双击启动，带应用图标）
├─ 一键启动.cmd            兼容模式一键启动（无需 Node，控制台窗口保持到应用退出）
├─ 启动下载器.cmd
├─ 安装依赖.cmd
├─ requirements.txt
└─ package.json
```

## 工作原理

1. 界面把用户输入解析为 `{ id, type: 'album' | 'photo' }` 队列（`renderer/parser.js`）。
2. 点击开始后，渲染进程通过 `window.jmApp.startDownload()` 把队列、保存目录和选项交给主进程。
3. 主进程选择一个可用的 Python 解释器（优先项目内置 `vendor/python/python.exe`），写入临时请求文件，用子进程启动 `worker/downloader.py`。
4. worker 构造 `JmOption`，对每个番号依次调用 `jmcomic.download_album(id, option, downloader=..., control=...)` 或 `download_photo(...)`；通过自定义 `JmDownloader` 的 `before_album` / `before_photo` / `after_image` / `after_photo` 回调把进度以 JSON 行事件写到 stdout。
5. 主进程逐行读取事件并转发给渲染进程更新界面；stderr 的堆栈作为「调试」日志显示在运行日志里。
6. 停止时主进程向子进程 stdin 写入 `cancel`，worker 调用 `DownloadControl.cancel()`，`jmcomic` 在安全位置抛出取消异常并退出。

## 开发、测试与打包

```powershell
# 启动（智能启动器）
npm start

# 直接运行 Electron（不走启动器）
npm run start:raw

# 强制兼容模式（--no-sandbox）
npm run start:compat

# 单元 / 集成测试（解析器 + worker，使用假 jmcomic）
npm test

# 真实 Electron 窗口端到端测试（假 jmcomic；需可用的桌面会话）
npm run test:e2e

# 重新安装 Python 依赖到 vendor（需要系统 Python 3.14）
npm run setup:python

# 只生成 dist\win-unpacked
npm run pack

# 打包 Windows x64 zip（自动包含 一键启动.cmd 与内置 Python）
npm run dist
```

测试与验证情况：

- `npm test`：10 项全部通过（输入解析、链接/单章识别、去重；按序下载、单本失败不影响后续、部分图片失败、优雅取消、非法请求处理等）。
- `npm run test:e2e`：通过（真实 Electron 窗口内完成环境检测、输入解析、按序下载、失败项重新排队、停止与继续、日志、清除已完成、设置持久化）。
- 打包版本曾用假数据完成一次窗口内下载冒烟测试并通过；新方案的 zip 解压版、快捷方式与一键启动脚本也已分别实测能正常打开应用窗口（并解析到内置 Python / jmcomic）。
- 真实站点验证：对 `jmcomic 2.7.16` 真实接口成功获取本子信息，并下载完成一个 25 页的单章；中途 1 页网络失败后，第二次运行自动跳过已下载的 24 页，只补下缺失的 1 页并完成（测试产生的临时文件已清理）。
- 端到端测试需要调用本地 HTTP 调试端口并启动 Electron 子进程；如果所在终端有额外的进程限制，请在普通桌面终端运行测试。

打包说明：

- 打包配置位于 `package.json` 的 `build` 字段；使用 `electron-builder` 的 `zip` 目标，`extraFiles` 会把 `launcher\一键启动.cmd` 放进应用根目录，产物名由 `win.artifactName` 指定。不再构建 NSIS 单文件便携 exe，因为它依赖系统临时目录解压，在部分环境下不可靠。
- 本环境使用镜像打包，可参考以下环境变量：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'   # 不做代码签名
npm run dist
```

- 压缩包文件信息（SHA-256）：

```text
D9B670384B4CF85C6AE88A920008AAAAEB002B1FCBE953E215918454F72A8315  dist\JMComic-Downloader-1.0.0-win-x64.zip
```

## 配置与数据文件

- 界面设置（保存目录、图片格式、并发、重试、代理、输入框文本）保存在浏览器 `localStorage` 的键 `jmcomic-downloader-prefs-v1` 中，对应上文的用户数据目录。
- 每次批量任务的主进程请求文件位于 `<用户数据目录>\requests\request-*.json`，任务结束自动删除。
- 不保存任何账号或 Cookie；界面没有登录功能。

## 使用声明

- 本项目只是 [JMComic-Crawler-Python](https://github.com/hect0x7/JMComic-Crawler-Python) 的图形界面封装，不内置任何站点内容、账号或绕过付费/权限的功能。
- 请遵守你所在地区的法律法规以及目标网站的服务条款，仅下载你有权保存的内容，不要一次性批量抓取过多内容给对方服务器造成压力。
- 下载内容的版权归原作者与权利人所有，请勿传播或用于商业用途。
- 图标由使用者提供，仅用于本应用；原图备份见 `assets/icon-source.png`。

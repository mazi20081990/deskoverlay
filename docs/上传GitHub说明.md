# 上传 GitHub 说明（2026-11-26 第三轮）

## 为什么还要手动传

这台机器上的 GitHub 连接器只有**读**权限（推送会返回 403）。所以这一轮仍然走「网页上传」：
把打好的 zip 解压，直接拖进仓库页面即可，不用装 Git。

## 打包文件

```
F:\deskoverlay\DeskOverlay-2026-11-27-b3.zip
```

内含 176 个文件，1.24 MB，已排除：`data-local/`、`data-location.json`、`node_modules/`、`target/`、日志与截图。
（`data-location.json` 是你本机的数据目录指针，属于隐私文件，不进仓库。）

## ⚠ 网页上传有 100 个文件的单次上限

GitHub 网页 `Upload files` 一次拖拽**最多 100 个文件**，超了会报「超过 100 项」直接拦下。
仓库本身没有这个限制，是上传器的一次性限制。

所以分两种情况：

**情况一：仓库里已经有这个项目（只补改动）→ 一次就能传完**

改动过的文件只有 34 个，目录结构已备好在 `F:\deskoverlay\github-upload\`，
把 `frontend`、`tools`、`docs`、`src-tauri` 四个文件夹 + 根目录 3 个散文件拖进去即可。

**情况二：仓库是空的（要传全套 176 个）→ 分两批**

| 批次 | 拖什么 | 文件数 |
|---|---|---|
| 1 | `src-tauri` | 80 |
| 2 | `frontend` + `tools` + `docs` + `scripts` + `.cargo` + 根目录散文件 | 97 |

## 上传步骤

1. 打开仓库页面 → 点 `Add file` → `Upload files`
2. 先拖文件夹，再拖根目录散文件（`.gitignore` 等；根目录文件不能让文件夹带着走，否则路径会多一层）
3. 提交信息写：`第三轮：护眼可辨/天气上表头/诗词整首/电台并进音乐/四个模块整页切换/存储位置设置`
4. 点 `Commit changes`

> 提示：网页上传会按文件逐个比对，**同名文件是覆盖**，不会变成两份，未改动的不受影响。

## 这一轮改动的文件清单

前端

1. `frontend/web/index.html` —— 时钟条加天气容器
2. `frontend/web/css/style.css` —— 表头天气、卡片标签页、诗词整首、电台列表、设置路径、笔记按钮宽度
3. `frontend/web/js/workspace.js` —— 卡片清单（删天气卡、电台并入音乐卡）、四个模块整页模式、音乐卡标签、四象就地浮层
4. `frontend/web/js/app.js` —— 启动时初始化表头天气
5. `frontend/web/js/theme.js` —— 默认跟随系统深浅色 + 一次性迁移
6. `frontend/web/js/eyeCareWeb.js` —— 护眼与情景的色调强度重做（可辨识）
7. `frontend/web/js/utils.js` —— 浮层定位统一处理页面缩放
8. `frontend/web/js/views/poem.js` —— 整首诗（三源接力）
9. `frontend/web/js/views/poison.js` —— 修刷新 bug，加段子/十万为什么两档
10. `frontend/web/js/views/radio.js` —— 新增，电台组件（挂进音乐卡）
11. `frontend/web/js/views/weather.js` —— 新增表头天气渲染
12. `frontend/web/js/views/settings.js` —— 新增「存储」分区（三个路径 + 接口密钥）
13. `frontend/web/js/views/notes.js` —— 导出走设置里的笔记导出位置
14. `frontend/web/js/views/dashboard.js`、`deskorganize.js`、`filetypes.js`、`toast.js` —— 上一轮的文件中心图标与桌面收纳

后端与工具

15. `tools/dev-server.js` —— 桌面文件列表字段、缩略图、改数据目录命令、导出目录、请求超时
16. `tools/lib/config.js` —— `setDataLocation()` 迁移逻辑

文档

17. `docs/TODO-27.md` —— 27 项状态更新 + 剩余清单
18. `docs/问题台账-2026-11-26-第二轮.md`
19. `docs/问题台账-2026-11-26-第三轮.md` —— 本轮 10 条

## 明天在公司电脑接着做

1. 拉下仓库 → 双击 `启动工作台.bat`（或 `node tools/dev-server.js`）
2. 首次会问数据目录，指到公司电脑任意位置即可（`设置数据目录.bat`）
3. 想接着用现在的数据：把 `F:\deskoverlay\data` 整个文件夹拷过去，运行 `设置数据目录.bat -Path "拷贝后的路径"` 指过去
4. 设置 → 存储里填自己的笔记导出目录、天聚数行 Key（十万为什么要用）

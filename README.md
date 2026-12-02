# 野簿 · 现场记录

现场人员用手机离线记录点位观察和位置，回到网络后仍可核对本机留存的日志。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 观察点位 | `site` | 观察点位 | 点位名称、区域名称、路径编号 |
| 步行路线 | `route` | 步行路线 | 起始点位、终止点位、路段长度 |
| 到访记录 | `visit` | 到访记录 | 到访时刻、观察人员、点位名称 |
| 现场气象 | `weather` | 现场气象 | 云量记录、风力等级、观测时刻 |
| 地表记录 | `surface` | 地表记录 | 地表类型、覆盖程度、观测范围 |
| 采样标记 | `sample` | 采样标记 | 样点编号、采样深度、采样方法 |
| 随手笔记 | `note` | 随手笔记 | 记录地点、观察主题、记录人员 |
| 定位记录 | `location` | 定位记录 | 定位时刻、经纬坐标、定位精度 |
| 照片索引 | `photo` | 照片索引 | 拍摄对象、拍摄时刻、来源设备 |
| 手绘草图 | `sketch` | 手绘草图 | 草图名称、绘制范围、绘制时刻 |
| 物种观察 | `species` | 物种观察 | 物种名称、个体数量、活动迹象 |
| 路况异常 | `hazard` | 路况异常 | 道路名称、通行状况、发现时刻 |
| 随行器材 | `gear` | 随行器材 | 器材编号、校准时刻、电量记录 |
| 草稿整理 | `draft` | 草稿整理 | 草稿标题、修改时刻、对应点位 |
| 日志复核 | `review` | 日志复核 | 记录编号、复核人员、修订说明 |
| 行程汇编 | `bundle` | 行程汇编 | 行程名称、覆盖日期、汇编人员 |
| 交付记录 | `exportlog` | 交付记录 | 导出范围、接收人员、交付时刻 |
| 班次交接 | `shift` | 班次交接 | 出发人员、接替人员、交接地点 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `field-notebook:entries` 这一项，或调用 `resetModule(模块)`。

## 工作台使用

移动入口 /desk/index.html（根路径 `/` 会自动跳转到该入口）。使用 HTTPS 或 localhost 首次在线打开。草稿存于 localStorage（键 `field-notebook-draft`），确认的日志与日志复核结果存于 IndexedDB（`field-notebook-v1`：`observations`、`reviews` 两个对象仓库）。支持定位、离线重开（Service Worker 预缓存）及 JSON 导出，数据按设备及站点保留。

### 草稿中断续做与受理对账

- 每条草稿在建立时生成稳定编号 `id`，该编号同时作为第一次保存尝试的观察保存编号；首次点击保存时固定 `created`（观察时刻），之后重试或重复保存都沿用，不会被刷新。
- 保存时先把 `phase: "saving"` 的意图写入 localStorage，再把记录写入 IndexedDB；写入成功后立即把活动草稿轮转成新的空草稿。若在“已写入、成功提示/草稿清理前”退出，重开时启动对账：
  - 草稿编号能在 `observations` 中找到同编号记录 → 显示“退出前的保存已经受理”面板，列出原保存编号、原观察时刻与坐标；表单保留原内容供核对，此时再次“保存到本机”是幂等核对，直接返回原记录，**不覆盖时刻/定位、不新增记录**。
  - 找不到同编号记录 → 说明上次写入未落地，草稿仍处于可编辑状态，可继续填写并保存，沿用同一编号与观察时刻。
- 仍在编辑的草稿只存在于 localStorage，不会进入“本机日志”列表，也不会出现在“导出日志”下载的 `field-notebook.json`（该文件始终是已受理观察记录的 JSON 数组）。
- 关页前已填入的点位、笔记和定位会在 `input` 与 `pagehide`/`visibilitychange` 时落盘，重开后原样恢复、可继续编辑。

### 日志复核

- “日志复核”区的观察下拉只列出 IndexedDB 中已受理、带保存编号的观察；每条日志项也有“用此记录复核”入口。
- 完成复核会在 `reviews` 仓库写入复核结果，其中 `observationId` 原样引用所核对观察的保存编号，并在复核列表中以 `data-observation-id` 展示。
- 仍在编辑的草稿没有可用编号，不会出现在复核选择中；直接以草稿编号调用复核也会被拒绝（`DRAFT_NOT_ACCEPTED`），草稿保存受理后才会取得自己的编号并可被复核。

 desk 端为零构建原生 ES 模块：`public/desk/main.js` 负责界面编排，`public/desk/notebook.js` 是本地数据与对账/复核规则，`public/desk/client.js` 是 DOM 辅助；改动静态资源后需同步更新 `public/desk/sw.js` 的预缓存清单与缓存版本号。页面还暴露了只读自动化钩子 `window.FieldNotebook`（`ready`、`observations()`、`reviews()`、`currentDraft()`、`addReview()`）。

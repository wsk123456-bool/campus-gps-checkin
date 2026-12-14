# 校园多任务位置签到系统

这是一个原生 HTML、CSS、JavaScript 编写的班级位置签到系统。管理员可以创建多个互相独立的一次性签到任务，每个任务分别设置名称、起止日期时间、定位坐标和允许半径。任务不会自动重复，每天由管理员手动创建当日任务。学生选择一个任务签到，同一个学号在一个任务里只能签到一次，但在不同任务里可以分别签到。

## 功能

- 管理员密码登录
- 新建多个独立签到任务
- 每个任务单独设置名称、开始日期时间、结束日期时间、中心经纬度和允许半径
- 删除作废任务时同步删除该任务全部签到记录
- 任务到期结束后永久不能再提交签到
- 查看每个任务对应的签到名单、签到时间、定位坐标、定位精度和距中心距离
- 按任务、日期筛选，按学号或姓名搜索，导出当前任务 CSV
- 同任务重复签到拦截，不同任务互不干扰
- 不在任务时间、超出任务位置范围、定位失败分别给出不同提示
- 定位失败时可填写手动报备，并在后台单独标记
- 手机和 QQ、微信内置浏览器适配
- 生产数据写入飞书多维表格
- Netlify 演示模式使用 Netlify Blobs 持久化，不依赖银行卡

## 项目结构

```text
campus-gps-checkin/
├─ server.js                     Node.js HTTP 服务与任务接口
├─ storage.js                    Netlify Blobs 与飞书存储适配
├─ package.json
├─ netlify.toml                  Netlify 配置
├─ netlify/functions/api.js      Netlify Function 入口
├─ Dockerfile
├─ .env.example
└─ public/
   ├─ index.html                 学生签到页
   ├─ admin.html                 管理员页面
   ├─ styles.css
   ├─ app.js
   └─ admin.js
```

## 本地运行

需要 Node.js 18 或更高版本。

```bash
npm install
# 把 .env.example 复制为 .env
npm start
```

打开：

```text
学生页：http://localhost:3000/
管理员：http://localhost:3000/admin.html
```

本地演示管理员密码来自 `.env` 的 `ADMIN_PASSWORD`，示例值为 `demo1234`。本地直接运行时任务数据只保存在内存中；部署到 Netlify 后，`MOCK_MODE=true` 会使用 Netlify Blobs 持久保存任务和记录。

## 管理员创建任务

登录管理员页面后填写：

- 签到名称
- 开始日期时间，例如 `2026-12-14 08:00`
- 结束日期时间，例如 `2026-12-14 08:30`
- 签到中心纬度和经度
- 允许半径，单位米

点击“创建签到任务”后，任务列表会立即出现新任务，每个任务都有独立 ID。管理员可以在任务列表点击“删除”，确认后任务和对应的全部签到记录会一起删除。

任务只生效一次，不会每天自动重复；第二天需要管理员重新创建当天任务。结束时间必须晚于开始时间。

## 飞书多维表格

正式使用时建议创建两张表：一张存任务配置，一张存签到记录。

### 任务配置表

表头全部使用“文本”类型：

| 字段名 | 用途 |
| --- | --- |
| 任务ID | 系统生成的唯一 ID |
| 任务名称 | 管理员填写的名称 |
| 开始时间 | `YYYY-MM-DDTHH:mm` |
| 结束时间 | `YYYY-MM-DDTHH:mm` |
| 中心纬度 | 定位中心 |
| 中心经度 | 定位中心 |
| 允许半径米 | 范围半径 |
| 创建时间 | ISO 时间 |

### 签到记录表

表头全部使用“文本”类型：

| 字段名 | 用途 |
| --- | --- |
| 任务ID | 关联签到任务 |
| 任务名称 | 方便直接查看 |
| 日期 | `YYYY-MM-DD` |
| 签到时间 | `HH:mm:ss` |
| 学号 | 学生输入 |
| 姓名 | 学生输入 |
| 纬度 | 浏览器定位 |
| 经度 | 浏览器定位 |
| 定位精度米 | GPS 精度 |
| 距中心米 | 服务端重新计算 |
| 状态 | `正常` 或 `手动报备` |
| 备注 | 手动报备说明 |
| 设备信息 | User-Agent 摘要 |

### 飞书配置

1. 在 https://open.feishu.cn/ 创建企业自建应用。
2. 取得 App ID 和 App Secret。
3. 开通多维表格权限 `bitable:app`。
4. 发布应用版本并等待管理员审核。
5. 把应用添加为两张多维表格的可编辑协作者。
6. 填入 `.env` 或 Netlify 环境变量：

```dotenv
MOCK_MODE=false
FEISHU_APP_ID=cli_xxx
FEISHU_APP_SECRET=xxx
FEISHU_APP_TOKEN=多维表格AppToken
FEISHU_TABLE_ID=签到记录表ID
FEISHU_TASK_TABLE_ID=任务配置表ID
```

如果字段名不同，通过 `.env.example` 中的 `FEISHU_FIELD_*` 和 `FEISHU_TASK_FIELD_*` 修改。

## Netlify 部署

仓库包含 `netlify.toml`，安装依赖后执行：

```bash
npx netlify-cli deploy --prod --dir=public --functions=netlify/functions
```

需要设置 `NETLIFY_AUTH_TOKEN`，并关联站点。

环境变量：

- `MOCK_MODE=true`：演示模式，使用 Netlify Blobs 保存数据，不需要飞书。
- `MOCK_MODE=false`：生产模式，任务和记录写入飞书多维表格。
- `ADMIN_PASSWORD`：管理员密码。
- `SESSION_SECRET`：至少 16 位随机密钥。
- `MAX_GPS_ACCURACY_METERS`：前端提示定位误差过大，不参与硬性拦截。

注意：Netlify 免费账户不能把单个变量设为仅 functions 范围的 secret，因此变量会保存在 Netlify 站点后台，但仍不会进入浏览器。正式使用请设置强管理员密码。

## 校验规则

- 学生在页面选择任务后提交 `taskId`
- 服务端按 `taskId` 找到对应任务
- 服务端重新判断任务时间
- 服务端用 Haversine 公式重新计算距离
- 服务端按“任务ID + 学号”判断是否签到过
- 不同任务使用不同记录键或不同 `taskId`，所以同一用户可在每个任务各签到一次
- 手动报备仍需满足任务时间，并记录为“手动报备”
- 定位失败、超时、权限被拒绝、位置不符、时间不允许都会显示不同提示

## 数据限制

- 浏览器 GPS 可以被模拟，本系统适合日常班级考勤，不适合高安全等级场景。
- Netlify Blobs 演示模式使用条件写入防止同一任务重复签到。
- 飞书多维表格没有原生的唯一约束，服务端会先检查并加条件写入保护；若要在多个独立服务器上部署，建议只保留一个运行实例，或增加数据库唯一约束。

## QQ 无法定位

QQ 内置浏览器可能拒绝网页定位。页面会在定位被拒绝后显示处理步骤：

1. 在手机设置中允许 QQ 使用位置信息。
2. 返回页面重新定位。
3. 若仍被拒绝，点击“复制本页网址”，到手机自带浏览器或 Chrome 中打开并允许定位。

管理员创建任务时不要使用 `0, 0` 作为中心点。服务端现在会拒绝经纬度同时为 0 的任务。

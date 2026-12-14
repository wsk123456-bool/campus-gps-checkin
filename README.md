# 校园位置签到系统

这是一个不依赖前端框架的班级每日签到项目。学生页面获取浏览器 GPS，管理员页面查看记录并导出 CSV。签到数据写入飞书多维表格，服务端本身不保存数据库。

## 项目结构

```text
campus-gps-checkin/
├─ server.js              Node.js 服务、飞书 API、签到校验
├─ package.json
├─ .env.example
└─ public/
   ├─ index.html          学生签到页
   ├─ admin.html          管理员页面
   ├─ styles.css
   ├─ app.js
   └─ admin.js
```

签到流程是：

```text
微信/浏览器 -> 本项目的 Node 服务 -> 飞书多维表格
```

飞书密钥只放在服务器环境变量中，不会进入前端代码。

## 先本地运行

需要 Node.js 18 或更高版本。

1. 把 `.env.example` 复制为 `.env`。
2. 保持 `MOCK_MODE=true`，先体验页面。
3. 在项目目录执行：

```bash
npm start
```

4. 打开：

```text
学生页：http://localhost:3000/
管理员：http://localhost:3000/admin.html
```

演示模式默认管理员密码是 `demo1234`，也可以用 `.env` 中的 `ADMIN_PASSWORD` 覆盖。mock 数据只放在内存里，服务重启后会清空，只适合测试页面。

## 创建飞书多维表格

### 1. 创建自建应用

1. 登录飞书开放平台：https://open.feishu.cn/
2. 创建“企业自建应用”。
3. 在应用凭证页面取得 `App ID` 和 `App Secret`。
4. 在权限管理中开通多维表格读写权限，通常搜索并开通 `bitable:app`。
5. 创建版本并发布应用，等待企业管理员审核通过。

### 2. 创建多维表格

新建一个多维表格，表头必须包含以下列。建议全部使用“文本”类型，避免数值、日期格式导致 API 读写不一致。

| 字段名 | 用途 |
| --- | --- |
| 日期 | `YYYY-MM-DD` |
| 签到时间 | `HH:mm:ss` |
| 学号 | 学生输入 |
| 姓名 | 学生输入 |
| 纬度 | 浏览器定位结果 |
| 经度 | 浏览器定位结果 |
| 定位精度米 | GPS 精度 |
| 距中心米 | 服务端重新计算 |
| 状态 | `正常` 或 `手动报备` |
| 备注 | 手动报备说明 |
| 设备信息 | User-Agent 摘要 |

如果你改了字段名，必须同步修改 `.env` 中的 `FEISHU_FIELD_*`。

### 3. 取得 App Token 和 Table ID

打开多维表格，地址一般类似：

```text
https://example.feishu.cn/base/ABC123?table=tblXYZ&view=vew123
```

- `/base/` 后面、`?` 前面的 `ABC123` 是 `FEISHU_APP_TOKEN`
- `table=` 后面的 `tblXYZ` 是 `FEISHU_TABLE_ID`

### 4. 把应用添加到表格

在多维表格的分享或更多菜单中，使用“添加文档应用”之类的入口，把刚才的自建应用添加为可编辑协作者。不同版本飞书客户端入口名称可能略有差异，核心是给这个应用读写这张表的权限。

完成后把 `.env` 改成：

```dotenv
MOCK_MODE=false
FEISHU_APP_ID=cli_xxx
FEISHU_APP_SECRET=xxx
FEISHU_APP_TOKEN=xxx
FEISHU_TABLE_ID=tblxxx
```

重新执行 `npm start`。

## 修改签到中心点

修改 `.env`：

```dotenv
CENTER_LAT=31.2304
CENTER_LNG=121.4737
ALLOWED_RADIUS_METERS=100
```

- `CENTER_LAT`：中心点纬度
- `CENTER_LNG`：中心点经度
- `ALLOWED_RADIUS_METERS`：允许半径，单位米

修改后重启服务。

获取坐标的方法：在手机地图软件中长按目标地点，查看经纬度。不要把纬度、经度写反。

## 修改签到时间

```dotenv
TIME_ZONE=Asia/Shanghai
CHECKIN_START=07:30
CHECKIN_END=09:00
```

时间使用 24 小时制。当前版本要求开始时间早于结束时间，不支持跨午夜。

服务端会再次判断时间、距离和重复签到。即使有人修改前端代码，也不能绕过这些服务端规则。

## 管理员页面

访问：

```text
https://你的域名/admin.html
```

功能包括：

- 密码登录
- 按日期筛选
- 学号或姓名搜索
- 查看正常签到和手动报备数量
- 导出当前筛选结果为 CSV

管理员登录状态只保存在当前浏览器的 `sessionStorage` 中，关闭标签页或点击退出后失效。

## 微信内使用与部署

浏览器 GPS 在公网环境必须使用 HTTPS。微信内访问 `http://局域网IP` 通常无法正常定位。

推荐部署方式：

1. 云主机或学校服务器 + Nginx + HTTPS 证书
2. Render、Railway 等支持 Node.js 的平台
3. 临时测试可使用 Cloudflare Tunnel，把本机 3000 端口映射为 HTTPS 地址

如果使用 Render/Railway：

- 启动命令：`npm start`
- Node 版本：18 以上
- 把 `.env` 中的变量逐项填入平台环境变量
- 不要上传真实 `.env` 到公开仓库

仓库内的 `render.yaml` 已提供 Render Blueprint 配置。首次部署时先保持 `MOCK_MODE=true`，设置管理员密码和中心点后即可打开页面测试。确认页面正常后，再把 `MOCK_MODE` 改为 `false`，填入四项飞书配置，并重新部署。

如果使用 Nginx，核心反代配置示例：

```nginx
server {
    listen 443 ssl;
    server_name checkin.example.com;

    ssl_certificate /path/fullchain.pem;
    ssl_certificate_key /path/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
```

正式使用时请只运行一个实例。程序内部对同一学号使用了临时并发锁，但没有数据库唯一索引；多实例同时运行仍可能出现极短时间内的重复请求竞争。

## 容错与限制

- 定位超时：提示用户刷新定位或改用手动报备。
- 定位失败：自动展开备注框，要求填写原因。
- 超出半径：前端提示并引导手动报备。
- 服务端复核：时间、距离、重复签到在服务端再次检查。
- GPS 可能被模拟或伪造。本系统适合日常班级考勤，不应作为高安全等级的唯一凭证。
- 手动报备在后台单独标记，方便老师核查。

## 常见问题

### 微信里一直无法定位

先确认页面是 HTTPS，不是局域网 HTTP 地址。然后在微信的隐私或系统设置中允许位置权限。

### 飞书接口报错

依次检查：

1. 自建应用是否已发布并审核通过
2. 是否开通多维表格读写权限
3. 是否把应用添加为多维表格协作者
4. `FEISHU_APP_TOKEN` 和 `FEISHU_TABLE_ID` 是否取对
5. 表头字段名是否与 `.env` 完全一致

### 如何防止同一学号重复签到

服务端在写入前读取当天记录，按学号判断一次；同时用进程内锁防止短时间内重复提交。不要把服务扩成多个实例。

### 如何修改数据保存位置

只需要换掉 `listAllRecords()` 和 `createRecord()` 中的存储实现。前端和校验逻辑不需要改。

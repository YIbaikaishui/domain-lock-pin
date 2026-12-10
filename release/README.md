# 标签防跳出锁 · Domain Lock Pin

**解决的问题**：你把一个标签当"工作台"用——搜索结果页、文档、仪表盘、网课——结果在里面点了个链接，整个页面被冲走了，只能一路后退。这个插件让标签钉在它自己的网站上：点到外站链接时，**当前页自动弹回原位，链接开到新标签**。

## 安装（3 步，约 1 分钟）

1. 解压 zip 包（如果还没解压）
2. 打开 Chrome / Edge，地址栏输入 `chrome://extensions`（Edge 是 `edge://extensions`）回车
3. 打开右上角的「开发者模式」，点左上角「加载已解压的扩展程序」，选择解压出来的文件夹

装好后右上角工具栏出现一个紫色锁图标，建议用图钉固定在工具栏上。

## 日常怎么用

**方式一：自动锁（默认开启）**
凡是你在浏览器里「固定」的标签（右键标签 → 固定），自动锁在固定时所在的网站上。适合把仪表盘、网课、文档站固定成"永远在那"的标签。

**方式二：手动锁（更常用）**
点右上角的锁图标 →
- 「Lock this tab」：只把当前标签锁在这个网站
- 「Lock domain」：这个域名的所有标签都锁
- 想解锁就再点一次开关

**白名单（SSO / 登录跳转不会被打断）**
登录常用 Google / Apple ID 之类会跳到别的域名，把 `accounts.google.com` 这类域名加进「ALLOWED DOMAINS」，跳转不受影响。

**子域名开关（默认开）**
`docs.example.com` 和 `example.com` 算同一个站，不会误伤。

## 典型场景

- 搜索页被点开的结果"吃掉"：锁住搜索结果标签，结果自动开新标签
- 看文档时手滑点到外链：文档页弹回来，外链开新标签
- 网课页面点到广告：课程页弹回来

## 数据与隐私

- 只存一份你自己的开关和白名单配置（`chrome.storage.local`）
- 无后端、无账号、无网络请求、不上传任何数据

---

## 开发者

TypeScript · Vite · Vitest · Chrome Extension Manifest V3。

```sh
npm install
npm test        # Vitest: domain matching, subdomain/whitelist rules, redirect decisions
npm run typecheck
npm run build   # 产出 dist/
```

防循环设计：同一"标签+目标"短时间内只处理一次；被拦下的目标不会成为新的"基线网址"，所以不会出现重定向死循环。

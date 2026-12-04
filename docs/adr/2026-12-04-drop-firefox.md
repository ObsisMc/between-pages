# 不再支持 Firefox，浏览器测试只跑 Chromium 与 WebKit

- 状态：已实现
- 日期：2026-12-04
- 决策者：Ray
- 范围：技术栈
- 关联：依赖 ADR-0006；取代 diary-collaboration-kernel 的D7 浏览器要求与阶段 3 完成条件中的 Firefox

应用只承诺在 Chromium 系浏览器（Chrome、Edge）和 Safari（WebKit）上可用；Firefox 不再是支持的浏览器，浏览器测试不再在 Firefox 里跑。IndexedDB 与 Web Locks 的要求、缺少 Web Locks 时只读的规则不变，Firefox 打开时也照这条规则处理，不另加提示。

## 背景与问题

[diary-collaboration-kernel](./2026-10-26-diary-collaboration-kernel.md) D7 把 Firefox 96+ 列进浏览器要求，阶段 3 完成条件要求在 Chromium、Firefox、WebKit 三个引擎通过验收，CI 的 `e2e` 任务因此在三个引擎里跑全部浏览器测试。

两人实际用的是 iPhone 上的 Safari（主屏幕 PWA）和电脑上的 Chrome，没有人用 Firefox。2026-12-01 到 12-03 的 CI 失败里，Firefox 一项单独占了不少（日期页 D7 用例 15 次、未读跳转 4 次），每次排查都要花时间，却不对应任何一个真实用户。Ray 2026-12-04 决定不再支持 Firefox。

## 决策依据

1. 支持范围跟着真实用户走：两个用户只用 Safari 和 Chrome（Ray，2026-12-04）。
2. 每个支持的引擎都要一直跑测试、一直排查它特有的失败；Firefox 那份成本换不来任何用户。
3. 留下的两个引擎正好是用户用的：WebKit 对应 iPhone 上的 Safari，Chromium 对应电脑上的 Chrome。

## 决策

### D1：支持的浏览器是 Chromium 系与 Safari

支持的浏览器是 Chrome/Edge 69+ 与 Safari 15.4+。其余浏览器（包括 Firefox）可能能用，但不保证、不测试；它们照样适用 kernel D7 的规则：没有 Web Locks 就只读并提示升级。不针对 Firefox 加提示或拦截。

### D2：浏览器测试只在 Chromium 与 WebKit 里跑

`playwright.config.ts` 只有 `chromium`、`webkit` 两个 project，本地 `npm run test:e2e` 与 CI 的 `test:e2e:all` 跑同样的两个引擎；CI 只安装这两个浏览器。冻结的 `prototypes/` 不改，它的浏览器套件仍按原样带 Firefox，只在手动运行时用到。

## 不变量

1. 正式浏览器测试的引擎是 Chromium 和 WebKit：本地与 CI 跑的是同一组，任何一个用户在用的引擎都不能从中去掉。

## 备选方案

| 方案 | 优势 | 否决理由 |
| --- | --- | --- |
| **继续三引擎**（kernel D7、阶段 3） | 覆盖面最大 | 没有用户用 Firefox，成本白花（依据 1、2） |
| **Firefox 保留在 CI，失败不算** | 还能看到 Firefox 的情况 | 结果没人看，一个总是黄的任务只会让人忽略真正的失败 |
| **Firefox 打开时提示不支持** | 用户知道为什么可能出问题 | 两个用户都不用 Firefox，提示没有读者；Ray 2026-12-04 把它放在范围之外 |

## 风险与代价

- 以后如果有人用 Firefox，只在 Firefox 出现的问题不会被测试发现，要等用户报告。
- kernel 阶段 3 完成条件里"Firefox 通过"的那部分不再要求，历史上的 Firefox 通过记录保留，不再更新。

## 验证

- 实现（2026-12-04）：`playwright.config.ts` 去掉 `firefox` project，`.github/workflows/ci.yml` 的 `e2e` 任务只安装 Chromium 与 WebKit，`docs/testing.md`、`AGENTS.md` 的说明同步。
- 检查：不变量 1 由 `playwright.config.ts` 本身与 CI 运行结果体现（CI 的 `e2e` 只列出 `[chromium]`、`[webkit]` 用例）。

## 补充信息

- 重新评估条件：两人中有人开始用 Firefox，或应用开放给更多用户。
- 来源：Ray 2026-12-04（"firefox 浏览器我不打算支持了"）。

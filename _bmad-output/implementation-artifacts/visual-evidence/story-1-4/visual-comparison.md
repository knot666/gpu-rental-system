# Story 1.4 市场 V4 对比

浏览器 Chromium、1280×800 与 655×800；浅色及深色主题；学生工作区正式 `/student/market` 对照原始 `console-visual-v4.html` 的 `market()`。截图由 `tests/browser.catalog.test.mjs` 在同次运行、同视口与主题生成。

| 条件 | V4 | 正式页 | 差异及处理 |
| --- | --- | --- | --- |
| 1280 浅色 | `student-v4-market-light-1280x800.png` | `student-react-market-light-1280x800.png` | 布局、导航、筛选条、四维色、售罄紫色行与间距继承 V4；正式页增加本人基础额度/占用/余额横行，快照为数据库时间。 |
| 1280 深色 | `student-v4-market-dark-1280x800.png` | `student-react-market-dark-1280x800.png` | 维持 V4 深色令牌和四维语义；余额与快照依真实数据变化。 |
| 655 浅色 | `student-v4-market-light-655x800.png` | `student-react-market-light-655x800.png` | 维持 V4 窄屏导航及列表换行。 |
| 655 深色 | `student-v4-market-dark-655x800.png` | `student-react-market-dark-655x800.png` | 保留售罄与基础资源可读；实际余额/配额取真实状态。 |
| 655 浅色无匹配 | `student-v4-market-empty-light-655x800.png` | `student-react-market-empty-light-655x800.png` | 相同搜索词和空态；清除筛选保留。 |
| 655 浅色售罄详情 | V4 的“选择服务器”进入未开放的购买选配流程 | `student-react-market-detail-sold-light-655x800.png` | 正式页仅展示当前四维、价格版本、无卡示例价和快照，不模拟购买。按已批准交易门槛关闭写路径。 |

**数据差异：** V4 固定显示 1650.00 币、基础 2 + 临时 2、模拟实例占用；正式测试学生无发放余额与订单，故显示 0.00 币、基础 2、已占 0。受控服务器的四维基线与 V4 相同，截图中的价格为数据库已生效版本。实际快照时刻会随运行变化，旧快照不承诺成交。正式行把“选配资源/创建独立无卡”改为“查看服务器”，避免误导为可购买；详情仅只读。未对 V4 布局与视觉令牌重新设计。

**人工待审：** 该差异记录供集中独立评审和人工视觉审核；读屏实际听读未执行。

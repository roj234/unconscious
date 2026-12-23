# mdstream - Fast incremental renderer for LLMs' markdown

> v2.0 版本已全面重写，抛弃了原先过度复杂且非完全原创的状态机架构；代码更少，更快，更简洁！

基于状态机、贪婪匹配和回退的真流式 markdown 解析器，特别适合 LLM 输出

## 优点
- **事件驱动**：无需额外的 Sanitizer 即可在渲染侧过滤属性；可以直接增量更新 DOM，而不必反复生成整篇 HTML。
- **丰富的接口和配置**：支持关闭折行，自定义 HTML 标签的语义，甚至在渲染层应用中间件
- **高性能**：可能是世界上最快的纯 JavaScript 流式 markdown 解析器，甚至流式解析比非流解析器的全量输入更快（足够长的文档比 marked 快 40%），详见下表
- **无 DoS 风险**：虽然使用了诸多正则表达式，但它们在最坏输入下都是线性时间。回退代码也有内部限制
- **正确加粗/斜体下面的字符串**，它们经常出现在LLM的中文回复中
  - 这就是**“我得到吨”**与商业**“比比拉布”**的典型差异。
  - 这就是*开源“我得到吨”*与**商业“比比拉布”**的典型差异。
  - 这不符合 CommonMark 规范，许多库都不支持或需要插件，并可能降低性能
- **乐观增量渲染**：例如，模型正在生成：

  > 这是一个**非常重要

  传统解析器认为输入已结束；直到模型输出闭合的 `**`，两个星号才会消失，文字突然加粗，甚至引起重新换行和布局抖动。

  mdstream 会直接加粗（乐观预测）：

  > 这是一个**非常重要**

  `**` 到达时，已渲染的文字不发生变化；预测不成立时，解析器撤销匹配，并局部重新解析。

  流式场景下，传统全量解析在语法**正确**（闭合）时发生布局抖动，mdstream 在语法预测**错误**时发生抖动。

## 缺点
- 规范支持不完整；针对 LLM 输出而不是人写的 markdown 优化
  - 不支持松散列表、单行嵌套列表、Setext 和引用等语法
  - 复杂场景的加粗和斜体与规范存在差异
- 项目不包含公式和语法高亮的增量渲染
  - 公式可使用我的 deltatex 包，或自行 KaTeX 全量解析，因为一般不长
  - [真实场景](https://github.com/roj234/ai-chat/blob/main/src/markdown/renderer.js)基于 `hljs` 实现（没那么准的）启发式语法高亮，`shiki-stream` 有类似能力，但体积和性能都是问题。
    - 它存在大量工程取舍，且强依赖我的Web框架，因此暂时不会独立成 hlstream 或类似包

## 使用方法

见 `dom.js`， `html.js` 和 `index.html`，IDE可以自动更新这些文件，省得我自己维护文档  
上述渲染器的设计用途是复制到自己的项目里作为模板，而不是直接让你导入，**参考实现不解析公式和语法高亮**。  


- `write(chunk)` 追加**新片段**。例如 `write('abc')`、`write('de')`。
- `rewind(count)` 尽力回退末尾 count 个字符，返回 false 时需要调用方重新解析
- `end()` 结束解析器。不支持复用。

选项和接口见[类型声明](types/index.d.ts)。

注意：

- 未完成的节点可能被撤回，在收到`commitToken`前不要对节点执行复杂操作避免浪费。
- `discardToken(type, depth)` 传 nullish 时撤销栈顶节点及其内容。`depth >= 0` 时只移除祖先的包装，保留其内容和仍打开的后代。
   - 例如栈为 `PARAGRAPH → span → b` 时，`discardToken(PARAGRAPH, 2)` 后栈为 `span → b`，此设计主要服务于 HTML 解析。
- 当行内嵌套达到 32 层，或大量失败候选导致同一后缀反复重放时，解析器将受影响范围内的标记作为文本处理，避免异常输入耗尽时间。
- DOM渲染器请做rAF节流避免浪费，但不需要 throttle，它真的很快！
- 渲染自定义 HTML 元素时建议配置**元素类型集合**
- 本项目不支持插件，无法自定义 markdown 语法（当然你可以 fork）

详见下方性能对比表格

## 预览与测试

在本目录执行 `python -m http.server 8000`，访问 http://localhost:8000/ 体验。

- `npm test` 运行项目用例，包括分块、事件协议、局部回退与中间快照。
- `npm run test:all` 另含全部 652 个 CommonMark 0.31.2 示例。由于规范差异和未解决的问题，目前仅 405 通过。
- `npm run bench` 运行性能基准，需要先在 bench 目录安装依赖。

## 当前实现

| 模块                     | 职责                                                        |
|------------------------|-----------------------------------------------------------|
| [parser.js](parser.js) | 输入游标、CR/LF 分行、引用深度、列表缩进和当前块。行首确定后将新增内容交给当前块，代码围栏按写入批次发送。 |
| [source.js](source.js) | 输入文本缓冲，避免永久持有字符串引用和ConString的合并开销。 |
| [inline.js](inline.js) | 当前段落、标题或表格行的行内上下文。按栈顶处理字符，保留尚未确定的前缀，失败时撤销当前节点并回退。 |
| [table.js](table.js)   | 校验分隔行和表头列数，按行处理首尾管道、列数、对齐和补空。数据行只响应行内解析器在最外层发现的管道符。 |
| [syntax.js](syntax.js) | 无状态的属性、链接目标、转义与强调边界判断 |
| [tokens.js](tokens.js) | 公共常量 |
| [html.js](html.js)     | 参考字符串渲染器。 |
| [dom.js](dom.js)       | 参考 DOM 渲染器（实际使用时，应过滤 HTML 属性）。 |
| [text.js](text.js)     | 参考纯文本渲染器（**这个导出了，比 `remove-markdown` 好用**）。 |
## 性能测试; Node 24; Windows 10

选取三种不同的解析方式作对照。全量和多段使用本文档的前 10000 字符；全量一次写入，流式每次 8 个字符，模拟 LLM 输出。长单段使用等长的单行文本，同样每 8 字符一块。  
表中为整篇累计耗时，括号内为耗时相对 mdstream 的倍数，越小越快。预热后测 7 批，取每批单篇耗时的中位数。[测试脚本](bench/run.mjs)  
绝对耗时基于开发者电脑，不具备对比价值；  
测试未使用 DOM，而是直接生成字符串/token序列，可能比真实 DOM 环境慢；  

| 解析器 | 全量写入 | 多段流式 | 长单段流式 |
|---|---:|---:|---:|
| mdstream 2.3.0 | 0.538 (1.00×) | 1.121 (1.00×) | 0.741 (1.00×) |
| @paulrichez/streaming-markdown 0.3.2 | 1.037 (1.93×) | 1.122 (1.00×) | 0.924 (1.25×) |
| @pierre/words 0.3.0 | 0.049 (0.09×) | 47.522 (42.40×) | 15.593 (21.03×) |
| marked 18.4.2 | 1.064 (1.98×) | 593.910 (529.89×) | 238.999 (322.33×) |

- mdstream 使用 html.js 渲染器。
- `streaming-markdown` 没有 HTML 渲染器，在测试中仅消费 token，不构建 DOM。此外它虽然乐观，但不支持撤销生成的 token，
- `@pierre/words` 使用 WASM，全量调用 `renderToHtml`，流式向 `createHtmlSession().render` 传入累积文本。
- `marked` 每块到达时重解析已收到的全文。

### 也许更好的选择 `@pierre/words`

> 可能是世界上最快的能在浏览器里运行的 markdown 渲染器

优点（mdstream 同样支持！）：
- 乐观解析，增量更新DOM，还有选项可以开启`比比拉布`模式
- 对 CommonMark 规范的支持非常好（652个示例只有几个失败），比我的 62% 好太多了，仅次于全过的 `micromark`
- 内置元素属性和HTML标签过滤，支持自定义元素，href转义，不需要额外的 Sanitizer

缺点：
- 体积大
- API 不够底层，不提供事件，不支持撤销；无法实现*将元素本身变成回调，而不出现*等依赖精确语义的功能
- 流式性能主要靠 WASM 够快

### bundle size
使用 esbuild 0.28.2 打包所有对标库，启用 tree-shaking 和 minify，目标为浏览器 ES2022，使用实际 Benchmark 调用的 API 作为入口。

| 库                              |  Minified |     Gzip |
|--------------------------------|----------:|---------:|
| streaming-markdown             |  10.0 KiB |  2.7 KiB |
| @paulrichez/streaming-markdown |  15.4 KiB |  4.3 KiB |
| mdstream                       |  20.1 KiB |  7.8 KiB |
| mdstream + html.js             |  23.1 KiB |  9.1 KiB |
| @localix-ai/flowdown/engine    |  35.0 KiB | 14.2 KiB |
| micromark                      |  52.6 KiB | 15.4 KiB |
| marked                         |  60.0 KiB | 18.2 KiB |
| @lezer/markdown                |  60.8 KiB | 20.3 KiB |
| @incremark/core                |  72.4 KiB | 21.1 KiB |
| markdown-it                    |  99.4 KiB | 41.3 KiB |
| @pierre/words                  | 139.9 KiB | 71.6 KiB |

*marked 的作者以“遵守 CommonMark 规范”为由关闭了我的 PR 和 issue，我非常生气，这是我开发它的主要原因*

### Flowdown 官方 Benchmark
将 mdstream 通过 React `useLayoutEffect` 适配器接入 Flowdown 官方基准，使用官方的文档生成器、分块方式、React 更新流程及统计函数。每个场景预热 200 次更新，3 次测量取中位数，重复 3 个 Pass。

在 Intel Core i7-14650HX、Windows 10、Bun 1.4.4、React 19.3.1、Happy DOM 21.0.4 环境下，mdstream 2.3.0 在七个测试场景的流式累计更新耗时为 Flowdown 0.12.1 的 20.4%～37.2%。其中在 Flowdown README 使用的 `long-100k · frame` 场景中，mdstream 用时 93.92 ms，Flowdown 用时 459.34 ms。

测试包括 React 调度和 DOM 更新，不包括浏览器布局及绘制。两者的 Markdown 方言和最终 DOM 结构存在差异。
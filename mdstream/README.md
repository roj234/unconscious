# mdstream - Fast incremental renderer for LLMs' markdown

> v2.0 版本已全面重写，抛弃了原先过度复杂且非完全原创的状态机架构；代码更少，更快，更简洁！

基于状态机、贪婪匹配和回退的真流式 markdown 解析器，特别适用于处理 LLM 输出
本介绍不赘述常规 markdown 解析器应有的优缺点，只写差异。

## 优点
- **乐观渲染**：传统全量解析在语法正确（闭合）时发生布局抖动，mdstream 在语法预测错误时发生抖动。
- **允许对用户消息关闭折叠换行**  
  -  不需要恼人的两个空格了
- **真正的增量渲染** - 尽管公式和语法高亮不是（但*可以*是）
- **正确加粗/斜体下面的字符串**，它们经常出现在LLM的中文回复中
  - 这就是**“我得到吨”**与商业**“比比拉布”**的典型差异。
  - 这就是*开源“我得到吨”*与**商业“比比拉布”**的典型差异。
  - 目前没有常见（我能找到）的解析库支持，因为不符合所谓的`CommonMark规范`
- **HTML 默认作为文本**，可以按标签授权。自定义渲染器负责筛选属性和 URL。
- **按上下文处理转义**。普通文本支持反斜杠转义 ASCII 标点，行内代码和围栏代码保持原文，公式和 HTML 属性各自处理反斜杠。
- **高性能**，可能是世界上最快的 JavaScript 流式 markdown 解析器，甚至流式解析比非流解析器的全量输入更快（足够长的文档比 marked 快 40%），详见下表

## 优点（仅保证在2026年12月17日版本成立）：
- **无 ReDoS 风险**：虽然使用了诸多正则表达式，但它们在最坏输入下都是线性时间。而状态机主体也有一定限制避免过度回溯
- **小**：minified size（未gzip）仅 17KB

## 缺点
- 针对LLM会生成而人类不一定会写的markdown格式优化
- 不支持部分CommonMark*规范*，甚至不支持LLM很少使用的某些markdown*语法*
- - 复杂的交错强调、松散列表和 HTML 块仍与 CommonMark 有差异。
  - 你能看到的差异主要在于 List、Setext 和 Link/Ref

### 例如
- - 单行嵌套列表 （如这行）
- 引用链接 [link][ref]

[ref]: http://example.com

## 为什么不直接使用 marked 或 markdown-it？

传统 Markdown 解析器假设输入已经结束，但 LLM 的输出随时可能继续。

例如，模型正在生成：

```markdown
这是一个**非常重要
```

传统解析器会显示：

> 这是一个**非常重要

直到模型输出闭合的 `**`，两个星号才会消失，文字突然加粗，甚至引起重新换行和布局抖动。

mdstream 会直接显示：

> 这是一个**非常重要**

当闭合的 `**` 到达时，已经渲染的文字不需要发生任何变化。

如果最终发现 Markdown 语法并不成立，解析器才会撤销错误的匹配，并局部恢复为普通文本。

我们称之为**乐观增量渲染（Optimistic Incremental Rendering）**。

- 不等待整个段落生成完毕。
- 不重复解析已经提交的段落。
- 不需要人为补全未闭合的 Markdown。
- 正常闭合的语法无需重新构造已经显示的内容。
- 支持撤销错误的语法预测。
- 可以直接增量更新 DOM，而不必反复生成整篇 HTML。

> marked的作者关掉了我的PR和issue: ~~Kick UziTech's ass! How dare you close my issue as not planned?~~  
> 你行你上。我一直说，我上我真行，不是吗？恭喜你永远少了一个"爱挑事"的用户。

## 使用方法

见 `html.js` 和 `index.html`，IDE可以自动更新这些文件，省得我自己维护文档

- `write(chunk)` 追加**新片段**。例如 `write('abc')`、`write('de')`。
- `end()` 结束解析器。它不能复用。

example 仅为示例，未考虑性能。真实场景可参考 [DOM 渲染器](https://github.com/roj234/ai-chat/blob/main/src/markdown/renderer.js)，直接增删节点。

### 选项和接口

见 [类型声明](types/index.d.ts)。

注意：

- 未完成的节点可能被撤回，在收到`commitToken`前不要对节点执行复杂操作避免浪费计算资源。
- `discardToken(type, depth)` 默认撤销栈顶节点及其内容。`depth >= 0` 时只移除祖先的包装，保留其内容和仍打开的后代。例如栈为 `PARAGRAPH → span → b` 时，`discardToken(PARAGRAPH, 2)` 后栈为 `span → b`。HTML 跨块时不再重放这段内容。
- 当行内嵌套达到 32 层，或大量失败候选导致同一后缀反复重放时，解析器将受影响范围内的标记作为文本处理，避免异常输入耗尽时间。
- 如果是DOM渲染器，请做rAF节流，因为一帧内只是浪费资源。在我的电脑（13600K）上，它的速度大约是 ~10MB/s，流式不需要throttle
- 渲染自定义 HTML 元素时请修改四个元素类型集合避免判断错误

## 但其实有更好的选择

欢迎使用 `@pierre/words` 它除了体积大、API没那么底层（这点对我很重要），边缘情况性能差，不是纯JS之外，各方面都比我的 mdstream 好
> 我愿称之为：世界上最快的能在浏览器里运行的 markdown 渲染器

详见下方性能对比表格

## 预览与测试

在本目录执行 `python -m http.server 8000`，访问 http://localhost:8000/ 预览 Markdown 和 HTML 源码。

- `npm test` 运行项目用例，包括分块、事件协议、局部回退与中间快照。
- `npm run test:all` 另含全部 652 个 CommonMark 0.31.2 示例。由于规范差异和未解决的问题，目前仅 405 通过。

## 当前实现

| 模块                     | 职责                                                             |
|------------------------|----------------------------------------------------------------|
| [parser.js](parser.js) | 输入游标、CR/LF 分行、引用深度、列表缩进和当前块。行首确定后将新增内容交给当前块，代码围栏按写入批次发送。 |
| [source.js](source.js) | 输入文本缓冲，避免永久持有字符串引用和ConString的合并开销。 |
| [inline.js](inline.js) | 当前段落、标题或表格行的行内上下文。按栈顶处理字符，保留尚未确定的前缀，失败时撤销当前节点并回退。 |
| [table.js](table.js)   | 校验分隔行和表头列数，按行处理首尾管道、列数、对齐和补空。数据行只响应行内解析器在最外层发现的管道符。 |
| [syntax.js](syntax.js) | 无状态的属性、链接目标、转义与强调边界判断 |
| [tokens.js](tokens.js) | 公共常量 |
| [html.js](html.js)     | 参考字符串渲染器，有意不导出（性能可能不佳）。 |
| [dom.js](dom.js)       | 参考 DOM 渲染器，有意不导出（安全性不足，实际使用时，应当正确过滤 href src style 等 HTML 属性）。 |

## 性能测试; Node 24; Windows 10; v2.2.0

使用相同的包含中英文、标题、强调、公式、链接、代码、引用和列表的混合 Markdown。  
本测试不代表任意输入的最差性能，但可以作为参考

| 解析器                            |   全量写入 |     多段流式 |    长单段流式 |
|--------------------------------|-------:|---------:|---------:|
| @pierre/words                  |  0.08x |   	0.89x |   17.46x |
| mdstream v2                    |     1x |       1x |       1x |
| mdstream v1                    |  1.27x |    1.16x |    1.39x |
| @paulrichez/streaming-markdown |  1.07x |    1.17x |    1.10x |
| streaming-markdown             |  1.13x |    1.19x |    1.11x |
| @stream-md/core                |  6.30x |   10.37x | 1131.59x |
| @lezer/markdown                |  1.16x |   10.89x |   91.62x |
| @incremark/core                |  3.70x |   12.40x |  178.72x |
| micromark/stream               | 16.83x |   14.69x |   10.38x |
| markdown-it                    |  1.04x |   56.44x |   34.02x |
| stream-markdown-parser         |  4.40x |   80.46x |  114.19x |
| comark                         |  1.86x |  101.56x |   92.45x |
| marked                         |  1.85x |  102.73x |   98.97x |
| @fluxdown/core                 | 57.23x | 1817.29x | 2098.69x |

注1：大部分候选输出AST，而不是事件驱动，但耗时不是因为构建AST  
注2：不少库在大表格甚至大 code fence 或长单段上会出现二次方增长，根源在于除lezer、streaming-markdown和words外，全部都是**复用现有非流式渲染库，自身仅实现增量算法**的方案，因此天生存在**查找稳定边界并重新解析部分文本**的性能问题，不过它们对 CommonMark 规范支持更好几乎都是90%+
注3：`streaming-markdown`是 mdstream v1 的原始上游，`paul`是它的维护分支，我的 v2 已完全重写  

功能性上 `fluxdown`和`words`都支持乐观解析，只不过粒度在AST/HTML string级，而不是我的元素级  
`stream-markdown-parser`、`words`、v1上游及其分支都能正确处理中文引号加粗  
`@pierre/words`（WASM）对 CommonMark 规范的支持非常好（652个示例只有几个失败），仅次于全过的 `micromark`，如果对自定义性、安全性、底层 API 或 bundle size 没有过高的要求，我更建议你使用它

安全性是什么？请看我的参考DOM渲染器，你可以直接过滤元素属性或完全禁止HTML，甚至配置自定义元素的语义，不需要DOMPurify，不需要Sanitizer，你可以参考我的真实项目`ai-chat`做安全链接、安全图片，以及那些自定义元素（它们甚至不需要存在DOM里！），只需要几KB代码。
顺便提一嘴mdstream 对 HTML 转义字符的处理并不完全；  
`words`同样支持属性白名单，href转义甚至把 img 变成自定义JSX组件……它几乎可以满足你的大部分需求；  
当然，它的渲染器没法实现*将元素本身变成回调，而不真的出现*（不排除未来会支持。），也无法实现我在`ai-chat`那边做的演出管理器

### bundle size  
使用 esbuild 0.28.2 打包所有对标库，启用 tree-shaking 和 minify，目标为浏览器 ES2022，使用实际 Benchmark 调用的 API 作为入口。

| 库                              |  Minified |      Gzip | Gzip 相对大小 |
|--------------------------------|----------:|----------:|----------:|
| streaming-markdown             |  10.0 KiB |   2.7 KiB |     0.39x |
| @paulrichez/streaming-markdown |  15.4 KiB |   4.3 KiB |     0.61x |
| mdstream                       |  18.1 KiB |   7.1 KiB |        1x |
| mdstream + html.js             |  20.9 KiB |   8.3 KiB |     1.19x |
| @localix-ai/flowdown/engine    |  35.0 KiB |  14.2 KiB |     2.03× |
| micromark                      |  52.6 KiB |  15.4 KiB |     2.20x |
| marked                         |  60.0 KiB |  18.2 KiB |      2.6x |
| @lezer/markdown                |  60.8 KiB |  20.3 KiB |      2.9x |
| @incremark/core                |  72.4 KiB |  21.1 KiB |      3.0x |
| markdown-it                    |  99.4 KiB |  41.3 KiB |      5.8x |
| @pierre/words                  | 139.9 KiB |  71.6 KiB |    10.23x |
| comark                         | 233.5 KiB |  78.9 KiB |     11.1x |
| @fluxdown/core                 | 448.5 KiB | 142.2 KiB |     20.1x |
| stream-markdown-parser         | 452.2 KiB | 152.5 KiB |     21.5x |

注1：候选本来包括`@quirekit/incremark-core`，但它体积最大(甚至超过100MB)，bug最多(在解析时抛出了异常)，而且本身就依赖 lezer，因此被移除了  
注2：后面又新增了一些库懒得更新这里了，反正很难小于 micromark 的  
注3：我都忘记说了 mdstream 没有任何 node 依赖
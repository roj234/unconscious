# ΔTeX

适用于 LLM 输出的 LaTeX 数学公式增量解析器，目标为原生 MathML。

## 完整公式

```js
import {toDOM, toMathML} from './index.js';

const src = String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`;
const html = toMathML(src, {display: true});
// 或直接插入
document.body.append(toDOM(src));
```

## 流式解析

```js
import {createDOMParser} from './index.js'

const p = createDOMParser(null/* 指定根元素 */, {display: true, annotation: true});
document.body.append(p.root);

p.write('\\fra');
p.write('c{x');
p.write('}{y}^2');
p.end('_i');
```

- `write(chunk)` 解析新增输入，返回 root。
- `end(?chunk)` 结束解析器；参数是可选的，同样返回 root。
- 接入 mdstream 时可以直接在根元素上用 Symbol 挂 parser。

本项目的渲染器协议和 mdstream 略有差距，主要在于不存在*预测失败*的概念，并扩展了子树移动的语义，因为后序上下标。  
详见 [类型声明](index.d.ts)

## 范围和限制

- 支持大部分公式命令，扩展标注箭头，`\color` `\boxed`，甚至一些 KaTeX 不支持的，但不是完整 TeX：没有宏、任意样式或精确间距，部分命令的排版效果仍与 KaTeX 存在差距。
- `\genfrac` `\over` `\choose` `\brack` `\brace` `\mathchoice` 等命令尚未实现，未知命令作为 merror 标签保留。
- `symbols.js` 的符号基于 KaTeX 0.16.22，并手动追加，保留 [MIT 许可](KATEX-LICENSE)。
- 解析栈超过 128 帧时，以 `…` 截断后续内容。

## 可选字体

```js
import '@roj234/deltatex/styles.css';
```

样式表作用于页面的 `math` 元素，并为 merror 元素着色，可以在容器上设置 `--dt-error` 和 `--dt-error-bg` 默认红色/透明；  
不导入时使用系统字体。STIX Two Math 字体来自 `@fontsource/stix-two-math@5.3.1`，许可为 [OFL](OFL.txt)。

## 演示

安装 esbuild 后运行 `demo/build.mjs` 构建 `demo.html`，无需启动服务器，无需联网，双击即可运行

## 测试与基准

在 `deltatex/` 中执行：

```sh
node --test test/*.test.js     # 运行测试
npm install --prefix bench     # 仅基准和独立 DOM 对照需要
node bench/check-dom.mjs       # 检查命名空间、节点复用及 1000 组随机分块
node bench/run.mjs
```

本机 Node v24.22.1，14 条公式，预热后取 9 批中位数，按每条公式平均计时：

| 字符串输出                                            | μs / 公式 |
|--------------------------------------------------|--------:|
| KaTeX 0.19.0 `renderToString`，`output: 'mathml'` |   28.41 |
| ΔTeX `toMathML`                                  |    9.43 |
| ΔTeX 每字符 `write`                                 |   10.65 |

注意单位是微秒，1 微秒 = 0.001 毫秒

均使用独立公式模式。KaTeX 支持的语法更多，排版更好。本项目设计目标是流式解析，而不是打包体积小或速度快，虽然确实又小又快。

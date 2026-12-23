# μconv

众所周知，TextEncoder 只能编码 UTF-8，但 TextDecoder 支持大部分字符集  
于是，为什么不把所有支持的字符喂给 TextDecoder，拿到映射表，再自己实现编码器？

只需要几毫秒建表，就能支持浏览器原生大量单双字节字符集（和我专门做的 GB18030）

4KB代码，不再需要打表，而我叫它：μconv

## API

### Node

Node 提供 iconv-lite 风格的 encode、decode、encodeStream、decodeStream，编码流收字符串、输出 Buffer，解码流反之。  
仅覆盖这些常用接口，没有完整复刻 iconv-lite 的选项和字符集别名。

```js
import iconv from '@roj234/uconv';
import {pipeline} from 'node:stream/promises';
import {createReadStream, createWriteStream} from 'node:fs';

await pipeline(createReadStream('in.gbk'), iconv.decodeStream('gbk'),
	iconv.encodeStream('utf-8'), createWriteStream('out.txt'));
```

### Web

Web 使用原生解码器，编码器支持 encode、encodeInto、TextEncoderStream。

```js
import {TextEncoderStream} from '@roj234/uconv';

const convert = readable => readable.pipeThrough(new TextDecoderStream('utf-8')).pipeThrough(new TextEncoderStream('gbk', {fatal: true}));
```

### Raw

```js
import {buildTable, writeInto} from '@roj234/uconv/core';

const gbk = buildTable('gbk'); // 手动保存并复用，每次 build 都会重建
const buffer = new Uint8Array(4);
const result = writeInto(gbk, '中文', buffer);
console.log(buffer); // [214, 208, 206, 196]
```

支持 GBK、Big5、Shift_JIS、Windows-1251、KOI8-R、IBM866 及本地解码器识别的对应别名。

## 性能

建表 2-4ms  
Chrome: 编码性能和原生 TextEncoder 速度差不多，均在100-200MB/s  
Node: 根据字符集不同，编码性能为 iconv-lite 的 1.7-3.0x，除了 `Windows-1251` 的同步编码不知道为什么异常慢，只有 0.67x

> 警告：并非所有字符集都是一对一的，这种情况我选第一个，并手动补充了一些兼容性（哎，又绕回打表了）。  
> 因此，它不是 iconv-lite 的逐字节替代品，也不保证 WHATWG 兼容性。

值得注意的是，GB18030 和我 Java 版本的结果几乎相同，只有十几个私用区字符存在差异，考虑到那个 LZMA 是我两三年前建的了，我也不知道是哪里的差异。
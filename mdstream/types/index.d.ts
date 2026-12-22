export const BLOCK_TAGS: Set<string>;
export const RAW_TEXT_TAGS: Set<string>;
export const NO_PARAGRAPH_TAGS: Set<string>;
export const VOID_TAGS: Set<string>;

export const
    DOCUMENT        =  1,
    PARAGRAPH       =  2,
    HEADING_1       =  3,
    HEADING_2       =  4,
    HEADING_3       =  5,
    HEADING_4       =  6,
    HEADING_5       =  7,
    HEADING_6       =  8,
    CODE_BLOCK      =  9,
    CODE_FENCE      = 10,
    CODE_INLINE     = 11,
    EMPHASIS        = 12,
    STRONG          = 13,
    STRIKE          = 14,
    LINK            = 15,
    RAW_URL         = 16,
    IMAGE           = 17,
    BLOCKQUOTE      = 18,
    LINE_BREAK      = 19,
    RULE            = 20,
    LIST_UNORDERED  = 21,
    LIST_ORDERED    = 22,
    LIST_ITEM       = 23,
    CHECKBOX        = 24,
    TABLE           = 25,
    TABLE_ROW       = 26,
    TABLE_CELL      = 27,
    EQUATION_BLOCK  = 28,
    EQUATION_INLINE = 29,
    HTML_ELEMENT    = 30,
    QUOTE           = 31;

export const
    HREF    = "href",
    SRC     = "src",
    LANG    = "lang",
    CHECKED = "checked",
    START   = "start",
    ALIGN   = "align";

export interface ParserOptions {
    /** 保留输入中的原始换行，不需要末尾两个空格 */
    preserveLineBreaks?: boolean;
    /** 解析通过缩进而不是反引号开始的代码块 */
    indentedCodeBlocks?: boolean;
    /** 允许在行内渲染块级公式 */
    allowInlineBlockEquations?: boolean;
    /** 解析引号（"…"）为 QUOTE token */
    quotedText?: boolean;
    /** 允许嵌套的三反引号代码围栏 */
    allowNestedBacktickFences?: boolean;
    /** 表格后没有分列管道符的非空行也作为单格数据行 */
    allowSingleCellRows?: boolean;
    /** 允许解析的标签，或已构建好的前缀树 Map */
    allowedTags?: string[] | TrieTree;
    /** 纯文本元素，不解析其中的 markdown，默认 style script textarea pre */
    rawText?: ReadonlySet<string>;
    /** 块元素，撤销相邻 br 和外层 p */
    blockTags?: ReadonlySet<string>;
    /** 自闭合元素，如 link img */
    voidTags?: ReadonlySet<string>;
    /** 内部不生成 p 的元素 */
    noParagraphTags?: ReadonlySet<string>;
    /** 在每次写入后发送已解析的文本 */
    stream?: boolean;
}

export interface Parser {
    /** 追加输入。 */
    write(chunk: string): void;
    /** 尽力回退末尾字符。 */
    rewind(count: number): boolean;
    /** 结束尚未完成的 token。 */
    end(): void;
}

export type TrieTree = Map<string, string | 0>;

/** 工具：根据标签列表创建前缀树 Map */
export function createTrieTree(
    tags: string[],
    tree?: TrieTree
): TrieTree;

/** 构造一个快速流式 Markdown 解析器 */
export function createMarkdownParser(
    renderer: Renderer,
    options?: ParserOptions
): Parser;

export interface Renderer {
    /**
     * 开始 token，marker 根据 token 类型传入 HTML 标签名或公式起始符（`$`、`$$`、`\(`、`\[`）等。
     */
    beginToken(type: number, marker?: string): void;
    /** 确认当前 token（节点），它不会再被删除。 */
    commitToken(token: number): void;
    /**
     * depth 省略：撤销栈顶节点及其全部内容。
     * depth >= 0：仅移除栈顶往上 depth 层的祖先包装，保留其全部内容和仍打开的后代。
     * token 为被移除的节点类型。当前仅在 HTML 跨块时移除 PARAGRAPH。
     */
    discardToken(token: number, distance?: number): void;
    /**
     * 设置当前节点的属性。表格单元格接收 align，链接和图片的 title 先于 href 或 src。
     * 代码块文本不含末行的结尾换行；仅含一个空行时设置 empty-line=""。
     */
    attr(name: string, value: string): void;
    /** 追加文本，token 为当前节点的类型。 */
    append(text: string, token: number): void;
}

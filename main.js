/* ============================================================================
 * Morz 围棋研究台（morz.go-study）— main.js
 * ----------------------------------------------------------------------------
 * 定位：Morz 原生 SDK 插件（manifest "sdk": 1），CommonJS 单文件入口。
 *
 * 功能总览
 *   1. 自定义文件视图：接管 .sgf 棋谱文件，交互式棋盘复盘：
 *      - 完整围棋规则引擎（气 / 提子 / 禁自杀 / 简单劫 / 停一手 / 让子）
 *      - SGF 变化分支导航（← → 逐手，↑ ↓ 切换分支，Home/End，Shift 快进）
 *      - 复盘落子（已有同着法分支时顺着走，不重复建节点）、做题模式
 *        （题类棋谱自动进入：命中答案树顺着走，不命中只试错、不落谱）、
 *        编辑模式（AB/AW 摆子 / 擦除）、标记模式（三角 / 圆 / 方 / 叉 / 字母标签）
 *      - VW 局部视图（死活题裁剪到题目范围）、提升主变 / 删除此手 / Mod-S 保存回写
 *   2. Markdown 代码块：```sgf 与 ```weiqi 围栏内嵌棋盘（导出时对局出终局、题目出题面，防剧透）
 *   3. 术语速查面板：离线中文围棋术语库（基础规则 / 布局 / 中盘 / 死活 / 官子 / 棋理）
 *   4. 命令：新建棋谱、从剪贴板导入 SGF、插入棋盘代码块、打开术语速查
 *
 * 设计约束（Morz 规范）
 *   - 数据全部内联进本文件：插件目录不在 vault 内，ctx.vault 读不到自身资源。
 *   - 所有用户可见 UI 文案走 ctx.i18n.t(key, { en, zh }) 成对提供。
 *   - 样式在独立 styles.css 并由 manifest "styles" 声明，不用 ctx.ui.addStyle。
 *   - 桌面端 CSP 禁远程脚本：零依赖、零网络请求，棋盘用内联 SVG 渲染。
 * ========================================================================== */

"use strict";

/* ============================================================================
 * 第一部分：SGF（Smart Game Format FF[4]）解析与序列化
 * ----------------------------------------------------------------------------
 * 规范要点（已核对 red-bean.com SGF FF4 与 GNU Go 属性表）：
 *   - Collection = 若干 GameTree，每个 GameTree 为 "( 序列 (GameTree)* )"；
 *   - Node 以 ";" 开头，后跟 PropIdent（大写字母）+ 一个或多个 "[值]"；
 *   - 坐标为两个小写字母：第一字母列（左→右），第二字母行（上→下），
 *     19 路为 a..s（19 个字母）；大棋盘扩展到 a..z、A..Z（≤52 路）；
 *   - 空值 B[] / W[] 表示"停一手"（虚手）；FF3 时代的 B[tt] 也按停一手兼容；
 *   - AB / AW / AE / TR / CR / SQ / MA / DD / VW / SL 为点列表，
 *     支持压缩区间写法 [aa:ss]（左上:右下，闭区间矩形）；
 *   - LB 为组合值 "点:标签"；值内用反斜杠转义：\] \\，"\<换行>" 为软换行（删除），
 *     其余换行保留为硬换行。
 * ========================================================================== */

/** 解析失败的异常对象（带位置信息，便于定位坏谱）。 */
function sgfError(msg, pos) {
  return new Error("SGF 解析错误（偏移 " + pos + "）：" + msg);
}

/**
 * 解析一整段 SGF 文本为 Collection。
 * @returns {Array<{root: SgfNode}>} 每盘棋一个元素；SgfNode = { props, children, parent }
 *          props 保持解析顺序（普通对象），值为未转义字符串数组。
 */
function parseSGF(src) {
  // 统一换行符，去掉 BOM
  const s = String(src).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  let i = 0;
  const n = s.length;

  /** 跳过节点间的空白（不含值内部）。 */
  function skipWs() {
    while (i < n && (s[i] === " " || s[i] === "\n" || s[i] === "\t")) i++;
  }

  /** 读取一个 [值]，处理转义与软换行；调用时 s[i] 必须是 "["。 */
  function readValue() {
    if (s[i] !== "[") throw sgfError("期望属性值 [", i);
    i++;
    let out = "";
    while (i < n) {
      const c = s[i];
      if (c === "\\") {
        const d = s[i + 1];
        if (d === "\n") { i += 2; continue; }            // \<换行> 软换行：删除
        if (d === "\r") { i += 2; if (s[i] === "\n") i++; continue; } // 兜底
        out += d ?? "";                                   // \任意字符 原样保留
        i += 2;
        continue;
      }
      if (c === "]") { i++; return out; }                 // 值结束
      out += c;
      i++;
    }
    throw sgfError("属性值未闭合（缺少 ]）", i);
  }

  /** 解析单个节点：;AB[aa][bb]C[...] → { props: { AB:[..], C:[..] } } */
  function readNode() {
    if (s[i] !== ";") throw sgfError("期望节点起始 ;", i);
    i++;
    const node = { props: {}, children: [], parent: null };
    while (i < n) {
      // 属性标识符：连续字母（SGF 主体为大写；兼容私有小写后缀）
      let start = i;
      while (i < n && /[A-Za-z]/.test(s[i])) i++;
      if (i === start) break;                             // 没有更多属性
      const id = s.slice(start, i).toUpperCase();
      const values = [];
      skipWs();
      while (i < n && s[i] === "[") {
        values.push(readValue());
        skipWs();
      }
      if (values.length === 0) throw sgfError("属性 " + id + " 缺少值", start);
      // 同一节点内重复属性（规范不允许）按"合并值数组"容错
      node.props[id] = (node.props[id] || []).concat(values);
    }
    return node;
  }

  /**
   * 解析一棵 GameTree：( 节点序列 (子树)* )
   * 链式节点直接挂 children[0]，遇到 "(" 时把子树整体作为分支加入。
   */
  function readTree(parentNode) {
    skipWs();
    if (s[i] !== "(") throw sgfError("期望 (", i);
    i++;
    let cur = null;
    const localRoot = { node: null };
    while (true) {
      skipWs();
      if (i >= n) throw sgfError("GameTree 未闭合（缺少 )）", i);
      const c = s[i];
      if (c === ";") {
        const node = readNode();
        if (!localRoot.node) {
          localRoot.node = node;
          node.parent = parentNode || null;
          if (parentNode) parentNode.children.push(node);
        } else {
          node.parent = cur;
          cur.children.push(node);
        }
        cur = node;
      } else if (c === "(") {
        if (!cur) throw sgfError("GameTree 以子树开头（缺少首个节点）", i);
        readTree(cur);
      } else if (c === ")") {
        i++;
        return localRoot.node;
      } else {
        throw sgfError("意外的字符 '" + c + "'", i);
      }
    }
  }

  const games = [];
  while (true) {
    skipWs();
    if (i >= n) break;
    if (s[i] !== "(") throw sgfError("Collection 只能由 ( 开头的 GameTree 组成", i);
    const root = readTree(null);
    if (root) games.push({ root: root });
  }
  if (games.length === 0) throw sgfError("没有找到任何棋谱", 0);
  return games;
}

/** 反斜杠转义：值序列化时用。 */
function sgfEscape(v) {
  return String(v).replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
}

/** 单节点序列化：;ID[v1][v2]（保持属性插入顺序）。 */
function nodeToSGF(node) {
  let out = ";";
  for (const id of Object.keys(node.props)) {
    out += id;
    for (const v of node.props[id]) out += "[" + sgfEscape(v) + "]";
  }
  return out;
}

/** 递归序列化：从 node 向下，单链直排，分支处开新括号。 */
function treeToSGF(node) {
  let out = "(";
  let cur = node;
  while (true) {
    out += nodeToSGF(cur);
    if (cur.children.length === 1) { cur = cur.children[0]; continue; }
    break;
  }
  for (const ch of cur.children) out += treeToSGF(ch);
  out += ")";
  return out;
}

/** 从根节点序列化整盘棋（结尾补换行，符合常见棋谱文件习惯）。 */
function serializeSGF(root) {
  return treeToSGF(root) + "\n";
}

/* ============================================================================
 * 第二部分：坐标与点列表工具
 * ========================================================================== */

/** 单字符 → 坐标序号：小写 a..z = 0..25，大写 A..Z = 26..51（大棋盘扩展）。 */
function charToCoord(c) {
  const code = c.charCodeAt(0);
  if (code >= 97 && code <= 122) return code - 97;       // a-z
  if (code >= 65 && code <= 90) return code + 26 - 65;   // A-Z
  return -1;
}

/** 解析一个坐标值（两字符）；返回 {x, y} 或 null（空值 = 停一手）。 */
function parsePoint(v) {
  if (!v || v.length !== 2) return null;
  const x = charToCoord(v[0]);
  const y = charToCoord(v[1]);
  if (x < 0 || y < 0) return null;
  return { x: x, y: y };
}

/**
 * 展开一个点列表值：支持单点 "aa" 与压缩区间 "aa:ss"（闭区间矩形）。
 * @returns {Array<{x,y}>}
 */
function expandPointValue(v) {
  if (typeof v !== "string") return [];
  // 压缩区间：恰好 5 字符且中间是冒号
  if (v.length === 5 && v[2] === ":") {
    const a = parsePoint(v.slice(0, 2));
    const b = parsePoint(v.slice(3, 5));
    if (!a || !b) return [];
    const xs0 = Math.min(a.x, b.x), xs1 = Math.max(a.x, b.x);
    const ys0 = Math.min(a.y, b.y), ys1 = Math.max(a.y, b.y);
    const pts = [];
    for (let y = ys0; y <= ys1; y++)
      for (let x = xs0; x <= xs1; x++) pts.push({ x: x, y: y });
    return pts;
  }
  const p = parsePoint(v);
  return p ? [p] : [];
}

/** 展开某属性的全部值（多值 + 压缩区间）。 */
function expandPropPoints(props, id) {
  const list = props[id] || [];
  const pts = [];
  for (const v of list) {
    for (const p of expandPointValue(v)) pts.push(p);
  }
  return pts;
}

/** 坐标 → 棋盘数组下标。 */
function pointIndex(n, x, y) { return y * n + x; }

/** 人类可读坐标（传统记法：列字母跳过 I，行号自下而上）。 */
const COL_LETTERS = "ABCDEFGHJKLMNOPQRSTUVWXYZ"; // 25 个（已跳过 I）
function coordLabel(x, y, n) {
  const col = COL_LETTERS[x] || "?";
  return col + (n - y);
}

/* ============================================================================
 * 第三部分：围棋规则引擎
 * ----------------------------------------------------------------------------
 * 落子逻辑：占位 → 提对方无气块 → 判断自杀 → 记录简单劫。
 * 颜色约定：1 = 黑（B），2 = 白（W），0 = 空点。
 * ========================================================================== */

/** 四邻坐标。 */
function neighborsOf(n, x, y) {
  const out = [];
  if (x > 0) out.push({ x: x - 1, y: y });
  if (x < n - 1) out.push({ x: x + 1, y: y });
  if (y > 0) out.push({ x: x, y: y - 1 });
  if (y < n - 1) out.push({ x: x, y: y + 1 });
  return out;
}

/** 求 (x,y) 所在连通块：返回 {stones:[下标], libs:Set(下标)}。 */
function groupOf(grid, n, x, y) {
  const color = grid[pointIndex(n, x, y)];
  const seen = new Set([pointIndex(n, x, y)]);
  const stack = [{ x: x, y: y }];
  const stones = [];
  const libs = new Set();
  while (stack.length) {
    const cur = stack.pop();
    const ci = pointIndex(n, cur.x, cur.y);
    stones.push(ci);
    for (const nb of neighborsOf(n, cur.x, cur.y)) {
      const ni = pointIndex(n, nb.x, nb.y);
      const v = grid[ni];
      if (v === 0) { libs.add(ni); continue; }
      if (v === color && !seen.has(ni)) { seen.add(ni); stack.push(nb); }
    }
  }
  return { stones: stones, libs: libs };
}

/**
 * 在 grid 上落一子（会就地修改 grid）。
 * @param {number} koIdx 当前被禁的劫争点（上一次打劫提子处），-1 表示无
 * @returns {{ok:boolean, reason?:string, captured:number[], newKo:number}}
 *          失败时不留下任何修改（先试算再提交 / 失败回滚）。
 */
function playMove(grid, n, x, y, color, koIdx) {
  const idx = pointIndex(n, x, y);
  if (x < 0 || y < 0 || x >= n || y >= n) return { ok: false, reason: "out", captured: [], newKo: -1 };
  if (grid[idx] !== 0) return { ok: false, reason: "occupied", captured: [], newKo: -1 };
  if (idx === koIdx) return { ok: false, reason: "ko", captured: [], newKo: -1 };
  const opp = color === 1 ? 2 : 1;

  grid[idx] = color;
  const captured = [];
  // 1) 先检查四邻的对方块是否被气尽 → 提子
  const checked = new Set();
  for (const nb of neighborsOf(n, x, y)) {
    const ni = pointIndex(n, nb.x, nb.y);
    if (grid[ni] !== opp || checked.has(ni)) continue;
    const g = groupOf(grid, n, nb.x, nb.y);
    for (const si of g.stones) checked.add(si);
    if (g.libs.size === 0) {
      for (const si of g.stones) { grid[si] = 0; captured.push(si); }
    }
  }
  // 2) 自杀检查：自己这块棋没气且没提到子 → 违例回滚
  const own = groupOf(grid, n, x, y);
  if (captured.length === 0 && own.libs.size === 0) {
    grid[idx] = 0;
    return { ok: false, reason: "suicide", captured: [], newKo: -1 };
  }
  // 3) 简单劫：恰好提一子、落子自身为独子且只剩一口气 → 该提子点成为劫禁点
  let newKo = -1;
  if (captured.length === 1 && own.stones.length === 1 && own.libs.size === 1) {
    newKo = captured[0];
  }
  return { ok: true, captured: captured, newKo: newKo };
}

/** 从根到 node 的祖先链（含根与自身）；带环保护。 */
function ancestorsOf(node) {
  const chain = [];
  let cur = node;
  let guard = 0;
  while (cur && guard++ < 100000) {
    chain.push(cur);
    cur = cur.parent;
  }
  chain.reverse();
  return chain;
}

/**
 * 把一个节点的属性应用到局面（AB/AW/AE 摆子、B/W 落子、PL 指定下一手方）。
 * 非法着（点被占 / 劫 / 自杀）会记录到 st.error，但不中断重放。
 */
function applyNodeToState(st, node) {
  const n = st.n;
  const P = node.props;
  // 摆子（让子 / 死活题初始形）
  for (const p of expandPropPoints(P, "AB")) st.grid[pointIndex(n, p.x, p.y)] = 1;
  for (const p of expandPropPoints(P, "AW")) st.grid[pointIndex(n, p.x, p.y)] = 2;
  for (const p of expandPropPoints(P, "AE")) st.grid[pointIndex(n, p.x, p.y)] = 0;
  if (P.PL && P.PL.length) {
    st.toPlay = P.PL[0] === "W" ? 2 : 1;
  }
  // 落子（含停一手）
  const mvId = P.B ? "B" : (P.W ? "W" : null);
  if (mvId) {
    const color = mvId === "B" ? 1 : 2;
    st.moveCount++;
    st.lastColor = color;
    const v = P[mvId][0] || "";
    // 停一手：FF4 空值；兼容 FF3 的 [tt]（≤19 路时 tt 不是合法坐标名）
    if (v === "" || (v === "tt" && n <= 19)) {
      st.lastMove = null;
      st.passed = color;
      st.ko = -1;
      st.passNode = node;
      return;
    }
    const pt = parsePoint(v);
    if (!pt || pt.x >= n || pt.y >= n) {
      st.error = { node: node, reason: "badpoint", value: v };
      return;
    }
    const r = playMove(st.grid, n, pt.x, pt.y, color, st.ko);
    if (!r.ok) {
      st.error = { node: node, reason: r.reason, value: v };
      return;
    }
    st.caps[color] += r.captured.length;
    st.ko = r.newKo;
    st.lastMove = { x: pt.x, y: pt.y, color: color };
    st.passed = 0;
    // 手数标注（MN 可覆盖显示序号）
    const mn = P.MN ? parseInt(P.MN[0], 10) : st.moveCount;
    if (!isNaN(mn)) st.numMap[pointIndex(n, pt.x, pt.y)] = mn;
  } else {
    // 摆子 / 纯标记节点不打断劫状态
    st.passed = 0;
  }
}

/** 读取根节点的棋盘路数；非法或缺省回退 19。支持 "19:19" 组合写法（取第一项）。 */
function boardSizeOf(rootNode, fallback) {
  const sz = (rootNode.props.SZ && rootNode.props.SZ[0]) || "";
  const m = sz.match(/^\s*(\d+)/);
  const v = m ? parseInt(m[1], 10) : fallback;
  if (!isFinite(v) || v < 2 || v > 52) return fallback;
  return v;
}

/**
 * 沿当前路径重放，得到 node 处的完整局面。
 * @returns {{n, grid, caps, ko, lastMove, passed, moveCount, numMap, toPlay, error}}
 */
function boardFor(node, fallbackSize) {
  const root = ancestorsOf(node)[0];
  const n = boardSizeOf(root, fallbackSize || 19);
  const st = {
    n: n,
    grid: new Int8Array(n * n),
    caps: { 1: 0, 2: 0 },
    ko: -1,
    lastMove: null,
    passed: 0,
    passNode: null,
    moveCount: 0,
    numMap: {},
    toPlay: 1,
    error: null,
  };
  for (const nd of ancestorsOf(node)) applyNodeToState(st, nd);
  return st;
}

/** 读取当前节点的标记属性（TR/CR/SQ/MA/LB），返回 [{t,x,y,text?}]。 */
function marksOf(node) {
  const P = node.props;
  const out = [];
  const add = (id, t) => {
    for (const p of expandPropPoints(P, id)) out.push({ t: t, x: p.x, y: p.y });
  };
  add("TR", "triangle");
  add("CR", "circle");
  add("SQ", "square");
  add("MA", "cross");
  for (const v of P.LB || []) {
    const k = v.indexOf(":");
    if (k < 0) continue;
    const pt = parsePoint(v.slice(0, k));
    if (pt) out.push({ t: "label", x: pt.x, y: pt.y, text: v.slice(k + 1) });
  }
  return out;
}

/* ============================================================================
 * 第三部分补遗：树查询辅助（做题模式 / 局部视图共用，均无副作用）
 * ========================================================================== */

/** 在子节点中查找同一手（同色同坐标）；找不到返回 null。重走已有变化 / 做题命中判定用。 */
function findChildMove(children, color, x, y) {
  const id = color === 1 ? "B" : "W";
  const v = String.fromCharCode(97 + x) + String.fromCharCode(97 + y);
  for (const ch of children) {
    if (ch.props[id] && ch.props[id][0] === v) return ch;
  }
  return null;
}

/** 是否为题类棋谱：根节点带摆子（AB/AW）即视为死活题 / 定式题。 */
function isProblemSGF(root) {
  const P = root && root.props;
  return !!(P && ((P.AB && P.AB.length) || (P.AW && P.AW.length)));
}

/**
 * 沿祖先链收集 VW（视图窗口）：取最后一个非空 VW；空值 VW[] 表示恢复整盘。
 * @returns {{x0,y0,x1,y1}|null} 闭区间包围盒
 */
function vwBoxOf(ancestors) {
  let box = null;
  for (const nd of ancestors) {
    if (!nd.props.VW) continue;
    const pts = expandPropPoints(nd.props, "VW");
    if (!pts.length) { box = null; continue; } // 空值 = 清除窗口
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (const p of pts) {
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
    box = { x0: x0, y0: y0, x1: x1, y1: y1 };
  }
  return box;
}

/** 沿主变化（每层取第一分支）走到叶子节点。 */
function mainLineLeaf(root) {
  let cur = root;
  let guard = 0;
  while (cur.children.length && guard++ < 100000) cur = cur.children[0];
  return cur;
}

/* ============================================================================
 * 第四部分：棋盘 SVG 渲染
 * ----------------------------------------------------------------------------
 * 纯字符串拼装，几何参数（cell / margin）同步返回，供点击换算使用。
 * 配色：木盘为内容固定色；暗盘供深色主题下使用（由设置切换）。
 * ========================================================================== */

/** 星位（计 19 路九星 / 13·9·7 路五星）。 */
function starPoints(n) {
  if (n < 7) return [];
  const c = (n - 1) >> 1;
  const e = n >= 13 ? 3 : 2;
  const pts = [
    { x: e, y: e }, { x: e, y: n - 1 - e },
    { x: n - 1 - e, y: e }, { x: n - 1 - e, y: n - 1 - e },
  ];
  if (n % 2 === 1) pts.push({ x: c, y: c });
  if (n >= 19) {
    pts.push({ x: e, y: c }, { x: n - 1 - e, y: c }, { x: c, y: e }, { x: c, y: n - 1 - e });
  }
  return pts;
}

/**
 * 渲染棋盘。
 * @param o {n, grid, marks, lastMove, numMap, showCoords, showNums, wood, cell}
 * @returns {{svg:string, w:number, h:number, m:number, cell:number}}
 */
function renderBoardSVG(o) {
  const n = o.n;
  const cell = o.cell || 30;
  const m = o.showCoords ? 26 : 16;
  // VW 局部视图：裁剪到 [x0..x1] × [y0..y1]（闭区间），框外内容不渲染
  const vw = o.vw && o.vw.x1 >= o.vw.x0 && o.vw.y1 >= o.vw.y0 ? o.vw : null;
  const x0 = vw ? Math.max(0, vw.x0) : 0;
  const y0 = vw ? Math.max(0, vw.y0) : 0;
  const x1 = vw ? Math.min(n - 1, vw.x1) : n - 1;
  const y1 = vw ? Math.min(n - 1, vw.y1) : n - 1;
  const inBox = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const w = vw ? m * 2 + (x1 - x0) * cell : m * 2 + (n - 1) * cell;
  const h = vw ? m * 2 + (y1 - y0) * cell : w;
  const wood = o.wood !== false;
  const lineCol = wood ? "#6b4318" : "#a9a9b2";
  const bg = wood ? "url(#mzgWood)" : "#2b2b31";
  const px = (x) => m + x * cell;
  const py = (y) => m + y * cell;
  // 带标记的点集合：显示手数时让位给标记（Goban SGF 用户痛点：数字吃掉标记）
  const markedIdx = new Set();
  if (o.marks) for (const mk2 of o.marks) markedIdx.add(pointIndex(n, mk2.x, mk2.y));

  const parts = [];
  parts.push(
    '<svg xmlns="http://www.w3.org/2000/svg" class="mz-go-board" viewBox="0 0 ' + w + " " + h +
    '" width="' + w + '" height="' + h + '" role="img">'
  );
  // 渐变定义（黑子高光 / 白子高光 / 木纹底）
  parts.push(
    "<defs>" +
    '<radialGradient id="mzgB" cx="0.35" cy="0.3" r="0.95">' +
    '<stop offset="0" stop-color="#5c5c5c"/><stop offset="0.7" stop-color="#1e1e1e"/><stop offset="1" stop-color="#000"/></radialGradient>' +
    '<radialGradient id="mzgW" cx="0.35" cy="0.3" r="0.95">' +
    '<stop offset="0" stop-color="#fff"/><stop offset="0.75" stop-color="#ececec"/><stop offset="1" stop-color="#b9b9b9"/></radialGradient>' +
    '<linearGradient id="mzgWood" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#f2d394"/><stop offset="1" stop-color="#d8a651"/></linearGradient>' +
    "</defs>"
  );
  // 底板
  parts.push('<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="' + bg + '"/>');
  // 网格线（边线略粗）；VW 裁剪时只画窗口内的线，窗口边界作为边线加粗
  for (let k = y0; k <= y1; k++) {
    const edge = k === y0 || k === y1;
    const sw = edge ? 1.7 : 1;
    parts.push(
      '<line x1="' + px(x0) + '" y1="' + py(k) + '" x2="' + px(x1) + '" y2="' + py(k) +
      '" stroke="' + lineCol + '" stroke-width="' + sw + '"/>'
    );
  }
  for (let k = x0; k <= x1; k++) {
    const edge = k === x0 || k === x1;
    const sw = edge ? 1.7 : 1;
    parts.push(
      '<line x1="' + px(k) + '" y1="' + py(y0) + '" x2="' + px(k) + '" y2="' + py(y1) +
      '" stroke="' + lineCol + '" stroke-width="' + sw + '"/>'
    );
  }
  // 星位（只画窗口内的）
  for (const p of starPoints(n)) {
    if (!inBox(p.x, p.y)) continue;
    parts.push('<circle cx="' + px(p.x) + '" cy="' + py(p.y) + '" r="2.7" fill="' + lineCol + '"/>');
  }
  // 坐标标注（列字母跳过 I，行号自下而上；VW 裁剪时只标窗口范围）
  if (o.showCoords) {
    const fs = Math.max(9, Math.min(12, cell * 0.4));
    for (let k = x0; k <= x1 && k < COL_LETTERS.length; k++) {
      const L = COL_LETTERS[k];
      parts.push('<text x="' + px(k) + '" y="' + (py(y0) - 9) + '" text-anchor="middle" font-size="' + fs + '" fill="' + lineCol + '">' + L + "</text>");
      parts.push('<text x="' + px(k) + '" y="' + (py(y1) + m - 4) + '" text-anchor="middle" font-size="' + fs + '" fill="' + lineCol + '">' + L + "</text>");
    }
    for (let k = y0; k <= y1; k++) {
      const num = String(n - k);
      parts.push('<text x="' + (px(x0) - 12) + '" y="' + (py(k) + fs * 0.36) + '" text-anchor="middle" font-size="' + fs + '" fill="' + lineCol + '">' + num + "</text>");
      parts.push('<text x="' + (px(x1) + m - 8) + '" y="' + (py(k) + fs * 0.36) + '" text-anchor="middle" font-size="' + fs + '" fill="' + lineCol + '">' + num + "</text>");
    }
  }
  // 棋子（VW 窗口外不渲染）
  const r = cell * 0.47;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = o.grid[pointIndex(n, x, y)];
      if (v === 0 || !inBox(x, y)) continue;
      const gid = v === 1 ? "mzgB" : "mzgW";
      const stroke = v === 1 ? "none" : ' stroke="#9a9a9a" stroke-width="0.8"';
      parts.push('<circle cx="' + px(x) + '" cy="' + py(y) + '" r="' + r.toFixed(1) + '" fill="url(#' + gid + ')"' + stroke + "/>");
    }
  }
  // 最后一手小圆点（黑白互为对比色；窗口外不画）
  if (o.lastMove && inBox(o.lastMove.x, o.lastMove.y)) {
    const c = o.lastMove.color === 1 ? "#f5f5f5" : "#111";
    parts.push(
      '<circle cx="' + px(o.lastMove.x) + '" cy="' + py(o.lastMove.y) + '" r="' + (cell * 0.15).toFixed(1) +
      '" fill="none" stroke="' + c + '" stroke-width="2"/>'
    );
  }
  // 手数标注（带标记的点让位给标记，避免重叠）
  if (o.showNums && o.numMap) {
    const fsN = Math.max(8, cell * 0.42);
    for (const key of Object.keys(o.numMap)) {
      const idx = Number(key);
      if (markedIdx.has(idx)) continue;
      const x = idx % n, y = (idx - x) / n;
      const color = o.grid[idx];
      if (!color) continue;
      const fill = color === 1 ? "#eee" : "#111";
      parts.push(
        '<text x="' + px(x) + '" y="' + (py(y) + fsN * 0.36) + '" text-anchor="middle" font-size="' + fsN +
        '" font-weight="600" fill="' + fill + '">' + o.numMap[idx] + "</text>"
      );
    }
  }
  // 标记（三角 / 圆 / 方 / 叉 / 标签），颜色随所压棋子反色；窗口外不画
  if (o.marks && o.marks.length) {
    const mk = cell * 0.3;
    for (const mk2 of o.marks) {
      if (!inBox(mk2.x, mk2.y)) continue;
      const cx = px(mk2.x), cy = py(mk2.y);
      const under = o.grid[pointIndex(n, mk2.x, mk2.y)];
      const col = under === 0 ? lineCol : (under === 1 ? "#f5f5f5" : "#111");
      if (mk2.t === "triangle") {
        parts.push(
          '<path d="M' + cx + " " + (cy - mk) + " L" + (cx + mk * 0.9) + " " + (cy + mk * 0.6) +
          " L" + (cx - mk * 0.9) + " " + (cy + mk * 0.6) + ' Z" fill="none" stroke="' + col + '" stroke-width="1.8"/>'
        );
      } else if (mk2.t === "circle") {
        parts.push('<circle cx="' + cx + '" cy="' + cy + '" r="' + (mk * 0.85) + '" fill="none" stroke="' + col + '" stroke-width="1.8"/>');
      } else if (mk2.t === "square") {
        const s = mk * 1.5;
        parts.push('<rect x="' + (cx - s / 2) + '" y="' + (cy - s / 2) + '" width="' + s + '" height="' + s + '" fill="none" stroke="' + col + '" stroke-width="1.8"/>');
      } else if (mk2.t === "cross") {
        const d = mk * 0.8;
        parts.push(
          '<line x1="' + (cx - d) + '" y1="' + (cy - d) + '" x2="' + (cx + d) + '" y2="' + (cy + d) + '" stroke="' + col + '" stroke-width="1.8"/>' +
          '<line x1="' + (cx - d) + '" y1="' + (cy + d) + '" x2="' + (cx + d) + '" y2="' + (cy - d) + '" stroke="' + col + '" stroke-width="1.8"/>'
        );
      } else if (mk2.t === "label") {
        const fsL = Math.max(9, cell * 0.44);
        const txt = String(mk2.text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        parts.push(
          '<text x="' + cx + '" y="' + (cy + fsL * 0.36) + '" text-anchor="middle" font-size="' + fsL +
          '" font-weight="700" fill="' + col + '">' + txt + "</text>"
        );
      }
    }
  }
  // 悬停幽灵子（默认隐藏，由交互脚本控制）
  parts.push('<circle id="mzg-ghost" cx="0" cy="0" r="' + (cell * 0.45).toFixed(1) + '" fill="#888" opacity="0" pointer-events="none"/>');
  parts.push("</svg>");
  // mx / my：视口左缘在"棋盘坐标像素系"中的偏移（VW 裁剪时非 0，供点击换算用）
  const vx0 = px(x0) - m, vy0 = py(y0) - m;
  return { svg: parts.join(""), w: w, h: h, m: m, cell: cell, mx: m - vx0, my: m - vy0, x0: x0, y0: y0 };
}

/** 把指针事件换算成交叉点坐标；离交叉点太远返回 null。 */
function eventToPoint(evt, svgEl, geo, n) {
  const rect = svgEl.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const sx = ((evt.clientX - rect.left) / rect.width) * geo.w;
  const sy = ((evt.clientY - rect.top) / rect.height) * geo.h;
  // mx / my 兼容 VW 裁剪（无裁剪时等于 m）
  const mx = geo.mx != null ? geo.mx : geo.m;
  const my = geo.my != null ? geo.my : geo.m;
  const x = Math.round((sx - mx) / geo.cell);
  const y = Math.round((sy - my) / geo.cell);
  if (x < 0 || y < 0 || x >= n || y >= n) return null;
  const dx = sx - (geo.m + x * geo.cell);
  const dy = sy - (geo.m + y * geo.cell);
  if (Math.hypot(dx, dy) > geo.cell * 0.48) return null;
  return { x: x, y: y };
}

/* ============================================================================
 * 第五部分：中文围棋术语库（离线内联数据）
 * ----------------------------------------------------------------------------
 * c = 分类 id；zh / en = 词条名；d = 双语释义。UI 文案仍走 ctx.i18n.t，
 * 词条本身属于内容数据，按界面语言 pick 展示。
 * ========================================================================== */

const TERM_CATS = [
  { id: "rules", zh: "基础规则", en: "Rules" },
  { id: "fuseki", zh: "布局定式", en: "Fuseki" },
  { id: "tesuji", zh: "中盘战术", en: "Middle game" },
  { id: "life", zh: "死活棋形", en: "Life & death" },
  { id: "end", zh: "官子收束", en: "Endgame" },
  { id: "shape", zh: "棋理风格", en: "Principles" },
];

const TERMS = [
  // —— 基础规则 ——
  { c: "rules", zh: "气", en: "Liberty", d: { zh: "棋子在纵横方向上的相邻空点。一块棋的最后一口被占，整块即被提离棋盘。", en: "Adjacent empty points of a chain; when the last liberty is filled, the chain is captured." } },
  { c: "rules", zh: "提子", en: "Capture", d: { zh: "使对方一块棋气尽并将其移出棋盘的行为；提掉的子要计目（数目法）或影响地盘归属。", en: "Removing an opponent chain that has run out of liberties." } },
  { c: "rules", zh: "禁自杀", en: "Suicide rule", d: { zh: "落子后自己这块棋若无气且未提到对方子，即为自杀，规则禁止。", en: "Playing into a position where one's own chain would have no liberties and captures nothing is forbidden." } },
  { c: "rules", zh: "打劫", en: "Ko", d: { zh: "双方在同一处可以互相提一子的循环形状。规则禁止立即回提，须先在别处落子（找劫）。", en: "A reciprocal single-stone capture shape; immediate recapture is forbidden by the ko rule." } },
  { c: "rules", zh: "劫材", en: "Ko threat", d: { zh: "为打劫而下的、迫使对方必须应答的着点。劫材多寡常直接决定劫争胜负。", en: "A forcing move played elsewhere to win the right to recapture in a ko fight." } },
  { c: "rules", zh: "贴目", en: "Komi", d: { zh: "平衡黑先行优势而贴给白方的目数，现代中国规则为 7.5 目（数子）。", en: "Compensation points given to White for Black's first-move advantage, e.g. 7.5." } },
  { c: "rules", zh: "让子", en: "Handicap", d: { zh: "弱方执黑在星位预先放置的子，让子数记入 SGF 的 HA 属性。", en: "Preset black stones on star points, recorded as HA in SGF." } },
  { c: "rules", zh: "停一手", en: "Pass", d: { zh: "放弃一手棋的权利（虚手）；双方连续停一手则对局结束进入终局计算。SGF 记作 B[] / W[]。", en: "Giving up a turn, written B[] / W[] in SGF; two consecutive passes end the game." } },
  { c: "rules", zh: "数子法", en: "Area scoring", d: { zh: "中国规则终局计算法：己方活棋子数＋围住的空点数，再减贴目。", en: "Chinese scoring: stones on board plus surrounded empty points, minus komi." } },
  { c: "rules", zh: "数目法", en: "Territory scoring", d: { zh: "日韩规则终局计算法：只数围住的空点（目），提子与死子另计入。", en: "Japanese/Korean scoring: only surrounded territory counts; captures matter." } },

  // —— 布局定式 ——
  { c: "fuseki", zh: "金角银边草肚皮", en: "Corners first", d: { zh: "布局格言：角部围空效率最高，边次之，中腹最差。占角 → 拆边 → 向中腹。", en: "Classic maxim: corners are the most efficient, then sides, then center." } },
  { c: "fuseki", zh: "星", en: "Star point", d: { zh: "棋盘上的九个星位（如 19 路的 4-4、天元）。星位取势灵活，是现代布局主流。", en: "The 4-4 points (and tengen); flexible, influence-oriented openings." } },
  { c: "fuseki", zh: "小目", en: "3-4 point", d: { zh: "角上 3-4 的点，兼顾实利与发展，传统布局核心，挂角变化极多。", en: "The 3-4 corner point; balanced between territory and influence." } },
  { c: "fuseki", zh: "三三", en: "3-3 point", d: { zh: "角上 3-3 的点，一手确保角部实利，但位置低、发展方向受限。", en: "The 3-3 point; secures the corner with one move but stays low." } },
  { c: "fuseki", zh: "目外 / 高目", en: "3-5 / 4-5 point", d: { zh: "角上更偏一路的点，重视侧边与中腹配合，常与对手占角意图相关。", en: "The 3-5 and 4-5 corner points, favoring side and center development." } },
  { c: "fuseki", zh: "挂角", en: "Approach", d: { zh: "对对方占角的棋在角部另一侧下子限制其发展，是最常见的应对。", en: "Approaching an opponent's corner stone to limit its development." } },
  { c: "fuseki", zh: "定式", en: "Joseki", d: { zh: "角部对抗中经过长期检验、双方结果大致两分的固定下法序列。", en: "Established corner sequences with roughly even local results." } },
  { c: "fuseki", zh: "拆边", en: "Extension", d: { zh: "沿边线横向展开巩固或扩张，如一间拆、二间拆。间隔与自身根据相关。", en: "Extending sideways from a stone to build a base or expand." } },
  { c: "fuseki", zh: "大场", en: "Big point", d: { zh: "全局价值最大的候选点（通常是最大的拆边或扩张方向），布局阶段的核心判断。", en: "The globally largest open point during the opening." } },
  { c: "fuseki", zh: "急所", en: "Vital point", d: { zh: "对攻守起决定作用的关键点，如形的要点、眼位要点；与『大场』相对是紧迫度概念。", en: "The key point of a local position — urgent regardless of size." } },

  // —— 中盘战术 ——
  { c: "tesuji", zh: "征子", en: "Ladder", d: { zh: "连续双打把对方一子一路赶到底线的提子战术；征子不利时该子可能引征。", en: "A zig-zag sequence of ataris driving a stone to the edge; must check ladder blocks first." } },
  { c: "tesuji", zh: "枷", en: "Net", d: { zh: "不直接打吃而宽松包住对方棋子，使其无处可逃的提子手段。", en: "Loosely surrounding a stone so it cannot escape, instead of chasing with ataris." } },
  { c: "tesuji", zh: "双打", en: "Double atari", d: { zh: "一子同时打吃对方两块棋，对方只能救一边。", en: "One move putting two enemy chains in atari simultaneously." } },
  { c: "tesuji", zh: "倒扑", en: "Snapback", d: { zh: "故意送一子让对方提，随后反手提回更多子的战术。", en: "Sacrificing a stone so it can be recaptured along with more enemy stones." } },
  { c: "tesuji", zh: "接不归", en: "Connection failing", d: { zh: "对方数子想连回时，因气紧总有一子接不上的死形。", en: "A group whose connecting stones cannot all be saved due to shortage of liberties." } },
  { c: "tesuji", zh: "金鸡独立", en: "One-legged crane", d: { zh: "一线立下一子，使对方两边都无法紧气的妙手。", en: "A first-line move where the opponent cannot fill liberties on either side." } },
  { c: "tesuji", zh: "大头鬼", en: "Big-head ghost", d: { zh: "连续弃子紧气、让对方吃成大肚子的经典杀棋手筋。", en: "A sacrifice sequence that fills liberties while the opponent swallows useless stones." } },
  { c: "tesuji", zh: "滚打包收", en: "Squeeze", d: { zh: "利用扑、打等手段连续紧对方气，将其滚打成愚形并占取便宜。", en: "Chaining sacrifices and ataris to squeeze the opponent into bad shape." } },
  { c: "tesuji", zh: "挖", en: "Wedge", d: { zh: "下在对方两子之间制造分裂，常借弃子成形。", en: "Inserting a stone between two enemy stones to split them." } },
  { c: "tesuji", zh: "点", en: "Placement", d: { zh: "把子下在对方眼位或形的要点上（点入、点方），破坏其眼位或联络。", en: "Playing at the vital point inside the opponent's position, often destroying eyes." } },
  { c: "tesuji", zh: "断", en: "Cut", d: { zh: "切断对方两块棋的联络，制造战斗；断点的价值取决于双方战斗力。", en: "Cutting the opponent's connection to start a fight." } },
  { c: "tesuji", zh: "渡", en: "Connecting across", d: { zh: "让被分隔的己方棋在一线或角上秘密连通（如一线渡）。", en: "Secretly connecting separated groups, often along the first line." } },
  { c: "tesuji", zh: "打入", en: "Invasion", d: { zh: "深入对方势力范围内部寻求做活或破空，多在对方阵势过厚前落子。", en: "Invading deep inside the opponent's framework to live or reduce it." } },
  { c: "tesuji", zh: "侵消", en: "Reducing", d: { zh: "在对方阵势外沿浅削其规模，比打入轻，进可攻退可守。", en: "Lightly reducing a framework from outside rather than invading." } },
  { c: "tesuji", zh: "治孤", en: "Rescuing a group", d: { zh: "被攻击的孤棋通过做眼、整形或弃子转换求得安定的过程。", en: "Making a weak isolated group strong, or sacrificing it profitably." } },
  { c: "tesuji", zh: "腾挪", en: "Maneuvering", d: { zh: "在对方压力下灵活转身：弃子、转换、借力成形，不硬碰硬。", en: "Flexible handling under pressure — sacrificing and redirecting instead of resisting directly." } },
  { c: "tesuji", zh: "弃子", en: "Sacrifice", d: { zh: "主动放弃若干子换取先手、厚势或眼位，是高级战术的核心思想。", en: "Deliberately giving up stones for tempo, thickness or eye shape." } },

  // —— 死活棋形 ——
  { c: "life", zh: "真眼 / 假眼", en: "True / false eye", d: { zh: "被己方棋完整包围的眼是真眼；眼内含对方可提之子的眼是假眼，终局不算活眼。", en: "An eye fully enclosed by one's own stones is true; one containing capturable enemy stones is false." } },
  { c: "life", zh: "两眼活棋", en: "Two eyes", d: { zh: "拥有两个真眼的棋不可被一手点死，是最基本的活棋形态。", en: "A group with two true eyes cannot be captured — the fundamental life shape." } },
  { c: "life", zh: "做眼", en: "Making eyes", d: { zh: "通过虎口、扳、立等手段为自己做出真眼以求活。", en: "Creating real eyes to live, typically via tiger's mouth, hane or descent." } },
  { c: "life", zh: "破眼", en: "Destroying eyes", d: { zh: "点入对方眼位要道，使其只能做出一只真眼而死。", en: "Playing inside the opponent's eye space so only one true eye can form." } },
  { c: "life", zh: "劫活 / 劫杀", en: "Life by ko", d: { zh: "借助打劫获得活棋或杀棋，其成败取决于劫材数量。", en: "Living or killing through a ko; outcome depends on ko threats." } },
  { c: "life", zh: "双活", en: "Seki", d: { zh: "双方互相不能紧气的共活形态，双方都无眼也互不提子。", en: "Mutual life where neither side can fill liberties without dying itself." } },
  { c: "life", zh: "盘角曲四", en: "Bent four in corner", d: { zh: "角部特殊死形：因可先手形成劫争，传统规则判死（中国规则按劫处理）。", en: "A corner position that can be turned into a ko at will; ruled dead in Japanese rules." } },
  { c: "life", zh: "胀牯牛", en: "Filled-liberty capture", d: { zh: "通过填满自己外围气，使对方无气可紧而被闷死的手筋。", en: "Filling one's own outside liberties so the opponent has no liberties left to fill." } },
  { c: "life", zh: "死活常形", en: "Standard shapes", d: { zh: "直三、曲三、丁四、方四、刀把五、梅花五、葡萄六等基础死活形，一眼可判生死。", en: "Basic vital-point shapes (straight/curved three, four-five-six shapes) every player memorizes." } },
  { c: "life", zh: "金柜角", en: "Golden cabinet corner", d: { zh: "角部经典死活型，双方在二线缠斗，结果常取决于外围配置与先手。", en: "A classic second-line corner life-and-death position." } },

  // —— 官子收束 ——
  { c: "end", zh: "官子", en: "Endgame", d: { zh: "中盘战斗结束后，双方收束边界、确定实地归属的阶段。", en: "The phase of settling boundaries after the fighting is over." } },
  { c: "end", zh: "先手 / 后手", en: "Senté / Gote", d: { zh: "迫使对方必须应答的一手为先手，反之为后手。先手官子优先收。", en: "A forcing move is senté; one that lets the opponent take tenuki is gote." } },
  { c: "end", zh: "逆收", en: "Reverse senté", d: { zh: "把对方的先手官子抢先收掉，价值按双倍估算。", en: "Taking the opponent's senté endgame move first; counted at double value." } },
  { c: "end", zh: "双方先手", en: "Mutual senté", d: { zh: "对双方都是先手的官子，价值最高，应最先收取。", en: "Endgame points that are senté for both sides — take them first." } },
  { c: "end", zh: "单官", en: "Dame", d: { zh: "对双方既非地盘也无影响的公共空点，数子法下也要填满。", en: "Neutral points that benefit neither side (still filled in area scoring)." } },
  { c: "end", zh: "一线 / 二线妙手", en: "First/second-line tricks", d: { zh: "边线附近的特殊收官与死活手筋，如一线扳渡、二线夹。", en: "Special edge techniques such as first-line hane-connect and second-line clamp." } },
  { c: "end", zh: "目数价值", en: "Value counting", d: { zh: "官子按（己增目＋对方减目）×先手系数排序，是收官次序的依据。", en: "Endgame moves ranked by swing value and senté factor." } },

  // —— 棋理风格 ——
  { c: "shape", zh: "小尖", en: "Kosumi (diagonal)", d: { zh: "沿对角方向走一步的坚实着法，联络牢固但速度慢。", en: "A solid diagonal step; firmly connected but slow." } },
  { c: "shape", zh: "小飞 / 大飞", en: "Knight's / large knight's move", d: { zh: "类似马步的一间飞与更宽的二间飞，兼顾速度与联络，大飞稍薄。", en: "Standard and extended diagonal jumps balancing speed and connection." } },
  { c: "shape", zh: "跳（关）", en: "One-space jump", d: { zh: "在同一直线上隔一路跳出的轻灵着法，易被挖断但行棋快。", en: "A straight one-space jump; fast but wedgeable." } },
  { c: "shape", zh: "拆二", en: "Two-space extension", d: { zh: "沿边二间拆，孤棋求根据的标准下法。", en: "The standard two-space side extension to secure a base." } },
  { c: "shape", zh: "肩冲", en: "Shoulder hit", d: { zh: "下在对方棋子斜上方的压迫手段，常用于侵消中腹势力。", en: "Playing diagonally above an enemy stone to press and reduce." } },
  { c: "shape", zh: "镇", en: "Cap", d: { zh: "下在对方出头方向的头上，封锁其向中腹的发展。", en: "Capping the head of a stone heading for the center." } },
  { c: "shape", zh: "愚形 / 薄形", en: "Bad / heavy shape", d: { zh: "凝形（如三角愚形）效率低下；薄形指眼位与联络有隐患的棋形。", en: "Inefficient clumps and shapes with lingering weaknesses." } },
  { c: "shape", zh: "厚势", en: "Thickness", d: { zh: "强大而完整的外势，虽不计实地却对周围有持续影响力，慎靠厚行棋。", en: "Strong complete influence that radiates power — never play directly against it." } },
  { c: "shape", zh: "本手", en: "Proper move", d: { zh: "堂堂正正、不留后患的正着，短期不占便宜但整体最稳。", en: "The honest, solid move that leaves no weaknesses." } },
  { c: "shape", zh: "无理手", en: "Overplay", d: { zh: "超出局部力量允许的过分着法，短期贪利、长期受罚。", en: "An unreasonable move that overestimates local strength." } },
  { c: "shape", zh: "恶手 / 随手", en: "Blunder / careless move", d: { zh: "恶手直接亏损目数或死活；随手是未经计算的下意识落子。", en: "A blunder loses material or life; a careless move skips calculation." } },
  { c: "shape", zh: "余味", en: "Aji", d: { zh: "局面中潜藏的后续利用手段，即使当下不立即成立。", en: "Latent potential in a position that may pay off later." } },
];

/* ============================================================================
 * 第六部分：示例棋谱（新建文件 / 冒烟测试共用）
 * 一个含提子、打劫标记分支与评注的最小对局框架。
 * ========================================================================== */

function templateSGF(size) {
  const n = size || 19;
  const today = new Date().toISOString().slice(0, 10);
  return (
    "(;FF[4]GM[1]CA[UTF-8]AP[Morz围棋研究台:0.1.0]ST[2]SZ[" + n + "]KM[7.5]RU[Chinese]" +
    "PB[黑方]PW[白方]DT[" + today + "]EV[复盘研究]" +
    "C[点击棋盘即可落子；工具栏可切换 复盘 / 做题 / 编辑 / 标记 模式。\n" +
    "← → 逐手，↑ ↓ 切换变化，Ctrl/Cmd+S 保存。\n" +
    "题目棋谱（根节点带 AB/AW 摆子）会自动进入做题模式：命中答案树顺着走，不命中只试错、不落谱。])\n"
  );
}

/* ============================================================================
 * 第七部分：activate — 插件入口
 * ========================================================================== */

module.exports = {
  async activate(ctx) {
    /* ---------- i18n 助手：所有 UI 文案成对提供 en / zh ---------- */
    const t = (key, en, zh) => ctx.i18n.t(key, { en: en, zh: zh });
    /* ---------- 文案语音（本插件全部中文文案的共同规范） ----------
     * 1. 按钮 / 标签 ≤ 4 字，不带标点；
     * 2. 提示一句话说完，能省则省，句号可省；
     * 3. 错误 = 结果 + 原因，冒号连接，不堆叠标点；
     * 4. 术语统一：变化（分支）、一手、停一手、提子、劫材、禁着点；
     * 5. 语气平直，不用「您」，「请」只用于引导操作。
     */

    /* ---------- 读取设置（带缺省值） ---------- */
    const settings = Object.assign(
      { showCoords: true, showNums: false, wood: true, fastStep: 10 },
      (await ctx.settings.get({ secrets: false })) || {}
    );
    ctx.settings.defineSchema([
      {
        key: "showCoords", label: t("set.showCoords", "Show coordinates", "显示坐标"), type: "boolean",
        value: true, help: t("set.showCoords.help", "A-T letters and row numbers around the board.", "棋盘四周显示 A-T（跳过 I）与行号。"),
      },
      {
        key: "showNums", label: t("set.showNums", "Show move numbers", "显示手数"), type: "boolean",
        value: false, help: t("set.showNums.help", "Number each stone along the current path.", "沿当前路径在棋子上标注手数。"),
      },
      {
        key: "wood", label: t("set.wood", "Wooden board", "木色棋盘"), type: "boolean",
        value: true, help: t("set.wood.help", "Turn off for a dark board suited to dark themes.", "关闭后使用暗色棋盘，适配深色主题。"),
      },
      {
        key: "fastStep", label: t("set.fastStep", "Fast navigation step", "快进步长"), type: "number",
        min: 1, max: 50, value: 10, help: t("set.fastStep.help", "Moves jumped with Shift+← / Shift+→.", "Shift+← / Shift+→ 一次跳过的手数。"),
      },
    ]);

    /* ---------- 棋盘渲染参数封装 ---------- */
    function boardOptions() {
      return { showCoords: !!settings.showCoords, showNums: !!settings.showNums, wood: !!settings.wood };
    }

    /* ---------- 存取"阅读位置"（按文档分组） ---------- */
    function addressOf(node) {
      const idxs = [];
      let cur = node;
      while (cur && cur.parent) {
        idxs.push(cur.parent.children.indexOf(cur));
        cur = cur.parent;
      }
      return idxs.reverse().join(",");
    }
    function nodeAtAddress(root, addr) {
      if (!addr) return root;
      const idxs = addr.split(",").map((v) => parseInt(v, 10));
      let cur = root;
      for (const ix of idxs) {
        if (!cur || ix < 0 || ix >= cur.children.length) return root;
        cur = cur.children[ix];
      }
      return cur;
    }

    /* ---------- 通用工具：图标按钮 ---------- */
    function mkBtn(pathD, title, onClick) {
      const b = document.createElement("button");
      b.className = "mz-go-tbtn";
      b.type = "button";
      b.title = title;
      b.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + pathD + '"/></svg>';
      b.addEventListener("click", onClick);
      return b;
    }
    const ICO = {
      first: "M7 5v14M17 6l-7 6 7 6",
      prev: "M15 6l-7 6 7 6",
      next: "M9 6l7 6-7 6",
      last: "M17 5v14M7 6l7 6-7 6",
      save: "M5 5h11l3 3v11H5zM8 5v4h7V5M8 14h8v5",
      promote: "M12 19V5M6 11l6-6 6 6",
      del: "M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12",
      plus: "M12 5v14M5 12h14",
    };

    /* ---------- 变着子节点描述（用于变着列表 / 分支提示） ---------- */
    function moveDesc(node, n) {
      const P = node.props;
      const hasB = P.B && P.B.length, hasW = P.W && P.W.length;
      if (!hasB && !hasW) return { color: 0, text: t("var.setup", "Setup / mark", "摆子 / 标记") };
      const color = hasB ? 1 : 2;
      const v = (hasB ? P.B : P.W)[0] || "";
      if (!v || (v === "tt" && n <= 19)) return { color: color, text: t("var.pass", "Pass", "停一手") };
      const pt = parsePoint(v);
      return { color: color, text: pt ? coordLabel(pt.x, pt.y, n) : v };
    }

    /* ---------- 评价徽标（SGF 评价属性） ---------- */
    function evalBadges(node) {
      const P = node.props;
      const out = [];
      const push = (id, text, cls) => { if (P[id]) out.push({ text: text, cls: cls }); };
      push("GB", t("eval.goodForBlack", "Black better", "黑优"), "good");
      push("GW", t("eval.goodForWhite", "White better", "白优"), "good");
      push("TE", t("eval.tesuji", "Tesuji", "手筋"), "good");
      push("BM", t("eval.badMove", "Bad move", "恶手"), "bad");
      push("UC", t("eval.unclear", "Unclear", "不明"), "");
      push("DM", t("eval.even", "Even", "两分"), "");
      push("HO", t("eval.hotspot", "Hotspot", "热点"), "hot");
      push("IT", t("eval.interesting", "Interesting", "有趣"), "");
      push("DO", t("eval.doubtful", "Doubtful", "疑问"), "bad");
      return out;
    }

    /* ======================================================================
     * A. 自定义文件视图：.sgf 棋谱研究台
     * ==================================================================== */
    ctx.views.register({
      id: "sgf",
      name: t("view.name", "Go record", "围棋棋谱"),
      icon: '<circle cx="12" cy="12" r="8"/><circle cx="10" cy="10" r="3"/>',
      accepts: [".sgf"],
      restoreOnReload: true,
      beforeClose() { return true; },
      keymap: {
        // 视图级快捷键：仅本视图激活时生效
        Left: () => { goPrev(); return true; },
        Right: () => { goNext(); return true; },
        Up: () => { switchSibling(-1); return true; },
        Down: () => { switchSibling(1); return true; },
        Home: () => { goFirst(); return true; },
        End: () => { goLast(); return true; },
        "Shift-Left": () => { goStep(-settings.fastStep); return true; },
        "Shift-Right": () => { goStep(settings.fastStep); return true; },
        "Mod-s": () => { saveRecord(); return true; },
      },

      /** 工具栏（41px 标题栏）：导航 + 模式 + 操作 */
      toolbar(container, viewCtx) {
        container.className = "mz-go-toolbar";
        const nav = mkBtn(ICO.first, t("btn.first", "First move", "回首手"), () => goFirst());
        const prev = mkBtn(ICO.prev, t("btn.prev", "Previous move", "上一手"), () => goPrev());
        const next = mkBtn(ICO.next, t("btn.next", "Next move", "下一手"), () => goNext());
        const last = mkBtn(ICO.last, t("btn.last", "Last move", "到末手"), () => goLast());
        const count = document.createElement("span");
        count.className = "mz-go-count";
        const sep1 = document.createElement("span"); sep1.className = "mz-go-sep";
        const modeSel = document.createElement("select");
        modeSel.className = "mz-go-select";
        modeSel.title = t("mode.title", "Interaction mode", "交互模式");
        const modes = [
          ["replay", t("mode.replay", "Replay", "复盘")],
          ["solve", t("mode.solve", "Solve", "做题")],
          ["editB", t("mode.editB", "Edit · Black", "编辑·黑子")],
          ["editW", t("mode.editW", "Edit · White", "编辑·白子")],
          ["erase", t("mode.erase", "Edit · Erase", "编辑·擦除")],
          ["mark", t("mode.mark", "Mark", "标记")],
        ];
        for (const [v, label] of modes) {
          const o = document.createElement("option");
          o.value = v; o.textContent = label;
          modeSel.appendChild(o);
        }
        modeSel.value = st.mode || "replay";
        modeSel.addEventListener("change", () => {
          st.mode = modeSel.value;
          st.solveMiss = null;
          st.solveMsg = "";
          syncToolSel();
          paint();
        });
        const toolSel = document.createElement("select");
        toolSel.className = "mz-go-select";
        toolSel.title = t("mark.title", "Mark tool", "标记工具");
        const tools = [
          ["TR", t("mark.tri", "Triangle", "三角")],
          ["CR", t("mark.circle", "Circle", "圆")],
          ["SQ", t("mark.square", "Square", "方")],
          ["MA", t("mark.cross", "Cross", "叉")],
          ["LB", t("mark.label", "Label A…", "标签 A…")],
        ];
        for (const [v, label] of tools) {
          const o = document.createElement("option");
          o.value = v; o.textContent = label;
          toolSel.appendChild(o);
        }
        toolSel.value = "TR";
        toolSel.addEventListener("change", () => { st.markTool = toolSel.value; });
        function syncToolSel() { toolSel.style.display = st.mode === "mark" ? "" : "none"; }
        syncToolSel();
        const sep2 = document.createElement("span"); sep2.className = "mz-go-sep";
        const promote = mkBtn(ICO.promote, t("btn.promote", "Promote to main line", "提升为主变化"), () => promoteMain());
        const del = mkBtn(ICO.del, t("btn.del", "Delete this move", "删除此手"), () => deleteCurrent());
        const save = mkBtn(ICO.save, t("btn.save", "Save (Ctrl/Cmd+S)", "保存 (Ctrl/Cmd+S)"), () => saveRecord());
        container.append(nav, prev, count, next, last, sep1, modeSel, toolSel, sep2, promote, del, save);

        // 工具栏需要随导航刷新计数与按钮可用态
        st.ui.count = count;
        st.ui.prev = prev; st.ui.next = next;
        st.ui.modeSel = modeSel; st.ui.toolSel = toolSel;
        st.ui.save = save;
        syncChrome();
        return () => {}; // 宿主负责清空容器
      },

      /** 主区域：棋盘 + 侧栏信息 */
      async render(container, viewCtx) {
        container.className = "mz-go-view";
        const boardWrap = document.createElement("div");
        boardWrap.className = "mz-go-boardwrap";
        const side = document.createElement("div");
        side.className = "mz-go-side";
        container.append(boardWrap, side);
        st.ui.boardWrap = boardWrap;
        st.ui.side = side;
        st.viewCtx = viewCtx;

        // 读取文件（standalone 打开时 viewCtx.file 为空）
        if (viewCtx.file) {
          st.filePath = viewCtx.file;
          try {
            const text = await ctx.vault.read(viewCtx.file);
            loadSGFText(text);
            // 恢复上次阅读位置
            const docStore = ctx.storage.document(viewCtx.file);
            const addr = await docStore.get("addr");
            st.cur = nodeAtAddress(st.root, addr);
          } catch (e) {
            loadFailed(String(e && e.message || e));
          }
        } else {
          st.filePath = null;
          loadSGFText(templateSGF(19));
        }
        // 题类棋谱（根节点带摆子）自动进入做题模式
        if (st.root && isProblemSGF(st.root) && st.mode === "replay") {
          st.mode = "solve";
          if (st.ui.modeSel) st.ui.modeSel.value = "solve";
          ctx.ui.notice(t("solve.entered", "Problem detected — solve mode on", "识别为题目，已切到做题模式"), { kind: "info" });
        }
        paint();
        syncChrome();

        // 视图清理函数：宿主关闭视图 / 切换文档时调用
        return () => {
          st.ui.boardWrap = null;
          st.ui.side = null;
        };
      },
    });

    /* ---------- 视图内部状态（闭包单例） ---------- */
    const st = {
      root: null,        // 当前棋谱树根
      cur: null,         // 当前节点
      size: 19,
      filePath: null,    // null = standalone（未落盘）
      dirty: false,
      mode: "replay",    // replay / solve / editB / editW / erase / mark
      markTool: "TR",
      gamesCount: 1,
      loadError: "",
      markCounter: 0,    // LB 自动标签序列
      solveMiss: null,   // 做题试错手（仅显示，不落谱）
      solveMsg: "",      // 做题状态一句话
      ui: {},
      viewCtx: null,
    };

    /** 解析并载入 SGF 文本；失败时进入错误态。 */
    function loadSGFText(text) {
      st.loadError = "";
      try {
        const games = parseSGF(text);
        st.gamesCount = games.length;
        st.root = games[0].root;
        st.cur = st.root;
        st.size = boardSizeOf(st.root, 19);
        st.dirty = false;
      } catch (e) {
        st.root = null;
        st.cur = null;
        st.loadError = String(e && e.message || e);
      }
    }

    function loadFailed(msg) {
      st.loadError = msg;
      st.root = null;
    }

    /* ---------- 导航 ---------- */
    function goFirst() { if (!st.root) return; st.cur = st.root; afterNav(); }
    function goLast() {
      if (!st.cur) return;
      while (st.cur.children.length) st.cur = st.cur.children[st.cur.children.length > 1 ? (st.cur._sel = 0, 0) : 0];
      afterNav();
    }
    function goNext() {
      if (!st.cur || !st.cur.children.length) return;
      const i = Math.min(st.cur._sel || 0, st.cur.children.length - 1);
      st.cur = st.cur.children[i];
      afterNav();
    }
    function goPrev() { if (st.cur && st.cur.parent) { st.cur = st.cur.parent; afterNav(); } }
    function goStep(k) {
      // 沿"被选中的分支"连续走 k 个节点（k<0 向根方向）
      let n2 = Math.abs(k);
      while (n2 > 0 && st.cur) {
        if (k > 0) {
          if (!st.cur.children.length) break;
          const i = Math.min(st.cur._sel || 0, st.cur.children.length - 1);
          st.cur = st.cur.children[i];
        } else {
          if (!st.cur.parent) break;
          st.cur = st.cur.parent;
        }
        n2--;
      }
      afterNav();
    }
    function switchSibling(d) {
      // 在当前节点的兄弟分支间切换（↑ ↓）
      const p = st.cur && st.cur.parent;
      if (!p || p.children.length < 2) return;
      let i = p.children.indexOf(st.cur) + d;
      if (i < 0) i = p.children.length - 1;
      if (i >= p.children.length) i = 0;
      p._sel = i;
      st.cur = p.children[i];
      afterNav();
    }
    function afterNav() {
      st.solveMiss = null;
      st.solveMsg = "";
      persistAddr();
      paint();
      syncChrome();
    }
    function persistAddr() {
      if (st.filePath) {
        ctx.storage.document(st.filePath).set("addr", addressOf(st.cur)).catch(() => {});
      }
    }

    /* ---------- 变着 / 做题 / 删除 / 提升 / 保存 ---------- */
    /** 在当前节点下追加一手（复盘模式点击空点时调用；做题模式转 solveMove）。 */
    function insertMove(x, y, color) {
      if (!st.cur) return;
      if (st.mode === "solve") { solveMove(x, y, color); return; }
      // 已有同着法的分支：顺已有变化走，不重复建节点
      const hit = findChildMove(st.cur.children, color, x, y);
      if (hit) {
        st.cur._sel = st.cur.children.indexOf(hit);
        st.cur = hit;
        afterNav();
        return;
      }
      // 用副本试算合法性（劫 / 自杀 / 占用）
      const b = boardFor(st.cur, st.size);
      const trial = playMove(Int8Array.from(b.grid), b.n, x, y, color, b.ko);
      if (!trial.ok) {
        const why = trial.reason === "ko" ? t("err.ko", "Ko: find a ko threat first", "打劫，先找劫材")
          : trial.reason === "suicide" ? t("err.suicide", "Suicide is not allowed", "禁自杀")
          : t("err.occupied", "Point is occupied", "此处已有子");
        ctx.ui.notice(t("err.illegal", "Illegal move: ", "非法着：") + why, { kind: "warning" });
        return;
      }
      const node = { props: {}, children: [], parent: st.cur };
      node.props[color === 1 ? "B" : "W"] = [
        String.fromCharCode(97 + x) + String.fromCharCode(97 + y),
      ];
      st.cur.children.push(node);
      st.cur._sel = st.cur.children.length - 1;
      st.cur = node;
      st.dirty = true;
      afterNav();
    }

    /** 做题模式落子：命中答案树顺着走；不命中只试错显示，不写入棋谱。 */
    function solveMove(x, y, color) {
      if (!st.cur) return;
      const hit = findChildMove(st.cur.children, color, x, y);
      if (hit) {
        st.solveMiss = null;
        st.cur._sel = st.cur.children.indexOf(hit);
        st.cur = hit;
        st.solveMsg = t("solve.hit", "In the answer tree", "在答案树上") +
          (st.cur.children.length ? "" : " · " + t("solve.end", "variation done", "此变化走完"));
        afterNav();
        return;
      }
      const b = boardFor(st.cur, st.size);
      const trial = playMove(Int8Array.from(b.grid), b.n, x, y, color, b.ko);
      if (!trial.ok) {
        const why = trial.reason === "ko" ? t("err.ko", "Ko: find a ko threat first", "打劫，先找劫材")
          : trial.reason === "suicide" ? t("err.suicide", "Suicide is not allowed", "禁自杀")
          : t("err.occupied", "Point is occupied", "此处已有子");
        ctx.ui.notice(t("err.illegal", "Illegal move: ", "非法着：") + why, { kind: "warning" });
        return;
      }
      // 试错：只显示盘面与叉标记，不改棋谱
      st.solveMiss = { x: x, y: y, color: color };
      st.solveMsg = t("solve.miss", "Not in the answer tree", "不在答案树中");
      ctx.ui.notice(t("solve.missHint", "Not in the answer tree — try another point", "不在答案树中，换处再试"), { kind: "warning" });
      paint();
    }

    /** 编辑模式：摆子（AB/AW）或擦除（AE / 从 AB/AW 中移除）。 */
    function editStones(x, y) {
      if (!st.cur) return;
      const idx = pointIndex(st.size, x, y);
      const coord = String.fromCharCode(97 + x) + String.fromCharCode(97 + y);
      const P = st.cur.props;
      const b = boardFor(st.cur, st.size);
      const under = b.grid[idx];
      if (st.mode === "erase") {
        if (under === 0) return;
        // 只允许改动摆子；对局着的棋子请走删除此手
        let touched = false;
        for (const id of ["AB", "AW"]) {
          const list = P[id];
          if (!list) continue;
          const before = list.length;
          const kept = [];
          for (const v of list) {
            const pts = expandPointValue(v);
            if (pts.some((p) => p.x === x && p.y === y)) { touched = true; continue; }
            kept.push(v);
          }
          if (kept.length) P[id] = kept; else delete P[id];
          if (before !== (P[id] || kept).length) touched = true;
        }
        if (under !== 0 && !touched) {
          ctx.ui.notice(t("err.eraseMove", "Use “Delete this move” for played moves", "对局着子请用「删除此手」"), { kind: "warning" });
          return;
        }
        // 显式 AE：把该点压成空（若它来自更早的摆子则覆盖本节点）
        P.AE = (P.AE || []).concat([coord]);
        st.dirty = true;
        afterNav();
        return;
      }
      const color = st.mode === "editB" ? 1 : 2;
      if (under === color && fromOwnSetup(P, x, y)) {
        // 再点一次同类摆子 → 移除
        for (const id of [color === 1 ? "AB" : "AW"]) {
          const kept = (P[id] || []).filter((v) => !expandPointValue(v).some((p) => p.x === x && p.y === y));
          if (kept.length) P[id] = kept; else delete P[id];
        }
      } else {
        if (under !== 0 && !fromAnySetup(P, x, y)) {
          ctx.ui.notice(t("err.eraseMove2", "Played moves cannot be overwritten; erase or delete first", "对局着子不可直接覆盖，请先擦除或删除"), { kind: "warning" });
          return;
        }
        const id = color === 1 ? "AB" : "AW";
        P[id] = (P[id] || []).concat([coord]);
        // 同节点对立颜色里去掉该点，避免 AB/AW 冲突
        const opp = color === 1 ? "AW" : "AB";
        if (P[opp]) {
          const kept = P[opp].filter((v) => !expandPointValue(v).some((p) => p.x === x && p.y === y));
          if (kept.length) P[opp] = kept; else delete P[opp];
        }
      }
      st.dirty = true;
      afterNav();
    }
    /** (x,y) 是否为本节点直接摆的子。 */
    function fromOwnSetup(P, x, y) {
      for (const id of ["AB", "AW"]) {
        for (const v of P[id] || []) {
          if (expandPointValue(v).some((p) => p.x === x && p.y === y)) return true;
        }
      }
      return false;
    }
    function fromAnySetup(P, x, y) { return fromOwnSetup(P, x, y); }

    /** 标记模式：切换 TR/CR/SQ/MA/LB。 */
    function toggleMark(x, y) {
      if (!st.cur) return;
      const P = st.cur.props;
      const id = st.markTool;
      const coord = String.fromCharCode(97 + x) + String.fromCharCode(97 + y);
      if (id === "LB") {
        const list = P.LB || [];
        const k = list.findIndex((v) => v.split(":")[0] === coord);
        if (k >= 0) { list.splice(k, 1); if (list.length) P.LB = list; else delete P.LB; }
        else {
          // 自动标签：A..Z 循环
          const label = String.fromCharCode(65 + (st.markCounter++ % 26));
          P.LB = list.concat([coord + ":" + label]);
        }
      } else {
        const list = P[id] || [];
        const k = list.findIndex((v) => { const p = parsePoint(v); return p && p.x === x && p.y === y; });
        if (k >= 0) { list.splice(k, 1); if (list.length) P[id] = list; else delete P[id]; }
        else P[id] = list.concat([coord]);
      }
      st.dirty = true;
      afterNav();
    }

    /** 删除当前节点（非根）。有子树时以空节点桥接保持分支。 */
    function deleteCurrent() {
      const node = st.cur;
      if (!node || !node.parent) {
        ctx.ui.notice(t("err.rootNode", "Root cannot be deleted", "根节点不可删除"), { kind: "warning" });
        return;
      }
      const parent = node.parent;
      const i = parent.children.indexOf(node);
      if (node.children.length === 1) {
        const child = node.children[0];
        child.parent = parent;
        parent.children.splice(i, 1, child);
        st.cur = child;
      } else if (node.children.length > 1) {
        // 多分支：用无属性桥接节点保持结构
        const bridge = { props: {}, children: node.children, parent: parent };
        for (const ch of bridge.children) ch.parent = bridge;
        parent.children.splice(i, 1, bridge);
        st.cur = parent;
      } else {
        parent.children.splice(i, 1);
        if (parent.children.length) parent._sel = Math.min(i, parent.children.length - 1);
        st.cur = parent;
      }
      st.dirty = true;
      afterNav();
    }

    /** 把当前节点提升为父节点的第一分支（主变化）。 */
    function promoteMain() {
      const node = st.cur;
      if (!node || !node.parent) return;
      const p = node.parent;
      const i = p.children.indexOf(node);
      if (i > 0) {
        p.children.splice(i, 1);
        p.children.unshift(node);
        p._sel = 0;
        st.dirty = true;
        ctx.ui.notice(t("ok.promoted", "Promoted to main line", "已提升为主变化"), { kind: "success" });
        afterNav();
      }
    }

    /** 保存：standalone 时另存为新文件。 */
    async function saveRecord() {
      if (!st.root) return;
      try {
        if (!st.filePath) {
          const name = "围棋棋谱-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "") + ".sgf";
          st.filePath = await ctx.vault.uniquePath("", name);
          await ctx.vault.create(st.filePath, serializeSGF(st.root));
          ctx.ui.notice(t("ok.savedAs", "Saved as ", "已另存为 ") + st.filePath, { kind: "success" });
          if (st.viewCtx && st.viewCtx.setTitle) st.viewCtx.setTitle(st.filePath.split("/").pop());
          st.dirty = false;
          syncChrome();
          return;
        }
        await ctx.vault.write(st.filePath, serializeSGF(st.root));
        st.dirty = false;
        ctx.ui.notice(t("ok.saved", "Record saved", "棋谱已保存"), { kind: "success" });
        syncChrome();
      } catch (e) {
        ctx.ui.notice(t("err.save", "Save failed: ", "保存失败：") + (e && e.message || e), { kind: "error" });
      }
    }

    /* ---------- 棋盘点击 / 悬停 ---------- */
    function bindBoard(svgEl, geo) {
      svgEl.addEventListener("pointermove", (evt) => {
        const g = svgEl.querySelector("#mzg-ghost");
        if (!g) return;
        const pt = eventToPoint(evt, svgEl, geo, st.size);
        if (!pt || st.mode === "erase") { g.setAttribute("opacity", "0"); return; }
        g.setAttribute("cx", String(geo.m + pt.x * geo.cell));
        g.setAttribute("cy", String(geo.m + pt.y * geo.cell));
        g.setAttribute("fill", st.mode === "editW" || ((st.mode === "replay" || st.mode === "solve") && nextColor() === 2) ? "#ffffff" : "#1c1c1c");
        g.setAttribute("opacity", st.mode === "replay" || st.mode === "editB" || st.mode === "editW" || st.mode === "solve" ? "0.45" : "0");
      });
      svgEl.addEventListener("pointerleave", () => {
        const g = svgEl.querySelector("#mzg-ghost");
        if (g) g.setAttribute("opacity", "0");
      });
      svgEl.addEventListener("click", (evt) => {
        const pt = eventToPoint(evt, svgEl, geo, st.size);
        if (!pt) return;
        if (st.mode === "replay" || st.mode === "solve") insertMove(pt.x, pt.y, nextColor());
        else if (st.mode === "editB" || st.mode === "editW" || st.mode === "erase") editStones(pt.x, pt.y);
        else if (st.mode === "mark") toggleMark(pt.x, pt.y);
      });
    }
    /** 下一手颜色：取局面 toPlay（PL/让子/停一手规则推断）。 */
    function nextColor() {
      const b = boardFor(st.cur, st.size);
      if (b.lastMove) return b.lastMove.color === 1 ? 2 : 1;
      return b.toPlay || 1;
    }

    /* ---------- 整体重绘 ---------- */
    function paint() {
      const side = st.ui.side, wrap = st.ui.boardWrap;
      if (!wrap) return;
      wrap.textContent = "";
      if (st.loadError) {
        const err = document.createElement("div");
        err.className = "mz-go-card";
        err.style.color = "#c62828";
        err.textContent = t("err.parse", "SGF parse failed", "SGF 解析失败") + "：" + st.loadError;
        wrap.appendChild(err);
        return;
      }
      const b = boardFor(st.cur, st.size);
      if (b.error) {
        const warn = document.createElement("div");
        warn.className = "mz-go-card";
        warn.style.color = "#b35900";
        warn.textContent = t("warn.illegalInFile", "Illegal position in record", "棋谱中存在非法着") + "：" + b.error.reason;
        side.insertBefore(warn, side.firstChild);
      }
      // VW 局部视图（沿路径收集）＋ 做题试错盘面（叉标记，不落谱）
      const vw = vwBoxOf(ancestorsOf(st.cur));
      let grid = b.grid;
      const marks = marksOf(st.cur);
      if (st.solveMiss) {
        grid = Int8Array.from(b.grid);
        const r2 = playMove(grid, b.n, st.solveMiss.x, st.solveMiss.y, st.solveMiss.color, b.ko);
        if (r2.ok) marks.push({ t: "cross", x: st.solveMiss.x, y: st.solveMiss.y });
      }
      const geo = renderBoardSVG(Object.assign({
        n: b.n, grid: grid, marks: marks, lastMove: b.lastMove,
        numMap: b.numMap, vw: vw,
      }, boardOptions()));
      wrap.innerHTML = geo.svg;
      const svgEl = wrap.querySelector("svg.mz-go-board");
      if (svgEl) bindBoard(svgEl, geo, b);
      paintSide(b);
    }

    /** 侧栏：局面概览 / 对局信息 / 评注 / 变着列表。 */
    function paintSide(b) {
      const side = st.ui.side;
      if (!side || !st.cur) return;
      side.textContent = "";
      const n = b.n;

      // 0) 做题状态（做题模式置顶显示）
      if (st.mode === "solve") {
        const card0 = document.createElement("div");
        card0.className = "mz-go-card";
        card0.innerHTML = "<h3></h3>";
        card0.querySelector("h3").textContent = t("solve.title", "Solve", "做题");
        const rows0 = [
          [t("solve.yourMoves", "Moves played", "已走"), String(b.moveCount)],
          [t("solve.status", "Status", "状态"), st.solveMsg || t("solve.think", "Your move.", "该你下了")],
        ];
        for (const [k, v] of rows0) {
          const r = document.createElement("div");
          r.className = "mz-go-kv";
          const kEl = document.createElement("span"); kEl.className = "k"; kEl.textContent = k;
          const vEl = document.createElement("span"); vEl.className = "v"; vEl.textContent = v;
          r.append(kEl, vEl);
          card0.appendChild(r);
        }
        side.appendChild(card0);
      }

      // 1) 局面概览
      const card1 = document.createElement("div");
      card1.className = "mz-go-card";
      card1.innerHTML = "<h3></h3>";
      card1.querySelector("h3").textContent = t("side.position", "Position", "局面");
      const rows = [
        [t("side.move", "Move", "手数"), String(b.moveCount)],
        [t("side.branch", "Branch", "分支"),
          st.cur.parent && st.cur.parent.children.length > 1
            ? (st.cur.parent.children.indexOf(st.cur) + 1) + " / " + st.cur.parent.children.length
            : "—"],
        [t("side.capsB", "Black captured", "黑方提子"), String(b.caps[1])],
        [t("side.capsW", "White captured", "白方提子"), String(b.caps[2])],
        [t("side.next", "To play", "下一手"),
          b.passed ? t("side.passed", "Passed", "已停一手")
            : (b.lastMove ? (b.lastMove.color === 1 ? t("side.white", "White", "白方") : t("side.black", "Black", "黑方"))
              : (b.toPlay === 2 ? t("side.white", "White", "白方") : t("side.black", "Black", "黑方")))],
      ];
      if (st.gamesCount > 1) {
        rows.push([t("side.games", "Games in file", "文件棋谱数"), String(st.gamesCount) + t("side.showFirst", " (first)", "（显示第一盘）")]);
      }
      for (const [k, v] of rows) {
        const r = document.createElement("div");
        r.className = "mz-go-kv";
        const kEl = document.createElement("span"); kEl.className = "k"; kEl.textContent = k;
        const vEl = document.createElement("span"); vEl.className = "v"; vEl.textContent = v;
        r.append(kEl, vEl);
        card1.appendChild(r);
      }
      side.appendChild(card1);

      // 2) 对局信息（根节点属性）
      const rootP = st.root.props;
      const info = [
        ["PB", t("gi.black", "Black", "黑方")], ["PW", t("gi.white", "White", "白方")],
        ["BR", t("gi.rankB", "Black rank", "黑方段位")], ["WR", t("gi.rankW", "White rank", "白方段位")],
        ["DT", t("gi.date", "Date", "日期")], ["EV", t("gi.event", "Event", "赛事")],
        ["RE", t("gi.result", "Result", "结果")], ["KM", t("gi.komi", "Komi", "贴目")],
        ["HA", t("gi.handicap", "Handicap", "让子")], ["RU", t("gi.rules", "Rules", "规则")],
        ["PC", t("gi.place", "Place", "对局地")], ["GN", t("gi.name", "Game name", "棋谱名")],
      ];
      const kv = info.filter(([id]) => rootP[id] && rootP[id][0]);
      if (kv.length) {
        const card2 = document.createElement("div");
        card2.className = "mz-go-card";
        card2.innerHTML = "<h3></h3>";
        card2.querySelector("h3").textContent = t("side.info", "Game info", "对局信息");
        for (const [id, label] of kv) {
          const r = document.createElement("div");
          r.className = "mz-go-kv";
          const kEl = document.createElement("span"); kEl.className = "k"; kEl.textContent = label;
          const vEl = document.createElement("span"); vEl.className = "v"; vEl.textContent = rootP[id][0];
          r.append(kEl, vEl);
          card2.appendChild(r);
        }
        side.appendChild(card2);
      }

      // 3) 评价徽标 + 评注
      const card3 = document.createElement("div");
      card3.className = "mz-go-card";
      card3.innerHTML = "<h3></h3>";
      card3.querySelector("h3").textContent = t("side.comment", "Comment", "评注");
      const badges = evalBadges(st.cur);
      if (badges.length) {
        const bw = document.createElement("div");
        bw.className = "mz-go-badges";
        for (const bd of badges) {
          const s = document.createElement("span");
          s.className = "mz-go-badge " + bd.cls;
          s.textContent = bd.text;
          bw.appendChild(s);
        }
        card3.appendChild(bw);
      }
      const ctext = st.cur.props.C ? st.cur.props.C[0] : "";
      const cEl = document.createElement("div");
      cEl.className = "mz-go-comment";
      cEl.dataset.empty = t("side.noComment", "No comment on this move", "这一手暂无评注");
      cEl.textContent = ctext;
      card3.appendChild(cEl);
      side.appendChild(card3);

      // 4) 变着列表（当前节点的子分支）
      if (st.cur.children.length) {
        const card4 = document.createElement("div");
        card4.className = "mz-go-card";
        card4.innerHTML = "<h3></h3>";
        card4.querySelector("h3").textContent = t("side.variations", "Variations (" + st.cur.children.length + ")", "变着（" + st.cur.children.length + "）");
        const list = document.createElement("div");
        list.className = "mz-go-vars";
        st.cur.children.forEach((ch, i) => {
          const d = moveDesc(ch, n);
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "mz-go-var" + (i === (st.cur._sel || 0) ? " current" : "");
          const dot = document.createElement("span");
          dot.className = "dot " + (d.color === 1 ? "b" : d.color === 2 ? "w" : "p");
          const label = document.createElement("span");
          label.textContent = (i + 1) + ". " + d.text;
          btn.append(dot, label);
          btn.addEventListener("click", () => { st.cur._sel = i; st.cur = ch; afterNav(); });
          list.appendChild(btn);
        });
        card4.appendChild(list);
        side.appendChild(card4);
      }

      // 5) standalone 提示
      if (!st.filePath) {
        const card5 = document.createElement("div");
        card5.className = "mz-go-card";
        card5.textContent = t("side.standalone", "Unsaved board — click save to store it as an .sgf file.", "临时棋盘，点工具栏保存即落盘为 .sgf 文件。");
        side.appendChild(card5);
      }
    }

    /** 同步工具栏计数 / 按钮可用态 / 脏标记。 */
    function syncChrome() {
      const ui = st.ui;
      if (!ui.count) return;
      const mv = st.cur ? boardFor(st.cur, st.size).moveCount : 0;
      const branches = st.cur && st.cur.parent ? st.cur.parent.children.length : 0;
      const dirty = st.dirty ? " *" : "";
      ui.count.textContent = st.root ? mv + t("count.moves", " moves", " 手") + dirty : "";
      if (ui.prev) ui.prev.disabled = !st.cur || !st.cur.parent;
      if (ui.next) ui.next.disabled = !st.cur || !st.cur.children.length;
      if (ui.save) ui.save.disabled = !st.root;
      if (st.viewCtx && st.viewCtx.setTitle && st.filePath) {
        const base = st.filePath.split("/").pop();
        st.viewCtx.setTitle(base + dirty);
      }
    }

    /* ======================================================================
     * B. Markdown 代码块：```sgf / ```weiqi 内嵌只读棋盘
     * --------------------------------------------------------------------
     * editor 模式带导航与评注；export 模式输出静态终局棋盘（无交互）。
     * ==================================================================== */
    function extractSGFText(raw) {
      const s = String(raw);
      const start = s.indexOf("(");
      if (start < 0) return s.trim();
      // 取第一个配平的括号段
      let depth = 0;
      for (let i = start; i < s.length; i++) {
        const c = s[i];
        if (c === "\\") { i++; continue; }
        if (c === "[") { // 跳过值内的括号与反斜杠
          i++;
          while (i < s.length) { if (s[i] === "\\") { i++; } else if (s[i] === "]") break; i++; }
          continue;
        }
        if (c === "(") depth++;
        else if (c === ")") { depth--; if (depth === 0) return s.slice(start, i + 1); }
      }
      return s.slice(start);
    }

    const codeBlockHandler = (source, el, meta) => {
      const exportMode = meta && meta.mode === "export";
      el.className = "mz-go-cb";
      let root = null, errText = "";
      try {
        root = parseSGF(extractSGFText(source))[0].root;
      } catch (e) {
        errText = String(e && e.message || e);
      }
      if (!root) {
        const err = document.createElement("div");
        err.style.cssText = "padding:8px 12px;color:#c62828;font-size:13px;";
        err.textContent = t("err.parse", "SGF parse failed", "SGF 解析失败") + "：" + errText;
        el.appendChild(err);
        return;
      }
      const size = boardSizeOf(root, 19);
      const isProb = isProblemSGF(root);
      const mini = { root: root, cur: root };
      // 导出防剧透：对局出终局，题目只出题面
      if (exportMode) mini.cur = isProb ? root : mainLineLeaf(root);

      const body = document.createElement("div");
      body.className = "mz-go-cb-body";
      const textEl = document.createElement("div");
      textEl.className = "mz-go-cb-text";
      el.appendChild(body);
      if (!exportMode) {
        const bar = document.createElement("div");
        bar.className = "mz-go-cb-bar";
        const count = document.createElement("span");
        count.className = "mz-go-count";
        const mk = (d, title, fn) => mkBtn(d, title, fn);
        const bFirst = mk(ICO.first, t("btn.first", "First move", "回首手"), () => { mini.cur = mini.root; draw(); });
        const bPrev = mk(ICO.prev, t("btn.prev", "Previous move", "上一手"), () => { if (mini.cur.parent) { mini.cur = mini.cur.parent; draw(); } });
        const bNext = mk(ICO.next, t("btn.next", "Next move", "下一手"), () => { if (mini.cur.children.length) { mini.cur = mini.cur.children[Math.min(mini.cur._sel || 0, mini.cur.children.length - 1)]; draw(); } });
        const bLast = mk(ICO.last, t("btn.last", "Last move", "到末手"), () => { while (mini.cur.children.length) mini.cur = mini.cur.children[mini.cur._sel || 0]; draw(); });
        bar.append(bFirst, bPrev, count, bNext, bLast);
        el.appendChild(bar);
      }
      el.appendChild(body);
      body.appendChild(textEl);

      function draw() {
        const b = boardFor(mini.cur, size);
        const vw = vwBoxOf(ancestorsOf(mini.cur));
        const geo = renderBoardSVG(Object.assign({
          n: b.n, grid: b.grid, marks: marksOf(mini.cur), lastMove: b.lastMove, numMap: b.numMap, vw: vw,
        }, boardOptions()));
        // 替换棋盘（保留 text 区）
        const old = body.querySelector("svg.mz-go-board");
        if (old) old.remove();
        body.insertAdjacentHTML("afterbegin", geo.svg);
        // 评注 / 局面一句话
        const move = b.moveCount ? "第 " + b.moveCount + " 手" : "";
        const ctext = mini.cur.props.C ? mini.cur.props.C[0] : "";
        textEl.textContent = [move, ctext].filter(Boolean).join("\n") || (exportMode ? "" : "");
        if (count) count.textContent = b.moveCount + t("count.moves", " moves", " 手");
      }
      draw();
    };
    ctx.markdown.codeBlock("sgf", codeBlockHandler);
    ctx.markdown.codeBlock("weiqi", codeBlockHandler);

    /* ======================================================================
     * C. 术语速查面板（右栏，默认隐藏，需勾选或用命令打开）
     * ==================================================================== */
    let termCat = "all";
    ctx.ui.panel({
      id: "terms",
      name: t("panel.name", "Go terms", "围棋术语"),
      icon: '<circle cx="12" cy="12" r="8"/><circle cx="10" cy="10" r="3"/>',
      order: 90,
      render() {
        const wrap = document.createElement("div");
        wrap.className = "mz-go-terms";

        const input = document.createElement("input");
        input.type = "text";
        input.placeholder = t("panel.search", "Search terms…", "搜索术语…");
        wrap.appendChild(input);

        const chips = document.createElement("div");
        chips.className = "mz-go-term-chips";
        wrap.appendChild(chips);

        const list = document.createElement("div");
        list.className = "mz-go-term-list";
        wrap.appendChild(list);

        const lang = (ctx.i18n.language && ctx.i18n.language()) || "zh";
        const zhFirst = String(lang).toLowerCase().startsWith("zh");

        function chipRow() {
          chips.textContent = "";
          const mkChip = (id, label) => {
            const c = document.createElement("button");
            c.type = "button";
            c.className = "mz-go-chip" + (termCat === id ? " active" : "");
            c.textContent = label;
            c.addEventListener("click", () => { termCat = id; chipRow(); fill(); });
            chips.appendChild(c);
          };
          mkChip("all", t("cat.all", "All", "全部"));
          for (const cat of TERM_CATS) mkChip(cat.id, zhFirst ? cat.zh : cat.en);
        }

        function fill() {
          const q = input.value.trim().toLowerCase();
          list.textContent = "";
          for (const term of TERMS) {
            if (termCat !== "all" && term.c !== termCat) continue;
            const zhName = term.zh, enName = term.en;
            const zhDesc = term.d.zh, enDesc = term.d.en;
            if (q) {
              const hay = (zhName + enName + zhDesc + enDesc).toLowerCase();
              if (!hay.includes(q)) continue;
            }
            const item = document.createElement("div");
            item.className = "mz-go-term";
            const name = document.createElement("div");
            name.className = "name";
            const catDef = TERM_CATS.find((c) => c.id === term.c);
            name.textContent = zhName + " · " + enName;
            const cat = document.createElement("span");
            cat.className = "cat";
            cat.textContent = zhFirst ? catDef.zh : catDef.en;
            name.appendChild(cat);
            const desc = document.createElement("div");
            desc.className = "desc";
            desc.textContent = zhFirst ? zhDesc : enDesc;
            item.append(name, desc);
            list.appendChild(item);
          }
          if (!list.children.length) {
            const empty = document.createElement("div");
            empty.className = "desc";
            empty.style.padding = "6px 2px";
            empty.textContent = t("panel.empty", "No matching term.", "没有匹配的术语。");
            list.appendChild(empty);
          }
        }

        input.addEventListener("input", fill);
        chipRow();
        fill();
        return wrap;
      },
    });

    /* ======================================================================
     * D. 命令
     * ==================================================================== */
    ctx.ui.command({
      id: "new-record",
      name: t("cmd.new", "New Go record", "新建围棋棋谱"),
      run: async () => {
        try {
          const name = "围棋棋谱-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "") + ".sgf";
          const path = await ctx.vault.uniquePath("", name);
          await ctx.vault.create(path, templateSGF(19));
          await ctx.openFile(path);
        } catch (e) {
          ctx.ui.notice(t("err.newFile", "Create failed: ", "新建失败：") + (e && e.message || e), { kind: "error" });
        }
      },
    });

    ctx.ui.command({
      id: "import-clipboard",
      name: t("cmd.import", "Import SGF from clipboard", "从剪贴板导入 SGF 棋谱"),
      run: async () => {
        try {
          const text = await ctx.ui.readClipboard();
          const games = parseSGF(extractSGFText(text));
          const name = "围棋导入-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "") + ".sgf";
          const path = await ctx.vault.uniquePath("", name);
          await ctx.vault.create(path, serializeSGF(games[0].root));
          await ctx.openFile(path);
          if (games.length > 1) ctx.ui.notice(t("ok.multiGames", "Clipboard contained several games; imported the first.", "剪贴板包含多盘棋，已导入第一盘。"), { kind: "info" });
        } catch (e) {
          ctx.ui.notice(t("err.import", "Import failed: ", "导入失败：") + (e && e.message || e), { kind: "error" });
        }
      },
    });

    ctx.ui.command({
      id: "insert-block",
      name: t("cmd.insert", "Insert board code block", "插入棋盘代码块"),
      run: () => {
        const snip = "\n```sgf\n" + templateSGF(19).trimEnd() + "\n```\n";
        if (ctx.active && typeof ctx.active.insert === "function") {
          ctx.active.insert(snip);
        } else {
          ctx.ui.notice(t("err.noDoc", "Open a note first", "请先打开一篇笔记"), { kind: "warning" });
        }
      },
    });

    ctx.ui.command({
      id: "open-terms",
      name: t("cmd.terms", "Open Go terminology panel", "打开围棋术语速查"),
      run: () => {
        if (ctx.ui.openPanel) ctx.ui.openPanel("terms");
        else ctx.ui.notice(t("hint.panel", "Right-click the right sidebar blank area and check “围棋术语”. ", "在右栏空白处右键勾选「围棋术语」即可打开。"), { kind: "info" });
      },
    });

    /* ======================================================================
     * E. Ribbon 入口：打开术语速查
     * ==================================================================== */
    ctx.ui.ribbon({
      title: t("ribbon.title", "Go terminology", "围棋术语速查"),
      icon: '<circle cx="12" cy="12" r="8"/><circle cx="10" cy="10" r="3"/>',
      onClick: () => {
        if (ctx.ui.openPanel) ctx.ui.openPanel("terms");
        else ctx.ui.notice(t("hint.panel", "Right-click the right sidebar blank area and check “围棋术语”. ", "在右栏空白处右键勾选「围棋术语」即可打开。"), { kind: "info" });
      },
    });
  },

  deactivate() {
    // 全部注册（views / commands / panel / ribbon / codeBlock / ribbon）由宿主自动回收；
    // 本插件未自建 DOM、监听或定时器，无需额外清理。
  },

  /* 供冒烟测试与外部工具复用纯逻辑（宿主不读取该字段） */
  _internal: {
    parseSGF: parseSGF,
    serializeSGF: serializeSGF,
    parsePoint: parsePoint,
    expandPointValue: expandPointValue,
    coordLabel: coordLabel,
    playMove: playMove,
    groupOf: groupOf,
    boardFor: boardFor,
    boardSizeOf: boardSizeOf,
    marksOf: marksOf,
    renderBoardSVG: renderBoardSVG,
    starPoints: starPoints,
    templateSGF: templateSGF,
    findChildMove: findChildMove,
    isProblemSGF: isProblemSGF,
    vwBoxOf: vwBoxOf,
    mainLineLeaf: mainLineLeaf,
    eventToPoint: eventToPoint,
    TERM_CATS: TERM_CATS,
    TERMS: TERMS,
  },
};

/* ============================================================================
 * morz.go-study — 冒烟测试（node tools/smoke-test.js）
 * 不依赖 DOM：验证纯逻辑（SGF 解析 / 序列化 / 规则引擎 / 渲染 / 数据完整性），
 * 并用最小 mock 跑通 activate() 的注册路径。任何一步失败即退出码非 0。
 * ========================================================================== */
"use strict";

const path = require("path");
const plugin = require(path.join(__dirname, "..", "main.js"));
const I = plugin._internal;

let failures = 0;
function ok(cond, name) {
  if (cond) console.log("  ✓ " + name);
  else { failures++; console.error("  ✗ " + name); }
}
function check(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === "function") {
      failures++; console.error("  ✗ " + name + " — 同步 check 内返回了 Promise（应使用 awaitCheck）");
    }
  } catch (e) {
    failures++;
    console.error("  ✗ " + name + " — 抛出异常: " + e.message);
    if (e.stack) console.error(e.stack.split("\n").slice(0, 4).join("\n"));
  }
}
async function awaitCheck(name, fn) {
  try {
    await fn();
  } catch (e) {
    failures++;
    console.error("  ✗ " + name + " — 抛出异常: " + e.message);
    if (e.stack) console.error(e.stack.split("\n").slice(0, 4).join("\n"));
  }
}

/* ---------- 1. SGF 解析 ---------- */
console.log("[1] SGF 解析");
check("基础解析", () => {
  const games = I.parseSGF("(;FF[4]GM[1]SZ[19]PB[黑方]C[第一行\n第二行\\]含转义];B[pd];W[dp])");
  ok(games.length === 1, "单盘棋");
  const root = games[0].root;
  ok(root.props.SZ[0] === "19", "SZ 读取");
  ok(root.props.C[0] === "第一行\n第二行]含转义", "转义与换行：] 恢复、硬换行保留");
  ok(root.children.length === 1, "链式子节点");
  const mv = root.children[0];
  ok(mv.props.B[0] === "pd", "B[pd] 落子");
  ok(mv.parent === root, "parent 指针");
});
check("分支解析", () => {
  const g = I.parseSGF("(;GM[1](;B[aa];W[bb])(;B[cc]))");
  ok(g[0].root.children.length === 2, "两个分支");
  ok(g[0].root.children[0].children.length === 1, "分支内链式");
});
check("多值与压缩区间", () => {
  const g = I.parseSGF("(;GM[1]AB[aa][ab][cc:dd])");
  ok(g[0].root.props.AB.length === 3, "AB 三值");
  ok(I.expandPointValue("cc:dd").length === 4, "压缩区间展开 2x2");
});
check("坏谱抛错", () => {
  let threw = false;
  try { I.parseSGF("(;AB)"); } catch (e) { threw = true; }
  ok(threw, "属性缺值抛错");
  threw = false;
  try { I.parseSGF("(;GM[1]"); } catch (e) { threw = true; }
  ok(threw, "括号未闭合抛错");
});

/* ---------- 2. 序列化回写 ---------- */
console.log("[2] SGF 序列化");
check("round-trip 等价", () => {
  const src = "(;FF[4]GM[1]SZ[19]KM[7.5]PB[黑方]PW[白方]C[评注\\]A];B[pd];W[dp](;B[pp])(;B[dd]C[变化]))";
  const g = I.parseSGF(src);
  const out = I.serializeSGF(g[0].root);
  const g2 = I.parseSGF(out);
  const wdp = g2[0].root.children[0].children[0]; // W[dp] 节点
  ok(g2[0].root.props.C[0] === g[0].root.props.C[0], "评注含 ] 往返一致");
  ok(wdp.children.length === 2, "分支结构往返一致");
  ok(wdp.children[0].props.B[0] === "pp", "主变着法保留");
  ok(wdp.children[1].props.C[0] === "变化", "分支评注保留");
});

/* ---------- 3. 规则引擎 ---------- */
console.log("[3] 规则引擎");
const IDX = (n, x, y) => y * n + x;
check("提子", () => {
  const n = 5;
  const grid = new Int8Array(n * n);
  grid[IDX(n, 1, 1)] = 2;
  grid[IDX(n, 0, 1)] = 1; grid[IDX(n, 2, 1)] = 1; grid[IDX(n, 1, 0)] = 1;
  const r = I.playMove(grid, n, 1, 2, 1, -1);
  ok(r.ok === true, "落子合法");
  ok(r.captured.length === 1 && r.captured[0] === IDX(n, 1, 1), "白子被提");
  ok(grid[IDX(n, 1, 1)] === 0, "棋盘上白子移除");
});
check("禁自杀", () => {
  const n = 5;
  const grid = new Int8Array(n * n);
  grid[IDX(n, 1, 0)] = 2; grid[IDX(n, 0, 1)] = 2; grid[IDX(n, 1, 1)] = 2;
  const r = I.playMove(grid, n, 0, 0, 1, -1);
  ok(r.ok === false && r.reason === "suicide", "自杀被禁止");
  ok(grid[IDX(n, 0, 0)] === 0, "棋盘未改变");
});
check("简单劫", () => {
  const n = 7;
  const grid = new Int8Array(n * n);
  // 劫形：黑三面围白(2,2)，白三面围黑(3,2)
  grid[IDX(n, 2, 1)] = 1; grid[IDX(n, 1, 2)] = 1; grid[IDX(n, 2, 3)] = 1;
  grid[IDX(n, 4, 2)] = 2; grid[IDX(n, 3, 1)] = 2; grid[IDX(n, 3, 3)] = 2;
  grid[IDX(n, 2, 2)] = 2;
  const r1 = I.playMove(grid, n, 3, 2, 1, -1);
  ok(r1.ok && r1.captured.length === 1 && r1.captured[0] === IDX(n, 2, 2), "黑提劫一子");
  const r2 = I.playMove(grid, n, 2, 2, 2, r1.newKo);
  ok(r2.ok === false && r2.reason === "ko", "立即回提被劫规则禁止");
  const r3 = I.playMove(grid, n, 2, 2, 2, -1);
  ok(r3.ok === true, "劫状态解除后可回提");
});
check("占用点禁止", () => {
  const grid = new Int8Array(9);
  grid[4] = 1;
  const r = I.playMove(grid, 3, 1, 1, 2, -1);
  ok(!r.ok && r.reason === "occupied", "已有子的点不可落");
});

/* ---------- 4. 重放与分支 ---------- */
console.log("[4] 重放 boardFor");
check("让子 + PL", () => {
  const g = I.parseSGF("(;GM[1]SZ[9]HA[2]AB[cc][gg]PL[W];W[ee];B[ce])");
  const leaf = g[0].root.children[0].children[0]; // B[ce] 节点
  const st = I.boardFor(leaf, 19);
  ok(st.n === 9, "SZ=9");
  ok(st.grid[IDX(9, 2, 2)] === 1, "AB 摆子 cc");
  ok(st.toPlay === 2, "PL[W] 下一手白");
  ok(st.moveCount === 2, "手数 2");
});
check("停一手计手数", () => {
  const g = I.parseSGF("(;GM[1]SZ[19];B[pd];W[];B[dp])");
  const leaf = g[0].root.children[0].children[0].children[0];
  const st = I.boardFor(leaf, 19);
  ok(st.moveCount === 3, "停一手也计手数");
  ok(leaf.parent.props.W[0] === "", "W[] 空值为停一手");
  ok(st.passed === 0, "最后一手非停一手（B[dp]）");
});
check("分支各自局面独立", () => {
  const g = I.parseSGF("(;GM[1]SZ[9];B[cc](;W[gg];B[gc])(;W[gc]))");
  const bcc = g[0].root.children[0];            // B[cc] 节点（分支点）
  const branchA = bcc.children[0].children[0];  // B[gc] 节点
  const branchB = bcc.children[1];              // W[gc] 节点
  const stA = I.boardFor(branchA, 19);
  const stB = I.boardFor(branchB, 19);
  ok(stA.moveCount === 3, "分支 A 手数 3");
  ok(stB.moveCount === 2, "分支 B 手数 2");
  // gc = 列 g(6)、行 c(2)
  ok(stA.grid[IDX(9, 6, 2)] === 1 && stB.grid[IDX(9, 6, 2)] === 2, "两分支在 gc 点棋子不同");
});
check("棋谱内非法着被记录不中断", () => {
  const g = I.parseSGF("(;GM[1]SZ[9]AB[cc];B[cc])");
  const st = I.boardFor(g[0].root.children[0], 19);
  ok(st.error && st.error.reason === "occupied", "非法着记录为 error");
});

/* ---------- 5. 渲染 ---------- */
console.log("[5] SVG 渲染");
check("基本结构", () => {
  const n = 9;
  const grid = new Int8Array(n * n);
  grid[0] = 1; grid[80] = 2;
  const geo = I.renderBoardSVG({
    n: n, grid: grid, showCoords: true,
    marks: [{ t: "triangle", x: 4, y: 4 }, { t: "label", x: 3, y: 3, text: "A" }],
    lastMove: { x: 8, y: 8, color: 2 }, numMap: { 0: 1 },
  });
  ok(geo.svg.startsWith("<svg") && geo.svg.endsWith("</svg>"), "SVG 结构完整");
  ok(geo.svg.includes("mzgB") && geo.svg.includes("mzgW"), "黑白渐变定义");
  ok(geo.svg.includes('id="mzg-ghost"'), "幽灵子占位");
  ok(geo.svg.includes("<path"), "三角标记绘制");
  ok(geo.svg.includes(">A</text>"), "标签标记绘制");
  ok(geo.w === 26 * 2 + 8 * 30, "几何宽度含坐标边距");
});
check("星位数量", () => {
  ok(I.starPoints(19).length === 9, "19 路九星");
  ok(I.starPoints(13).length === 5, "13 路五星");
  ok(I.starPoints(9).length === 5, "9 路五星");
  ok(I.starPoints(5).length === 0, "5 路无星");
});
check("坐标记法跳过 I", () => {
  ok(I.coordLabel(0, 0, 19) === "A19", "左上角 A19");
  ok(I.coordLabel(3, 15, 19) === "D4", "D4");
  ok(I.coordLabel(8, 10, 19) === "J9", "第 9 列跳过 I 记作 J");
});

/* ---------- 5b. VW 局部视图渲染 ---------- */
console.log("[5b] VW 局部视图");
check("裁剪几何", () => {
  const n = 9;
  const grid = new Int8Array(n * n);
  grid[0] = 1; grid[IDX(n, 4, 4)] = 2; grid[IDX(n, 8, 8)] = 1; // (0,0) 在窗外，(4,4) 在窗内
  const geo = I.renderBoardSVG({
    n: n, grid: grid, showCoords: true, vw: { x0: 3, y0: 3, x1: 6, y1: 6 },
  });
  ok(geo.w === 26 * 2 + 3 * 30, "裁剪宽度 = 边距×2 + 3 格");
  ok(geo.mx < 0 && geo.my < 0, "视口偏移为负（棋盘原点在窗口外）");
  const lineCount = (geo.svg.match(/<line /g) || []).length;
  ok(lineCount === 8, "只画窗口内 4+4 条网格线，实际 " + lineCount);
  ok((geo.svg.match(/<circle cx="[^"]*" cy="[^"]*" r="14\.1/g) || []).length === 1, "窗内棋子渲染（窗外棋子不画）");
  // 坐标为字母/数字分开的 text：窗口内只有 D..G 与行号 6..3
  ok(geo.svg.includes(">D<") && geo.svg.includes(">G<") && !geo.svg.includes(">A<") && !geo.svg.includes(">B<"), "列字母只标窗口范围");
  ok(geo.svg.includes(">6<") && geo.svg.includes(">3<") && !geo.svg.includes(">9<") && !geo.svg.includes(">1<"), "行号只标窗口范围");
});
check("无 VW 时与旧几何一致", () => {
  const n = 9;
  const geo = I.renderBoardSVG({ n: n, grid: new Int8Array(n * n), showCoords: true });
  ok(geo.w === 26 * 2 + 8 * 30 && geo.mx === 26 && geo.my === 26, "整盘几何不变");
});
check("手数让位给标记", () => {
  const n = 5;
  const grid = new Int8Array(n * n);
  grid[6] = 1;  // (1,1) 有标记
  grid[12] = 2; // (2,2) 无标记
  const geo = I.renderBoardSVG({
    n: n, grid: grid, showNums: true, numMap: { 6: 7, 12: 9 },
    marks: [{ t: "triangle", x: 1, y: 1 }],
  });
  ok(!geo.svg.includes(">7</text>"), "带标记的点不画手数");
  ok(geo.svg.includes(">9</text>"), "无标记的点正常画手数");
  ok(geo.svg.includes("<path"), "标记正常绘制");
});
check("VW 窗口内点击换算", () => {
  const n = 9;
  const geo = I.renderBoardSVG({ n: n, grid: new Int8Array(n * n), showCoords: true, vw: { x0: 3, y0: 3, x1: 6, y1: 6 } });
  // 窗口左上交叉点 (3,3) 的视口坐标 = 边距 26
  const x = Math.round((26 - geo.mx) / geo.cell);
  const y = Math.round((26 - geo.my) / geo.cell);
  ok(x === 3 && y === 3, "视口左上角换算回 (3,3)");
});

/* ---------- 5c. 做题模式辅助函数 ---------- */
console.log("[5c] 做题辅助");
check("findChildMove 命中 / 未命中", () => {
  const g = I.parseSGF("(;GM[1]SZ[9];B[cc](;W[gg];B[gc])(;W[gc]))");
  const bcc = g[0].root.children[0];
  ok(!!I.findChildMove(bcc.children, 2, 6, 6), "命中 W[gg] 分支");
  ok(I.findChildMove(bcc.children, 2, 4, 4) === null, "未命中返回 null");
  ok(I.findChildMove(bcc.children, 1, 6, 6) === null, "颜色不同不命中");
});
check("isProblemSGF", () => {
  ok(I.isProblemSGF(I.parseSGF("(;GM[1]SZ[9]AB[cc][dd];W[ee])")[0].root) === true, "根节点带 AB → 题目");
  ok(I.isProblemSGF(I.parseSGF("(;GM[1]SZ[9]AW[cc]PL[B]PB[黑]PW[白])")[0].root) === true, "根节点带 AW → 题目");
  ok(I.isProblemSGF(I.parseSGF("(;GM[1]SZ[9];B[cc])")[0].root) === false, "普通对局 → 非题目");
});
check("vwBoxOf 沿路径收集 / 空值清除", () => {
  const g = I.parseSGF("(;GM[1]SZ[9]VW[aa:cc];B[dd]VW[ee:gg];W[hh];B[]VW[])");
  const root = g[0].root;
  const n1 = root.children[0], n2 = n1.children[0], n3 = n2.children[0];
  const boxRoot = I.vwBoxOf([root]);
  ok(boxRoot !== null && boxRoot.x1 === 2, "根 VW[aa:cc] → 0..2");
  const boxN2 = I.vwBoxOf([root, n1, n2]);
  ok(boxN2 !== null && boxN2.x0 === 4 && boxN2.x1 === 6, "W[hh] 无 VW，沿用 ee:gg");
  ok(I.vwBoxOf([root, n1, n2, n3]) === null, "空值 VW[] 清除窗口");
});
check("mainLineLeaf 沿首分支到底", () => {
  const g = I.parseSGF("(;GM[1]SZ[9];B[cc](;W[gg];B[gc])(;W[gc]))");
  const leaf = I.mainLineLeaf(g[0].root);
  ok(leaf.children.length === 0 && leaf.props.B && leaf.props.B[0] === "gc", "沿第一分支走到 B[gc] 叶子");
});

/* ---------- 5d. 畸形 SGF 容错 ---------- */
console.log("[5d] 畸形 SGF");
check("连续分号 / 空节点", () => {
  const g = I.parseSGF("(;;GM[1]SZ[9];;B[cc])");
  ok(g.length === 1, ";; 不炸解析器");
  // 链：根(空) → GM/SZ 节点 → 空节点 → B[cc]
  const mid = g[0].root.children[0].children[0];
  ok(Object.keys(mid.props).length === 0, "中间空节点无属性");
  const leaf = mid.children[0];
  const st = I.boardFor(leaf, 9); // SZ 在链中段，boardSizeOf 只读根 → 用回退 9
  ok(st.moveCount === 1 && st.grid[IDX(9, 2, 2)] === 1, "空节点不参与局面");
});
check("完全空的树", () => {
  const g = I.parseSGF("(;)");
  ok(g.length === 1 && Object.keys(g[0].root.props).length === 0, "(;) 解析为无属性根");
});
check("坏坐标记录为 error 不中断", () => {
  const g = I.parseSGF("(;GM[1]SZ[9];B[];W[];B[zz])");
  const leaf = g[0].root.children[0].children[0].children[0];
  const st = I.boardFor(leaf, 19);
  ok(st.error && st.error.reason === "badpoint", "超界坐标 zz 记录为 badpoint");
  ok(st.moveCount === 3, "前面的停一手照常计数");
});
check("重复属性合并 / 未闭合值抛错", () => {
  const g = I.parseSGF("(;GM[1]C[a]C[b])");
  ok(g[0].root.props.C.length === 2 && g[0].root.props.C[1] === "b", "重复 C 合并为数组");
  let threw = false;
  try { I.parseSGF("(;C[abc"); } catch (e) { threw = true; }
  ok(threw, "值未闭合抛错");
});
check("多盘棋 Collection", () => {
  const g = I.parseSGF("(;GM[1]SZ[9];B[cc])(;GM[1]SZ[13];B[dd])");
  ok(g.length === 2, "两盘棋各自成树");
  ok(I.boardSizeOf(g[1].root, 19) === 13, "第二盘 SZ=13");
});

/* ---------- 6. 术语数据完整性 ---------- */
console.log("[6] 术语库");
check("字段完整 / 分类合法", () => {
  const catIds = new Set(I.TERM_CATS.map((c) => c.id));
  let bad = 0;
  for (const term of I.TERMS) {
    if (!catIds.has(term.c) || !term.zh || !term.en || !term.d || !term.d.zh || !term.d.en) bad++;
  }
  ok(bad === 0, I.TERMS.length + " 条术语字段完整、分类合法");
  ok(I.TERMS.length >= 50, "术语量 ≥ 50（当前 " + I.TERMS.length + "）");
  ok(I.TERM_CATS.length === 6, "六个分类");
});

/* ---------- 7. 模板可被自身解析 ---------- */
console.log("[7] 模板");
check("templateSGF 可解析", () => {
  for (const size of [9, 13, 19]) {
    const g = I.parseSGF(I.templateSGF(size));
    ok(I.boardSizeOf(g[0].root, 19) === size, "模板 SZ=" + size);
  }
});

/* ---------- 8. activate 注册路径（mock ctx） ---------- */
console.log("[8] activate 注册路径");
const asyncChecks = [];
asyncChecks.push(awaitCheck("mock ctx 全量注册", async () => {
  const regs = { views: [], panels: [], commands: [], ribbons: [], codeBlocks: {}, schema: null };
  const mockCtx = {
    i18n: { t: (k, pairs) => pairs.zh, language: () => "zh" },
    settings: {
      get: async () => ({}),
      set: async () => {},
      defineSchema: (f) => { regs.schema = f; },
      onChange: () => () => {},
    },
    ui: {
      command: (s) => regs.commands.push(s.id),
      panel: (s) => regs.panels.push(s.id),
      ribbon: () => regs.ribbons.push("ribbon"),
      notice: () => {},
      openPanel: () => {},
      readClipboard: async () => "(;GM[1])",
    },
    views: { register: (s) => regs.views.push(s.id) },
    markdown: { codeBlock: (tag, h) => { regs.codeBlocks[tag] = h; } },
    vault: {
      read: async () => I.templateSGF(19),
      write: async () => {},
      create: async (p) => ({ path: p }),
      uniquePath: async () => "test.sgf",
    },
    storage: { document: () => ({ get: async () => undefined, set: async () => {} }) },
    openFile: async () => {},
    active: { insert: () => {} },
  };
  await plugin.activate(mockCtx);
  ok(regs.views.includes("sgf"), "注册 .sgf 视图");
  ok(regs.panels.includes("terms"), "注册术语面板");
  ok(regs.commands.length >= 4, "命令 ≥ 4（当前 " + regs.commands.length + "）");
  ok(regs.codeBlocks.sgf && regs.codeBlocks.weiqi, "注册 sgf / weiqi 代码块");
  ok(Array.isArray(regs.schema) && regs.schema.length === 4, "设置 schema 四项");
  ok(typeof plugin.deactivate === "function", "deactivate 存在");
}));

/* ---------- 9. manifest 合规静态检查 ---------- */
console.log("[9] manifest 合规");
check("manifest 字段", () => {
  const fs = require("fs");
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  ok(m.sdk === 1, "sdk:1");
  ok(!!(m.nameI18n && m.nameI18n.zh), "nameI18n.zh 存在");
  ok(!!(m.descriptionI18n && m.descriptionI18n.zh), "descriptionI18n.zh 存在");
  ok(["editing", "navigation", "data", "files", "visualization", "ai", "appearance", "integration", "fun", "other"].includes(m.category), "category 合法: " + m.category);
  ok(/^0\.4\./.test(m.minAppVersion), "minAppVersion 为 0.4.x: " + m.minAppVersion);
  ok(m.styles === "styles.css", "styles 声明 styles.css");
  ok(Array.isArray(m.permissions) && m.permissions.length > 0, "显式声明权限");
});

Promise.all(asyncChecks).then(() => {
  console.log(failures === 0 ? "\n全部通过 ✓" : "\n存在失败项 ✗ = " + failures);
  process.exit(failures === 0 ? 0 : 1);
});

/**
 * 券面の見本（SVG）。デスクトップ版（Qt の QPainter で描く）の券面の見本を移したもの。
 *
 * マルス券の実際の大きさの比（縦 57.5mm × 横 85mm / 120mm）で描く。座標・字の大きさはすべて mm で、
 * viewBox も mm（0 0 横 57.5）。描く内容は Python の gui/face.ticket_face の戻り値（dict を JS のオブジェクトにしたもの）。
 *
 *   renderTicket(face)  → <svg>。幅は 120mm 券に対する割合（%）なので、同じ入れ物に入れると 85mm 券は
 *                          120mm 券より短く見える（Qt で倍率を 120mm 券が入る大きさで決めているのと同じ）。
 *   ticketCaption(face) → 券面の下に出す説明（face.caption）。
 *
 * 文字の幅（「乗車券」の下線の長さ・割引印章の枠・横に縮める量）は、Qt の QFontMetricsF の代わりに
 * canvas の measureText で同じ字体を測って mm に直す。
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

const TICKET_HEIGHT_MM = 57.5;

const INK = '#1d2b2a';
const RED = '#d32f2f';
const PAPER = '#e6f4ee';
const BAND = '#c3e6e4';
const EDGE = '#7fa79f';

// 券面の字体（デスクトップ版と同じく MS ゴシックを先に。ない端末では BIZ UD ゴシック・
// 游ゴシック・ヒラギノ角ゴ・Noto Sans の順）
const FONT_FAMILY = '"MS Gothic", "ＭＳ ゴシック", "BIZ UDGothic", "Yu Gothic", "Hiragino Sans", ' +
  '"Noto Sans CJK JP", "Noto Sans JP", sans-serif';

// まだ計算していないとき（face.ticket_face(None, ...) と同じ）
const EMPTY_FACE = { state: 'empty', width_mm: 85, message: '計算開始で、ここに券面の見本を表示します。', caption: '' };

// 経由印字の1文字のバイト数（face.print_cost と同じ。「・」は 1、それ以外は英数字も 2）
const printCost = (ch) => (ch === '・' ? 1 : 2);

// SVG に書く数値（mm）は小数第3位まで
const num = (v) => String(Math.round(v * 1000) / 1000);

// ------------------------------------------------------------------ 文字の幅（QFontMetricsF の代わり）

const MEASURE_PX = 100;     // この大きさの字で測って mm に直す
let measurer;               // undefined: まだ作っていない / null: canvas が使えない（MS ゴシックの幅で概算）
let measurerFont = '';

function measureContext(bold) {
  if (measurer === undefined) {
    measurer = null;
    try {
      const canvas = typeof document !== 'undefined' ? document.createElement('canvas')
        : typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : null;
      measurer = (canvas && canvas.getContext('2d')) || null;
    } catch {
      measurer = null;
    }
  }
  const font = `${bold ? 'bold ' : ''}${MEASURE_PX}px ${FONT_FAMILY}`;
  if (measurer && font !== measurerFont) {
    measurer.font = font;
    measurerFont = font;
  }
  return measurer;
}

// 半角の字（MS ゴシックでは幅 0.5em。canvas が使えないときの概算用）
const isHalfWidth = (ch) => /[\u0020-\u007e\u00a5\uff61-\uff9f]/.test(ch);

/** 文字列の幅（mm）。spacing は字間（Qt の AbsoluteSpacing と同じく、最後の字の後ろの分も数える）。 */
function textWidth(str, size, bold = false, spacing = 0) {
  const chars = Array.from(str);
  const ctx = measureContext(bold);
  const em = ctx ? ctx.measureText(str).width / MEASURE_PX
    : chars.reduce((sum, ch) => sum + (isHalfWidth(ch) ? 0.5 : 1), 0);
  return em * size + spacing * chars.length;
}

/** 字のベースラインから上・下の高さ（mm。Qt の ascent・descent。MS ゴシックは 0.859・0.141 em）。 */
function fontExtent(size, bold = false) {
  const ctx = measureContext(bold);
  const m = ctx ? ctx.measureText('国') : null;
  if (m && m.fontBoundingBoxAscent > 0) {
    return { ascent: m.fontBoundingBoxAscent / MEASURE_PX * size, descent: m.fontBoundingBoxDescent / MEASURE_PX * size };
  }
  return { ascent: 0.859375 * size, descent: 0.140625 * size };
}

// ------------------------------------------------------------------ SVG の部品

function node(parent, tag, attrs = {}) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== null && value !== undefined && value !== false) {
      e.setAttribute(key, typeof value === 'number' ? num(value) : value);
    }
  }
  parent.appendChild(e);
  return e;
}

function rect(parent, x, y, w, h, attrs = {}) {
  return node(parent, 'rect', { x, y, width: w, height: h, ...attrs });
}

/** 線（Qt の QPen の既定と同じく、端は線の太さの半分だけ四角く伸ばす）。width は mm。 */
function line(parent, x1, y1, x2, y2, color, width) {
  return node(parent, 'line', { x1, y1, x2, y2, stroke: color, 'stroke-width': width, 'stroke-linecap': 'square' });
}

/** 枠だけの四角。dashed は Qt の DashLine（線の太さの 4 倍の線・2 倍の空き）。 */
function frame(parent, x, y, w, h, color, width, dashed = false) {
  return rect(parent, x, y, w, h, {
    fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linejoin': 'bevel',
    'stroke-linecap': dashed ? 'square' : null,
    'stroke-dasharray': dashed ? `${num(4 * width)} ${num(2 * width)}` : null,
  });
}

/**
 * 文字列を描き、描いた幅（mm）を返す。base はベースラインの位置。
 * maxW を超えるときは横に縮める。spacing は字間（mm）。
 * 右寄せ・中央は text-anchor でブラウザーにそろえさせる（小さい字でビットマップの字形が使われ、
 * 実際の幅が測った幅と少し違っても、右端・中央がずれない）。
 */
function text(parent, x, base, str, size, { color = INK, bold = false, align = 'left', maxW = 0, spacing = 0 } = {}) {
  str = String(str ?? '');
  if (!str) return 0;
  const w = textWidth(str, size, bold, spacing);
  const squeeze = maxW > 0 && w > maxW;
  const t = node(parent, 'text', {
    x, y: base, 'font-size': size, fill: color,
    'text-anchor': align === 'right' ? 'end' : align === 'center' ? 'middle' : null,
    'font-weight': bold ? 'bold' : null,
    'letter-spacing': spacing || null,
    textLength: squeeze ? maxW : null,
    lengthAdjust: squeeze ? 'spacingAndGlyphs' : null,
  });
  t.textContent = str;
  return squeeze ? maxW : w;
}

// 行頭に置かない字（閉じ括弧・句読点・中黒・長音・小書きの仮名など）と行末に置かない字（開き括弧など）
const NO_LINE_START = new Set(Array.from(
  '、。，．,.:;!?)]}）〕］｝〉》」』】〙〗・：；！？ー～〜ゝゞヽヾ々ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ%％'));
const NO_LINE_END = new Set(Array.from('([{（〔［｛〈《「『【〘〖￥＄$'));
const isSpace = (ch) => /\s/u.test(ch);
const isAsciiWord = (ch) => /[!-~]/.test(ch);

/** prev と next の間で折り返せるか（Qt の行分け（UAX #14）のおおまかな形。英数字の並びは切らない）。 */
function canBreak(prev, next) {
  if (isSpace(next)) return false;
  if (isSpace(prev)) return true;
  if (NO_LINE_START.has(next) || NO_LINE_END.has(prev)) return false;
  return !(isAsciiWord(prev) && isAsciiWord(next));
}

/** 文字列を幅 maxW（mm）に収まるよう行に分ける（Qt の TextWordWrap。入りきらない語はそのままはみ出す）。 */
function wrapText(str, size, maxW) {
  const lines = [];
  for (const para of String(str).split('\n')) {
    const chars = Array.from(para);
    let current = '';
    let start = 0;
    for (let i = 1; i <= chars.length; i++) {
      if (i < chars.length && !canBreak(chars[i - 1], chars[i])) continue;
      const piece = chars.slice(start, i).join('');
      start = i;
      if (current && textWidth((current + piece).trimEnd(), size) > maxW) {
        lines.push(current.trimEnd());
        current = piece;
      } else {
        current += piece;
      }
    }
    lines.push(current.trimEnd());
  }
  return lines;
}

// clipPath の id（同じページに券面がいくつあっても重ならないように）
const CLIP_PREFIX = `ticket-clip-${Math.random().toString(36).slice(2, 8)}-`;
let clipCount = 0;

/** 四角で切る <g>（Qt の drawText(rect, ...) は枠からはみ出す分を切る）。 */
function clipped(parent, x, y, w, h) {
  const id = CLIP_PREFIX + (++clipCount);
  rect(node(node(parent, 'defs'), 'clipPath', { id }), x, y, w, h);
  return node(parent, 'g', { 'clip-path': `url(#${id})` });
}

/**
 * 枠の中に折り返して描く（Qt の drawText(rect, AlignHCenter | (AlignVCenter | AlignTop) | TextWordWrap)）。
 * 行の間隔は字の高さ（ascent + descent）。
 */
function textBox(parent, x, y, w, h, str, size, color, valign) {
  if (w <= 0 || h <= 0) return;
  const lines = wrapText(str, size, w);
  const { ascent, descent } = fontExtent(size);
  const lineH = ascent + descent;
  const top = valign === 'center' ? y + (h - lineH * lines.length) / 2 : y;
  const g = clipped(parent, x, y, w, h);
  lines.forEach((ln, i) => text(g, x + w / 2, top + lineH * i + ascent, ln, size, { color, align: 'center' }));
}

// ------------------------------------------------------------------ 券面

/** 券の紙（角の丸い四角）。縁の線は Qt と同じく画面上で 1.2px。 */
function paper(g, w, fill, edge, dashed = false) {
  rect(g, 0, 0, w, TICKET_HEIGHT_MM, {
    rx: 2.2, ry: 2.2, fill, stroke: edge, 'stroke-width': 1.2, 'vector-effect': 'non-scaling-stroke',
    'stroke-linecap': dashed ? 'square' : null, 'stroke-dasharray': dashed ? '4.8 2.4' : null,
  });
}

/** まだ計算していない・計算できない（'empty' / 'error'）: 破線の紙に見出しと説明。 */
function drawPlaceholder(g, face, w) {
  const error = face.state === 'error';
  paper(g, w, '#fafafa', error ? '#c62828' : '#9e9e9e', true);
  if (face.title) {
    text(g, w / 2, 16, face.title, 5.0, { color: error ? RED : '#757575', bold: true, align: 'center', maxW: w - 8 });
  }
  textBox(g, 6, 21, w - 12, 30, face.message ?? '', 3.4, error ? RED : '#616161', 'center');
}

/** 出札補充券（マルス端末では発券できない）。 */
function drawSupplement(g, face, w) {
  paper(g, w, '#f7f1e1', '#a08f6a', true);
  if (face.child_mark) childMark(g, w - 11.0, 3.0);
  text(g, w / 2, 13.5, '出札補充券', 7.0, { color: RED, bold: true, align: 'center', spacing: 1.5 });
  text(g, w / 2, 20.0, 'マルス端末では発券できません', 3.2, { color: RED, align: 'center' });
  text(g, w / 2, 29.0, `${face.departure ?? ''} → ${face.arrival ?? ''}`, 4.6,
    { bold: true, align: 'center', maxW: w - 10 });
  text(g, w / 2, 35.5, `運賃 ${face.fare ?? ''}`, 3.6, { align: 'center' });
  const notes = (face.notes || []).join('\n');
  if (notes) textBox(g, 5.0, 38.5, w - 10.0, TICKET_HEIGHT_MM - 40.5, notes, 2.6, '#5d4037', 'top');
}

/** 85mm 券・120mm 券。 */
function drawTicket(g, face, w) {
  paper(g, w, PAPER, EDGE);
  rect(g, 0.4, 36.4, w - 0.8, 7.0, { fill: BAND });          // 地の帯
  // 乗車券（幹在識別記号があるときは下線の代わりに記号）
  const cx = w * 0.36;
  const tw = text(g, cx, 8.8, face.title ?? '乗車券', 3.6, { align: 'center', spacing: 1.4 });
  if (face.kanzai_marks) {
    kanzaiMarks(g, face.kanzai_marks, cx);
  } else {
    line(g, cx - tw / 2, 9.9, cx + tw / 2, 9.9, INK, 0.25);
  }
  let childX = w * 0.66;
  if (face.shinkansen_mark) {
    // 新幹線経由: 「乗車券　　（幹）」
    const kx = cx + tw / 2 + 5.0;
    const kw = text(g, kx, 8.8, '（幹）', 3.4);
    childX = Math.max(childX, kx + kw + 2.5);
  }
  if (face.child_mark) childMark(g, childX, 3.4);
  // 発駅 → 着駅
  const mid = w / 2;
  station(g, face.departure ?? '', 4.5, mid - 4.0, 19.6);
  text(g, mid, 19.0, '→', 5.0, { bold: true, align: 'center' });
  station(g, face.arrival ?? '', mid + 4.0, w - 4.5, 19.6);
  // 経由
  via(g, face, w);
  // 有効期間・運賃
  text(g, 7.0, 31.8, face.validity ?? '', 3.1, { maxW: w * 0.62 });
  text(g, w - 6.0, 32.0, face.fare ?? '', 4.4, { align: 'right' });
  if (face.no_stopover) text(g, 8.5, 35.4, '下車前途無効', 2.7, { spacing: 0.25 });
  // 下の欄
  text(g, 5.5, 49.8, face.issued ?? '', 2.9);
  text(g, w * 0.34, 49.8, '見本', 2.9, { color: RED });
  if (face.stamp) stamp(g, face.stamp, w - 5.0);
  if (face.gate_x) {
    // 120mm 券: 自動改札機非対応の Ⓧ
    const x = w - 6.0;
    const y = 53.6;
    node(g, 'circle', { cx: x, cy: y, r: 2.1, fill: 'none', stroke: INK, 'stroke-width': 0.25 });
    text(g, x, y + 1.05, 'X', 2.9, { bold: true, align: 'center' });
  }
  if (face.invalid) invalidMark(g, w);
}

/** 経路が無効: 赤い枠の「発券不可（経路が無効）」を斜めに重ねる。 */
function invalidMark(g, w) {
  const label = '発券不可（経路が無効）';
  const size = 3.6;
  const tw = textWidth(label, size, true) + 4.0;
  const box = { x: -tw / 2, y: -3.6, w: tw, h: 6.4 };
  const grp = node(g, 'g', { transform: `translate(${num(w / 2)} 41) rotate(-10)` });
  rect(grp, box.x, box.y, box.w, box.h, {
    fill: '#ffffff', 'fill-opacity': 190 / 255, stroke: RED, 'stroke-width': 0.5, 'stroke-linejoin': 'bevel',
  });
  // 枠の中の上下中央（Qt の AlignCenter: 字の高さ ascent + descent を枠の中央に）
  const { ascent, descent } = fontExtent(size, true);
  text(grp, 0, box.y + (box.h - ascent - descent) / 2 + ascent, label, size, { color: RED, bold: true, align: 'center' });
}

const KANZAI_PITCH = 2.6;   // 幹在識別記号1個の幅（mm）。実券（85mm 券）では12個で約 31mm
const KANZAI_SIZE = 3.0;    // 記号の大きさ（mm）

/** 幹在識別記号（■□・）を「乗車券」の下に、中央をそろえて等間隔に並べる。 */
function kanzaiMarks(g, marks, cx) {
  const chars = Array.from(marks);
  const left = cx - KANZAI_PITCH * chars.length / 2;
  chars.forEach((ch, i) => text(g, left + KANZAI_PITCH * (i + 0.5), 12.7, ch, KANZAI_SIZE, { align: 'center' }));
}

/** 小児: 黒地に白抜きの「小」。 */
function childMark(g, x, y) {
  const bw = 6.2;
  const bh = 6.8;
  rect(g, x, y, bw, bh, { fill: '#111111' });
  text(g, x + bw / 2, y + bh * 0.80, '小', 5.0, { color: '#ffffff', bold: true, align: 'center' });
}

/** 割引印章（右下に右寄せの2行）: 「手　帳［健割］」（健割は細い枠で囲む）と「を携帯して下さい」。 */
function stamp(g, st, right) {
  const size = 2.7;
  const base1 = 46.6;
  const base2 = 49.8;
  text(g, right, base2, st.line2 ?? '', size, { align: 'right' });
  const word = st.box ?? '';
  const bw = textWidth(word, size) + 1.2;
  frame(g, right - bw, base1 - size - 0.2, bw, size + 0.9, INK, 0.18);
  text(g, right - bw / 2, base1, word, size, { align: 'center' });
  text(g, right - bw - 0.6, base1, st.carry ?? '', size, { align: 'right' });
}

/** 駅名（「[区]東京都区内」は「区」を枠で囲む。「(讃)高松」は「(讃)」を小さく添える）。left〜right の中央に置く。 */
function station(g, label, left, right, base) {
  const size = 6.4;
  let box = null;
  let prefix = null;
  let name = label || '';
  let mo = /^\[(.)\](.+)$/u.exec(name);
  if (mo) [, box, name] = mo;
  mo = /^\((.+?)\)(.+)$/u.exec(name);
  if (mo) [, prefix, name] = mo;
  const len = Array.from(name).length;
  const spacing = len === 2 ? size * 0.9 : len === 3 ? size * 0.4 : 0;    // 2・3文字の駅名は字間を空ける
  const boxW = box ? size * 0.82 : 0;
  const gap = box ? 0.8 : 0;
  const avail = right - left;
  let nameW = textWidth(name, size, true, spacing);
  if (spacing) nameW -= spacing;                    // 最後の文字の後ろの空きは数えない
  const maxName = avail - boxW - gap;
  const drawnW = Math.min(nameW, maxName);
  const x = left + (avail - (boxW + gap + drawnW)) / 2;
  if (box) {
    const bs = size * 0.78;
    frame(g, x, base - bs - 0.2, bs, bs, INK, 0.25);
    text(g, x + bs / 2, base - 1.2, box, size * 0.55, { bold: true, align: 'center' });
  }
  const nx = x + boxW + gap;
  if (prefix) text(g, nx, base - size * 0.95, `(${prefix})`, size * 0.36);
  const fits = nameW <= maxName;
  text(g, nx, base, name, size, { bold: true, maxW: fits ? 0 : maxName, spacing: fits ? spacing : 0 });
}

/** 経由印字を1文字ずつ、全角 2・「・」1 の枡に置く。使った幅（mm）を返す。 */
function cells(g, x0, base, str, cell, size, color) {
  let x = x0;
  for (const ch of str) {
    const w = cell * printCost(ch);
    text(g, x + w / 2, base, ch, size, { color, align: 'center' });
    x += w;
  }
  return x - x0;
}

/** 経由（入りきらない分は赤で次の行に「あふれ」として出す）。 */
function via(g, face, w) {
  const size = 2.55;
  const base = 24.6;
  const xLabel = 4.8;
  const lw = text(g, xLabel, base, '経由：', size);
  const x0 = xLabel + lw + 0.2;
  const capacity = Math.max(1, Math.trunc(Number(face.capacity) || 49));
  const cell = (w - 4.0 - x0) / capacity;
  cells(g, x0, base, face.via_fit ?? '', cell, size, INK);
  if (!face.overflow) return;
  const over = face.via_overflow ?? '';
  const xEnd = x0 + cell * capacity;
  line(g, xEnd + 0.3, base - size, xEnd + 0.3, base + 0.7, RED, 0.3);
  const base2 = base + 3.3;
  text(g, xLabel, base2, 'あふれ', size * 0.85, { color: RED, bold: true });
  if (over) {
    const used = cells(g, x0, base2, over, cell, size, RED);
    frame(g, x0 - 0.4, base2 - size - 0.2, used + 0.8, size + 1.0, RED, 0.22, true);
  } else {
    text(g, x0, base2, `${face.overflow_bytes ?? 0}バイトあふれ`, size, { color: RED });
  }
}

/** 読み上げ用の説明（aria-label）。 */
function describe(face) {
  if (face.state === 'ticket') {
    return [face.title ?? '乗車券', `${face.departure ?? ''} → ${face.arrival ?? ''}`, `経由：${face.via ?? ''}`,
      face.validity, face.fare, face.invalid ? '発券不可（経路が無効）' : ''].filter(Boolean).join(' ');
  }
  if (face.state === 'supplement') {
    return `出札補充券 ${face.departure ?? ''} → ${face.arrival ?? ''} 運賃 ${face.fare ?? ''}`;
  }
  return [face.title, face.message].filter(Boolean).join(' ');
}

// ------------------------------------------------------------------ 公開

/**
 * 券面の見本の <svg> を作る。face は gui/face.ticket_face の戻り値（state: 'empty' | 'error' | 'ticket' | 'supplement'）。
 * face がなければ「まだ計算していない」の見本。
 */
export function renderTicket(face) {
  face = face || EMPTY_FACE;
  const w = Number(face.width_mm) || 85;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${num(w)} ${num(TICKET_HEIGHT_MM)}`);
  svg.setAttribute('font-family', FONT_FAMILY);
  svg.setAttribute('lang', 'ja');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', describe(face));
  // 幅は券の長さ × --ticket-mm（既定は実寸の 1.2 倍。CSS の mm）。85mm 券は 120mm 券より短い。
  // 狭い画面では幅いっぱいまで縮む。高さは viewBox の縦横比から決まる
  svg.style.width = `calc(${num(w)} * var(--ticket-mm, 1.2mm))`;
  svg.style.maxWidth = '100%';
  svg.style.height = 'auto';
  svg.style.display = 'block';
  svg.style.marginInline = 'auto';      // Qt と同じく左右の中央に置く（上下の余白は使う側で）
  svg.style.overflow = 'visible';       // 紙の縁の線・はみ出した経由を切らない（Qt と同じ）
  svg.style.whiteSpace = 'pre';         // 「12月 6日」などの空白をそのまま
  svg.dataset.widthMm = String(w);
  const state = face.state;
  if (state === 'ticket') {
    drawTicket(svg, face, w);
  } else if (state === 'supplement') {
    drawSupplement(svg, face, w);
  } else {
    drawPlaceholder(svg, face, w);
  }
  return svg;
}

/** 券面の下に出す説明（Qt では face['caption'] があればそれを出す）。 */
export function ticketCaption(face) {
  return (face && face.caption) || '';
}

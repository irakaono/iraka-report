// Phase F / F-3 Ver1-1 — 軒の出（overhang）回帰。★LOCK 前 必須。
//   背景：実例13邸「だけ」で overhang 経路の穴（面ごと offset が split の pinch 点から斜辺を生やし、共有頂点固定だと
//     ケラバが斜辺化）を見逃した。同じ轍を踏まないため、**複数形状 × overhang** で不変条件を機械固定する。
//   ★核心不変条件（overhang 後）：(1) 棟が中央に1本のまま維持 (2) **斜辺なし（全辺 軸平行）** (3) 谷/隅棟が生えない
//     (4) 面積が単調増加（外へ拡張）(5) 差分適用（Studio applyOverhang は delta を重ねる）でも同じ結果へ収束。
//   ★方針：offsetRoofFacesOutward は「外形復元→外形なり offset→再分割」。面を直接 offset しない＝pinch 斜辺を回避。
//   ★別実邸（実PDF由来）：実例13邸が特殊例でないことを確かめるため、実例6邸（本番経路で抽出した実屋根外形）も通す。
import { roofFaceInputs, offsetRoofFacesOutward } from '../src/geometry/roofFaces';
import { buildRoofModelFromFaces, edgeFaceCount, faceArea } from '../src/geometry/roofModel';
import { roleCounts } from '../src/geometry/roofEngine';
import { footprintToRoofOutline } from '../src/geometry/roofPipeline';
import { wallFilter } from '../src/geometry/wallFilter';
import { traceOutline } from '../src/geometry/contourTrace';
import type { Pt } from '../src/geometry/contourTrace';
import type { VecSegment } from '../src/geometry/topology';
import fix from './fixtures/case13-p3-axis.json';

let pass = 0; const fails: string[] = [];
const ok = (c: boolean, l: string) => { if (c) pass++; else fails.push(l); };
const mk = (p: number[][]): Pt[] => p.map((a) => ({ x: a[0], y: a[1] }));

const ATTRS = { trade: '屋根工事', item: 'roof_field' };
const build = (fs: { vertices: Pt[]; pitch: number; eaveEdgeIndex: number }[]) =>
  buildRoofModelFromFaces(fs.map((f) => ({ vertices: f.vertices, pitch: f.pitch, attrs: ATTRS, eaveEdgeIndex: f.eaveEdgeIndex })), { scale: 50 });
const diagonals = (m: ReturnType<typeof build>) => {
  const V = new Map(m.vertices.map((v) => [v.id, v] as const));
  return m.edges.filter((e) => { const a = V.get(e.v[0])!, b = V.get(e.v[1])!; return Math.abs(a.x - b.x) > 1e-3 && Math.abs(a.y - b.y) > 1e-3; }).length;
};
const ridges = (m: ReturnType<typeof build>) => [...edgeFaceCount(m).values()].filter((c) => c >= 2).length;
const planar = (m: ReturnType<typeof build>) => m.faces.reduce((s, f) => s + faceArea(m, f), 0);

// 1形状の overhang 不変条件をまとめて固定する共通ハーネス。
function checkShape(name: string, outline: Pt[], dpx = 12.5) {
  const base = roofFaceInputs(outline, undefined, { pitch: 5 });
  const m0 = build(base);
  const a0 = planar(m0);
  // ── base（overhang 前）：棟1本・斜辺なし。
  ok(ridges(m0) === 1, `${name}：base 棟1本（実 共有 ${ridges(m0)}）`);
  ok(diagonals(m0) === 0, `${name}：base 斜辺なし（実 ${diagonals(m0)}）`);

  const off = offsetRoofFacesOutward(base, dpx);
  const m1 = build(off);
  const rc1 = roleCounts(m1);
  // ── ★核心：overhang 後も 棟1本・斜辺なし・谷/隅棟なし・面積は外へ拡大。
  ok(off.length === base.length, `${name}：overhang 後も面数不変（実 ${off.length}/${base.length}）`);
  ok(rc1.ridge === 1, `${name}：★overhang 後も 棟が中央に1本（実 ${JSON.stringify(rc1)}）`);
  ok(diagonals(m1) === 0, `${name}：★overhang 後も 斜辺なし（＝ケラバが軸平行）（実 斜辺 ${diagonals(m1)}）`);
  ok(ridges(m1) === 1, `${name}：overhang 後も 共有棟辺は1本（実 ${ridges(m1)}）`);
  ok((rc1.valley ?? 0) === 0 && (rc1.hip ?? 0) === 0, `${name}：overhang で谷/隅棟が生えない（実 ${JSON.stringify(rc1)}）`);
  ok(planar(m1) > a0, `${name}：overhang で面積が外へ拡大（${Math.round(a0)}→${Math.round(planar(m1))}）`);

  // ── 差分適用（Studio applyOverhang は mm 差分を重ねる）：dpx を2回に割っても同じく健全。
  const half = offsetRoofFacesOutward(offsetRoofFacesOutward(base, dpx / 2), dpx / 2);
  const mh = build(half);
  ok(diagonals(mh) === 0 && roleCounts(mh).ridge === 1, `${name}：差分適用（½+½）でも 斜辺なし・棟1本（実 斜辺 ${diagonals(mh)} ridge ${roleCounts(mh).ridge}）`);
  ok(planar(mh) > a0, `${name}：差分適用でも面積が拡大（${Math.round(a0)}→${Math.round(planar(mh))}）`);

  // ── overhang 0 は無変換（同一参照＝履歴を汚さない）。
  ok(offsetRoofFacesOutward(base, 0) === base, `${name}：overhang 0 は無変換（同一参照）`);
}

// ── ① 実例13邸（実 PDF 由来・split で pinch 点が出る＝今回の不具合の震源）──────────────
const segs: VecSegment[] = (fix.segments as number[][]).map((a) => ({ x1: a[0], y1: a[1], x2: a[2], y2: a[3] }));
const cfg: any = fix.canonical;
const footprint = traceOutline(wallFilter(segs, cfg.wallFilter), cfg.contourTrace)!.polygon;
const case13Outline = footprintToRoofOutline(footprint).polygon;
// placeFootprint 相当（非整数スケール+オフセット）で実機の座標系を模す。
const case13Placed = case13Outline.map((p) => ({ x: Math.round(p.x * 0.7137 + 13.2), y: Math.round(p.y * 0.7137 + 9.8) }));
checkShape('実例13邸(実機配置)', case13Placed, 12.5);
// 実例13邸は外形なり2面（pinch を含む Outline）＝面積が Outline に一致（bbox 退化していない）ことも固定。
{
  const base = roofFaceInputs(case13Placed, undefined, { pitch: 5 });
  const m0 = build(base);
  const outlineArea = (() => { let a = 0; for (let i = 0; i < case13Placed.length; i++) { const p = case13Placed[i], q = case13Placed[(i + 1) % case13Placed.length]; a += p.x * q.y - q.x * p.y; } return Math.abs(a) / 2; })();
  ok(Math.abs(planar(m0) - outlineArea) <= 2, `実例13邸：外形なり2面＝面積保存（Outline ${Math.round(outlineArea)} / Σ面 ${Math.round(planar(m0))}）＝pinch を含む外形でも bbox 退化しない`);
}

// ── ② 別実邸：実例6様邸（実PDF「9.250730 1階 平面詳細図」を本番経路で抽出した実屋根外形）────────────
//   DropLanding と同じ既定で抽出：wallFilter{wtMax:11,minOverlap:20} → traceOutline{cell:2,dilate:3,minStep:24} → footprintToRoofOutline。
//   ★実例13邸が特殊例でないことの確認＝別の実住宅でも overhang 後に 棟1本・斜辺なし・谷なし・面積拡大 を満たす。
const mizukamiOutline = mk([[552, 192], [792, 192], [792, 720], [264, 720], [264, 240], [408, 240], [408, 408], [552, 408]]);
checkShape('実例6邸(実PDF)', mizukamiOutline, 12.5);
// 実機配置（非整数スケール+オフセット）でも同じく健全。
const mizukamiPlaced = mizukamiOutline.map((p) => ({ x: Math.round(p.x * 0.834 + 11.5), y: Math.round(p.y * 0.834 + 7.2) }));
checkShape('実例6邸(実機配置)', mizukamiPlaced, 20);

// 別実邸②：実例3様邸（実「建築確認図面」p2 1階平面図を本番経路で抽出した実屋根外形・凹みジョグ10頂点）。
const case3Outline = mk([[552, 144], [768, 144], [768, 672], [120, 672], [120, 288], [312, 288], [312, 336], [384, 336], [384, 240], [552, 240]]);
checkShape('実例3邸(実PDF)', case3Outline, 12.5);
const case3Placed = case3Outline.map((p) => ({ x: Math.round(p.x * 0.713 + 9.6), y: Math.round(p.y * 0.713 + 14.1) }));
checkShape('実例3邸(実機配置)', case3Placed, 25);

// ── ③ 合成形状（位相の多様性）：矩形／L／T／出窓ジョグ（bay）──────────────────────
//   いずれも overhang 経路で 斜辺なし・棟1本・面積拡大 が保たれること（外形なり or bbox どちらでも不変条件は同じ）。
checkShape('矩形', mk([[0, 0], [400, 0], [400, 240], [0, 240]]), 12.5);
checkShape('L字', mk([[0, 0], [600, 0], [600, 300], [300, 300], [300, 500], [0, 500]]), 25);
checkShape('T字', mk([[0, 0], [600, 0], [600, 200], [400, 200], [400, 500], [200, 500], [200, 200], [0, 200]]), 12.5);
checkShape('出窓ジョグ', mk([[0, 0], [200, 0], [200, -60], [360, -60], [360, 0], [560, 0], [560, 300], [0, 300]]), 20);

if (fails.length) { console.error('❌ 軒の出（overhang）回帰 FAIL:\n' + fails.map((f) => '  - ' + f).join('\n')); process.exit(1); }
console.log(`✅ 軒の出（overhang）回帰（F-3 Ver1-1・LOCK前必須）: 全 ${pass} 件合格（実例13邸＋別実邸2件 実例6邸/実例3邸＋矩形/L/T/bay × overhang で「棟1本・斜辺なし・谷なし・面積拡大・差分適用」を機械固定＝ケラバ斜め/棟消えの再発防止）`);

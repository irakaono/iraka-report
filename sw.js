/* 甍AI Field — Service Worker
 * 方針:
 *   - Network First（オンラインなら常に最新を取得。cache:'no-store'）。
 *   - 古い iraka-field-* キャッシュは activate 時に削除。
 *   - precache は耐性版（allSettled）。1ファイル欠けても SW 更新ごと止めない（原則10）。
 *   - リリースのたびに CACHE_NAME を上げること（RELEASE_CHECKLIST 参照）。
 */
const CACHE_NAME = 'iraka-field-v2.44.1'; // v2.44.1: お客様の実名・住所を公開ファイルから外した。以前： // v2.44.0: 下書き保存の修正（正本を端末のIndexedDBへ・入力から約1秒で自動保存・保存状態の表示・新しい画面／リセット後に前の下書きを上書きしない・下書き保存で名前を付ける・iPhoneで上のボタンが隠れない）。 / v2.43.0: 保証申請書メーカー（hosho.html）を追加。 / v2.42.0: 印刷時の写真ランダム欠落を修正（img.decode()完了待ち・4枚ずつ処理・印刷が始まらない事故の防止）。 // v2.41.0: [F]軒の出（overhang）でケラバが斜辺になる不具合を修正＝offsetRoofFacesOutward を「外形復元→外形なりoffset→再分割」に変更。面を直接offsetすると split の pinch 点（外形なり2面が自己接触する頂点）から斜辺が生えていた真因。棟は中央に1本のまま・全辺 軸平行（ケラバ軸平行）を保ち面積は外へ拡大。LOCK前必須の overhang 回帰（実例13邸+矩形/L/T/bay × overhang で 棟1本・斜辺なし・谷なし・面積拡大・差分適用 を機械固定）を追加。 / v2.40.0: [F]軒の出（overhang）で棟が消える不具合を修正＝offsetRoofFacesOutward が共有頂点（棟/谷）を固定して外周だけ外へ拡張（面ごと素朴offsetが棟の共有を壊していた／実機で棟が出なかった真因）。 / v2.39.2: [F]再公開トリガー（内容は v2.39.1 と同じ）。 / v2.39.1: [F]Ver1-1 修正＝外形なり2面で「棟が中央に1本」創発することを保証（キャンバス配置の丸めで辺が潰れても棟が消えない：丸め→整形→軒index確定の順＋clean gable でなければ bbox フォールバック）。 / v2.39.0: [A]F-3 Ver1-1 外形なり面分割＝屋根下書きを bbox 近似から Resolver 外形なりの2面へ（L字/凹みに沿う・面積が実物に寄る）。面積保存を満たさない複雑形は安全に bbox へフォールバック。谷/方位別pitch/下屋は Ver1-3/1-2/1-4。 / v2.38.0: [A]Phase F 配線＝認識した建物外形を屋根として解釈（F-1→F-2→Resolver→F-3）。下書きが1面→分割面になり、ポーチ/出窓が外れ、棟/軒/ケラバ役割が創発。Runtime は RoofModel が正（F-4 RoofConfiguration は消費者待ちで経路外）。 / v2.37.0: [A]Phase E＝認識した建物外形(Building Footprint Candidate)をStudioへ結線。PDFを開くと実建物形状で下書きが置かれ、青い角つまみを壁角へドラッグで吸着する(Human Confirmation Layer)。認識失敗時は従来のプリセット下書きへ自動フォールバック(安全)。 / v2.36.0: [A]Phase B-1 編集性改善＝(1)屋根編集にも統合Undo/Redo（頂点移動・形・↻回転・下屋・水上変更・雨樋を1本の履歴で戻せる。ドラッグは drag end で1コミット) (2)平面から縦樋を外す（軒樋＋集水器のみ／縦樋長は0でなく「未確定＝立面で確定」表示・集水器数は確定） (3)片流れ ↻回転ボタン(0/90/180/270) (4)仮下書きバナー強化「AIの仮下書き・正確ではありません・3〜10秒で修正：①回転②角ドラッグ③確定」。縦樋の立面編集(Drain Runtime)はPhase 2。 / v2.35.0: [A]単位を「面」から「屋根系統（Roof Unit）」へ＝確認カードを主屋根＋下屋（系統）表記に。Reconcilerに屋根系統(建物の階層構造)Observationを追加し「系統ごとに確定」（主屋根=つかみ込み/下屋=雨押えを系統から）。真北優先＝北矢印>立面名称>不一致は確認 / v2.34.0: [A]下書きの面数を実際の屋根に合わせる＋水上既定(下屋=雨押え/壁に当たらない片棟=つかみ込み=WITHDOM片棟/軒) / v2.33.0: [A]R-2.5 Readerの見える化 / v2.32.0: [A]複数検出チップ / v2.31.0: [A]グリフ結合
const ASSETS = [
  './portal.html',
  './index.html',
  './completion.html',
  './projects.html',
  './project.html',
  './estimation.html',
  './recovery.html',
  './recovery-selftest.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './js/config.js',
  './js/db.js',
  './js/project-api.js',
  './js/report-api.js',
  './js/report-bridge.js',
  './js/estimation-bridge.js',
  './js/recovery-core.js',
  './js/irbk.js',
  './js/media-manager.js',
  './js/draft-store.js',
  './js/draft-autosave.js',
  './hosho.html',
  './js/hosho-core.js',
  './assets/hosho/hosho-template.xlsx'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.allSettled(ASSETS.map(url => cache.add(url)))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k.startsWith('iraka-field-') && k !== CACHE_NAME)
          .map(k => caches.delete(k))
    ))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request, { cache: 'no-store' }).then(response => {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
      return response;
    }).catch(() =>
      caches.match(event.request).then(cached => cached || caches.match('./portal.html'))
    )
  );
});

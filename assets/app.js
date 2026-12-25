/* 원서 읽기: 해설은 data/notes.bin에 암호화되어 있고, 비밀번호로 이 기기에서만 푼다. */
(function () {
"use strict";

const KEEP = 183 * 86400000;   // 마지막으로 연 지 6개월이 지나면 다시 잠근다
const STORE = "read:v1", LOGIN = "read:login", KANKEN = "kk2:login";
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const app = $("#app");
const st = Object.assign({ known: {}, hide: false, left: false, totals: {}, view: {}, fix: {} }, read(STORE, {}));
// known: 번호 → { v: 외웠는지, t: 누른 시각, iv: 복습 간격(일), d: 다시 물어볼 날 }. 시각이 있어야 다른 기기의 기록과 합칠 때 나중 것을 고른다
Object.keys(st.known).forEach(n => { if (st.known[n] === 1) st.known[n] = { v: 1, t: Date.now() }; });
const known = n => !!(st.known[n] && st.known[n].v);
const dayOf = t => Math.floor((t - new Date(t).getTimezoneOffset() * 60000) / 86400000);
const learn = (n, iv) => { st.known[n] = { v: 1, t: Date.now(), iv, d: dayOf(Date.now()) + iv }; };
const dueOf = n => (st.known[n].d == null ? dayOf(st.known[n].t) + 1 : st.known[n].d);
let BOOKS = null, ver = "", seen = null, menu = false;

/* ── 잠금 해제 ── */
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
async function unlock(pass, kept) {
  const meta = await (await fetch("data/meta.json", { cache: "no-cache" })).json();
  const buf = new Uint8Array(await (await fetch("data/notes.bin?v=" + meta.v)).arrayBuffer());
  let raw = kept && b64(kept);
  if (!raw) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
    raw = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: b64(meta.salt), iterations: meta.iter, hash: "SHA-256" }, base, 256));
  }
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  let plain;
  try { plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(0, 12) }, key, buf.slice(12)); }
  catch (e) { write(LOGIN, null); throw new Error(kept ? "" : "비밀번호가 맞지 않아요"); }
  write(LOGIN, { k: btoa(String.fromCharCode(...raw)), t: Date.now() });
  ver = hex(await crypto.subtle.digest("SHA-256", buf)).slice(0, 12);   // 저장본으로 열렸을 수 있어 실제 받은 파일로 잰다
  BOOKS = JSON.parse(await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream("deflate"))).text());
}
function lock(msg) {
  app.innerHTML = `<div class="lock"><form><h1>원서 읽기</h1>
    <input type="password" placeholder="비밀번호" aria-label="비밀번호" autocomplete="current-password" autocapitalize="off">
    <button>열기</button><p role="alert">${esc(msg)}</p></form></div>`;
  $("form").onsubmit = async e => {
    e.preventDefault();
    const b = $("button");
    b.disabled = true;
    try { await unlock($("input").value.trim()); begin(); }
    catch (x) { $("[role=alert]").textContent = x.message; b.disabled = false; }
  };
}

/* ── 외운 기록 백업 (내 GitHub 비밀 gist) ── */
const Sync = (() => {
  const FILE = "read-progress.json", KEY = "read:sync";
  let conf = read(KEY, null), timer = null, busy = false, dirty = false, err = "";
  const api = (path, method, body) => fetch("https://api.github.com" + path, {
    method: method || "GET", cache: "no-store", body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: "Bearer " + conf.token, Accept: "application/vnd.github+json" }
  }).then(r => { if (!r.ok) throw new Error(r.status === 401 ? "토큰이 맞지 않아요" : "GitHub 응답 " + r.status); return r.json(); });
  const dump = () => JSON.stringify({ known: st.known });
  const on = () => !!(conf && conf.gist);
  const show = () => { const b = $("#sync"); if (b) b.textContent = !on() ? "외운 기록 백업 켜기" : err ? "백업 안 됨" : dirty || busy ? "백업 대기 중" : "외운 기록 백업됨"; };
  async function now() {
    if (!on() || busy) return;
    if (!navigator.onLine) return show();
    busy = true; dirty = false;
    try {
      const f = (await api("/gists/" + conf.gist)).files[FILE], remote = f ? f.content : "", before = dump();
      if (remote) Object.entries(JSON.parse(remote).known || {}).forEach(([n, v]) => { if (!st.known[n] || v.t > st.known[n].t) st.known[n] = v; });
      write(STORE, st);
      if (dump() !== remote) await api("/gists/" + conf.gist, "PATCH", { files: { [FILE]: { content: dump() } } });
      err = "";
      if (dump() !== before && BOOKS && !$("#quiz").open) keepPlace();
    } catch (e) { dirty = true; err = navigator.onLine && !(e instanceof TypeError) ? e.message : ""; }
    busy = false;
    show();
    if (dirty && !err) later(30000);
  }
  function later(ms) { clearTimeout(timer); timer = setTimeout(now, ms); }
  async function connect(token) {
    conf = { token: token.trim() };
    try {
      const hit = (await api("/gists?per_page=100")).find(g => g.files[FILE]);
      conf.gist = hit ? hit.id : (await api("/gists", "POST", { description: "원서 읽기 기록", public: false, files: { [FILE]: { content: dump() } } })).id;
      write(KEY, conf);
    } catch (e) { conf = null; throw e; }
    await now();
  }
  return {
    now, connect, on, show, err: () => err,
    changed() { if (on()) { dirty = true; show(); later(1500); } },
    off() { conf = { off: 1 }; err = ""; write(KEY, conf); show(); },
    // 같은 주소의 칸켄이나 OX퀴즈에서 이미 켠 토큰이 있으면 그대로 쓴다
    start() { const s = read("kk2:sync", null) || read("mox:sync", null); return !conf && s && s.token ? connect(s.token).then(show, () => {}) : now(); }
  };
})();
function syncBox() {
  const pop = $("#pop"), close = () => pop.close();
  pop.innerHTML = Sync.on()
    ? `<h2>외운 기록 백업</h2><p>${Sync.err() ? esc(Sync.err()) : "켜져 있어요"}</p><button class="b" id="off">이 기기에서 끄기</button><button class="b k" id="close">닫기</button>`
    : `<h2>외운 기록 백업</h2><a href="https://github.com/settings/tokens/new?scopes=gist&description=study-sync" target="_blank" rel="noopener">GitHub에서 토큰 만들기</a>
      <input type="password" id="tok" placeholder="토큰 붙여넣기" aria-label="GitHub 토큰" autocomplete="off"><p role="alert"></p><button class="b k" id="on">켜기</button><button class="b" id="close">닫기</button>`;
  pop.showModal();
  $("#close").onclick = close;
  if (Sync.on()) $("#off").onclick = () => { Sync.off(); close(); };
  else $("#on").onclick = () => {
    const b = $("#on");
    b.disabled = true;
    Sync.connect($("#tok").value).then(() => { Sync.show(); close(); }, e => { $("[role=alert]", pop).textContent = e instanceof TypeError ? "인터넷 연결을 확인해 주세요" : e.message; b.disabled = false; });
  };
}

/* ── 화면 ── */
const plain = s => s.replace(/\{(.*?)\|.*?\}/g, "$1").replace(/\[\[|\]\]/g, "");
// 같은 문장의 여러 항목을 한 문장에 칠한다. 마커한 말의 후리가나는 답이 새지 않게 뺀다
function sentence(xs) {
  const text = plain(xs[0].s), at = new Array(text.length).fill(0), ruby = {};
  xs.forEach(x => {
    let p = 0, on = 0;
    x.s.split(/(\[\[|\]\]|\{.*?\|.*?\})/).forEach(t => {
      if (t === "[[") on = x.n;
      else if (t === "]]") on = 0;
      else {
        const m = t.match(/^\{(.*?)\|(.*?)\}$/), w = m ? m[1] : t;
        if (m) ruby[p] = [w.length, m[2]];
        if (on) at.fill(on, p, p + w.length);
        p += w.length;
      }
    });
  });
  let h = "", p = 0;
  while (p < text.length) {
    const r = ruby[p], n = at[p];
    if (n) { let q = p; while (at[q] === n) q++; h += `<mark>${esc(text.slice(p, q))}</mark>`; p = q; }
    else if (r && !at.slice(p, p + r[0]).some(Boolean)) { h += `<ruby>${esc(text.slice(p, p + r[0]))}<rt>${r[1]}</rt></ruby>`; p += r[0]; }
    else h += esc(text[p++]);
  }
  return h;
}
const useLine = (use, say) => !use ? "" : `<p class="use">${use === "회화" ? "회화에서도 써요" : use === "글말" ? "글말" : "전문어"}${say ? ` → 회화는 <span class="jp" lang="ja">${esc(say)}</span>` : ""}</p>`;
const part = ([w, r, m, use, say, tip]) => `<li><b class="jp" lang="ja">${esc(w)}</b>${r === w ? "" : `<span class="jp read" lang="ja">${esc(r)}</span>`}${esc(m)}${useLine(use, say)}<p>${esc(tip)}</p></li>`;
// 글씨 크기나 가로·세로를 바꾸면 앱의 쪽이 달라진다. 확인된 기준점(fix, 직접 맞춘 쪽)과 책 끝 사이를 비율로 나눠 옮긴다
const viewOf = b => st.view[b.title] || b.view;
const keyOf = v => v.f + (v.h ? "h" : "");
const knownOf = b => (st.totals[b.title] || {})[keyOf(viewOf(b))] || b.known[keyOf(viewOf(b))];
function guess(b) {
  const { f, h } = viewOf(b), a = b.app, n = (size, per) => Math.max(1, Math.floor(size / (per * f)));
  const chars = n(h ? a.wide : a.tall, a.char), lines = n(h ? a.tall : a.wide, a.line);
  return Math.round(a.front + (a.para + a.chars / chars) / lines);
}
const totalOf = b => knownOf(b) || guess(b);
const exact = b => totalOf(b) === b.pages;
const posOf = (b, at) => at[0] - 1 + (at[1] - 1) / b.lines;
function pageOf(b, x) {
  if (exact(b)) return x.at[0];
  const total = totalOf(b), mine = (st.fix[b.title] || {})[total] || {}, pos = posOf(b, x.at);
  if (mine[x.n]) return mine[x.n];
  const pts = ((b.fix || {})[total] || []).map(f => [posOf(b, f), f[2] - 1])
    .concat(b.notes.filter(y => mine[y.n]).map(y => [posOf(b, y.at), mine[y.n] - .5])).sort((p, q) => p[0] - q[0]);
  if (!pts.length) pts.push([b.front, b.app.front]);
  pts.push([b.pages, total]);
  const k = Math.min(Math.max(pts.findIndex(p => p[0] > pos), 1), pts.length - 1), [p, q] = [pts[k - 1], pts[k]];
  const [r, s] = pos < p[0] ? [p, pts[pts.length - 1]] : [p, q];   // 첫 기준점보다 앞은 책 전체의 비율로
  return Math.max(1, Math.floor(p[1] + (pos - p[0]) * (s[1] - r[1]) / (s[0] - r[0] || 1) + 1e-6) + 1);
}
// 앱의 본문 검색에 붙여 넣을 말. 짧은 단어는 여러 곳에서 걸리므로 옆 글자까지 12자를 담는다
function query(x) {
  const [a, m, z] = x.s.replace(/\{(.*?)\|.*?\}/g, "$1").split(/\[\[|\]\]/);
  const before = a.split(/[。』『]/).pop(), after = z.split(/[。』『]/)[0], word = m.split(/[。』]/)[0];
  const more = after.slice(0, Math.max(0, 12 - word.length));
  return before.slice(before.length - Math.max(0, 12 - word.length - more.length)) + word + more;
}
const hidden = (h, label) => (st.hide ? `<button class="show">${label}</button><template>${h}</template>` : h);
const answer = x => `<div class="ans">${x.r === x.w ? "" : `<p class="jp read" lang="ja">${esc(x.r)}</p>`}<p class="mean">${esc(x.m)}</p>${useLine(x.use, x.say)}
    <p>${esc(x.note)}</p>${x.parts ? `<ul class="parts">${x.parts.map(part).join("")}</ul>` : ""}</div>`;
// 문장째 마커한 것은 위의 문장이 곧 표제어다
const word = x => (x.w.length > 30 ? "" : `<h3 class="jp word${x.w.length > 12 ? " long" : ""}" lang="ja">${esc(x.w)}</h3>`);
const item = x => `<div class="item" data-n="${x.n}"><div class="where"><span>${x.n}번</span><button data-known="${x.n}" aria-pressed="${known(x.n)}">외웠어요</button></div>
    ${word(x)}${hidden(answer(x), "뜻 보기")}</div>`;
function group(b, xs) {
  return `<article><div class="from"><p class="jp sent" lang="ja">${sentence(xs)}</p>${xs[0].ko ? hidden(`<p class="ko">${esc(xs[0].ko)}</p>`, "해석 보기") : ""}
    <div class="acts">${exact(b) ? `<span>${xs[0].at[1]}째 줄</span>` : ""}<button data-copy="${esc(query(xs[0]))}">검색어 복사</button>${exact(b) ? "" : `<button data-fix="${xs.map(x => x.n)}">쪽 고치기</button>`}</div></div>
    <div>${xs.map(item).join("")}</div></article>`;
}
function groups(list) {
  const out = [];
  list.forEach(x => { const g = out[out.length - 1]; g && plain(g[0].s) === plain(x.s) ? g.push(x) : out.push([x]); });
  return out;
}
function draw() {
  const on = x => !st.left || !known(x.n);
  const pages = [...new Set(BOOKS.flatMap(b => b.notes.filter(on).map(x => pageOf(b, x))))];
  app.innerHTML = `<header class="top">${BOOKS.map(b => `<h1 class="jp" lang="ja">${esc(b.title)}</h1>`).join("")}</header>
    <div class="bar"><div><nav class="pages" aria-label="쪽">${pages.map(p => `<button data-p="${p}">${p}</button>`).join("")}</nav>
    <div class="tools"><button id="menu" aria-expanded="${menu}">메뉴</button><button data-t="hide" aria-pressed="${st.hide}">뜻 가리기</button><button data-t="left" aria-pressed="${st.left}">안 외운 것 <b id="rest"></b></button><button id="again" hidden></button></div>
    <div class="menu"${menu ? "" : " hidden"}>${BOOKS.map((b, i) => `<form class="at" data-b="${i}">
      <div><span class="dir">${["세로", "가로"].map((d, h) => `<button type="button" data-h="${h}" aria-pressed="${h === viewOf(b).h}">${d}</button>`).join("")}</span><label for="size${i}">글씨</label><input id="size${i}" name="size" type="number" inputmode="numeric" min="30" max="500" value="${viewOf(b).f}"><span>%</span></div>
      <div><input name="cur" type="number" inputmode="numeric" min="1" placeholder="지금" aria-label="지금 쪽"><span>/</span><input name="total" type="number" inputmode="numeric" min="${b.front + 1}" value="${knownOf(b) || ""}" placeholder="약 ${guess(b)}" aria-label="전체 쪽"><span>쪽</span><button class="go">찾기</button></div></form>`).join("")}<button id="sync"></button></div></div></div>
    <main>${BOOKS.map(b => pages.map(p => {
      const list = b.notes.filter(x => pageOf(b, x) === p && on(x));
      return list.length ? `<section id="p${p}"><h2>${exact(b) ? "" : "약 "}${p}쪽</h2>${groups(list).map(g => group(b, g)).join("")}</section>` : "";
    }).join("")).join("") || '<p class="none">다 외웠어요</p>'}</main>`;
  $("#again").onclick = review;
  $("#menu").onclick = () => showMenu(!menu);
  $("#sync").onclick = syncBox;
  Sync.show();
  rest();
  $$("[data-p]").forEach(b => { b.onclick = () => $("#p" + b.dataset.p).scrollIntoView(); });
  $$("[data-t]").forEach(b => { b.onclick = () => { st[b.dataset.t] = !st[b.dataset.t]; keepPlace(); }; });
  $$(".at").forEach(f => {
    const b = BOOKS[f.dataset.b], el = f.elements;
    const view = v => { st.view[b.title] = Object.assign({}, viewOf(b), v); write(STORE, st); draw(); };
    $$("[data-h]", f).forEach(d => { d.onclick = () => view({ h: +d.dataset.h }); });
    el.size.onchange = () => { const n = Math.round(+el.size.value); if (n >= 30 && n <= 500) view({ f: n }); };
    el.total.onchange = () => {
      const n = Math.round(+el.total.value), mine = st.totals[b.title] = st.totals[b.title] || {}, k = keyOf(viewOf(b));
      n > b.front ? mine[k] = n : delete mine[k];
      const cur = el.cur.value;
      write(STORE, st);
      draw();
      $(`.at[data-b="${f.dataset.b}"]`).elements.cur.value = cur;
    };
    f.onsubmit = e => {
      e.preventDefault();
      const cur = Math.round(+el.cur.value);
      const to = cur && $$("section").sort((p, q) => Math.abs(p.id.slice(1) - cur) - Math.abs(q.id.slice(1) - cur))[0];
      if (to) { showMenu(false); to.scrollIntoView(); }
    };
  });
  $$("[data-fix]").forEach(b => { b.onclick = () => {
    const ns = b.dataset.fix.split(",").map(Number), k = BOOKS.find(x => x.notes.some(y => y.n === ns[0])), x = k.notes.find(y => y.n === ns[0]);
    const v = Math.round(+prompt("앱에서는 몇 쪽인가요?", pageOf(k, x)));
    if (!(v > 0 && v <= totalOf(k))) return;
    const mine = st.fix[k.title] = st.fix[k.title] || {}, to = mine[totalOf(k)] = mine[totalOf(k)] || {};
    ns.forEach(n => { to[n] = v; });
    keepPlace();
  }; });
  $$("[data-copy]").forEach(b => { b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => {
    b.textContent = "복사했어요"; setTimeout(() => { b.textContent = "검색어 복사"; }, 1500);
  }); });
  $$("[data-known]").forEach(b => { b.onclick = () => {
    const n = b.dataset.known;
    known(n) ? st.known[n] = { v: 0, t: Date.now() } : learn(n, 1);
    Sync.changed();
    if (st.left) return keepPlace();
    write(STORE, st);
    b.setAttribute("aria-pressed", known(n));
    rest();
  }; });
  $$(".show").forEach(b => { b.onclick = () => { const t = b.nextElementSibling; b.replaceWith(t.content); t.remove(); }; });
  here();
}
const notes = () => BOOKS.flatMap(b => b.notes);
const due = () => notes().filter(x => known(x.n) && dueOf(x.n) <= dayOf(Date.now())).sort((x, y) => dueOf(x.n) - dueOf(y.n));
function rest() {
  const n = due().length, b = $("#again");
  $("#rest").textContent = notes().filter(x => !known(x.n)).length;
  b.hidden = !n;
  b.innerHTML = `복습 <b>${n}</b>`;
}
// 복습: 기억나면 간격을 1 → 3 → 7 → 15일로 늘리고, 잊었으면 1일로 돌린 뒤 이번 복습 끝에 한 번 더 묻는다
function review() {
  const box = $("#quiz"), queue = due(), missed = {};
  const next = iv => (iv < 3 ? 3 : iv < 7 ? 7 : Math.min(180, Math.round(iv * 2.2)));
  function ask() {
    const x = queue[0];
    box.innerHTML = `<div class="head"><span>${x ? `복습 <b>${queue.length}</b>` : ""}</span><button id="quit">닫기</button></div>` + (x
      ? `<div class="card"><p class="jp sent" lang="ja">${sentence([x])}</p>${word(x)}<div id="ans" hidden>${answer(x)}${x.ko ? `<p class="ko">${esc(x.ko)}</p>` : ""}</div></div>
        <div class="foot"><button class="b k" id="see">뜻 보기</button></div>`
      : `<div class="card end"><p>오늘 복습 끝</p></div>`);
    $("#quit").onclick = () => box.close();
    if (!x) return;
    $("#see").onclick = () => {
      $("#ans").hidden = false;
      $(".foot", box).innerHTML = '<button class="b" id="no">잊었어요</button><button class="b k" id="yes">기억나요</button>';
      $("#no").onclick = () => grade(x, false);
      $("#yes").onclick = () => grade(x, true);
    };
  }
  function grade(x, ok) {
    queue.shift();
    if (!ok) { missed[x.n] = 1; queue.push(x); }
    learn(x.n, ok && !missed[x.n] ? next(st.known[x.n].iv || 1) : 1);
    write(STORE, st);
    Sync.changed();
    ask();
  }
  box.onclose = rest;
  ask();
  box.showModal();
}
function showMenu(on) {
  menu = on;
  $(".menu").hidden = !on;
  $("#menu").setAttribute("aria-expanded", on);
}
// 가리기나 거르기를 눌러도 보던 항목이 화면의 같은 자리에 남게 한다
function keepPlace() {
  const all = $$(".item"), bar = $(".bar").getBoundingClientRect().bottom, topOf = a => a.getBoundingClientRect().top;
  let at = all.findIndex(a => topOf(a) > bar - 20 && topOf(a) < innerHeight * .6);
  if (at < 0) at = all.findIndex(a => a.getBoundingClientRect().bottom > bar);
  const top = at < 0 ? 0 : Math.max(bar, topOf(all[at])), order = all.slice(Math.max(at, 0)).map(a => a.dataset.n);
  write(STORE, st);
  draw();
  const el = scrollY > 0 && order.map(n => $(`[data-n="${n}"]`)).find(Boolean);
  if (el) scrollBy(0, el.getBoundingClientRect().top - top);
}
// 보던 항목과 화면에서의 위치를 적어 두었다가, 다음에 열 때 거기서 시작한다
function mark() {
  if (!BOOKS) return;
  const bar = $(".bar").getBoundingClientRect().bottom, x = $$(".item").find(e => e.getBoundingClientRect().bottom > bar + 40);
  st.last = scrollY > 0 && x ? [x.dataset.n, Math.round(x.getBoundingClientRect().top)] : null;
  write(STORE, st);
}
function resume() {
  const el = st.last && $(`[data-n="${st.last[0]}"]`);
  if (el) scrollBy(0, el.getBoundingClientRect().top - st.last[1]);
}
addEventListener("pagehide", mark);
document.addEventListener("visibilitychange", () => { if (document.hidden) mark(); });
function here() {
  const all = $$("section"), end = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const cur = end ? all[all.length - 1] : all.filter(s => s.getBoundingClientRect().top < $(".bar").getBoundingClientRect().bottom + 45).pop() || all[0], id = cur && cur.id.slice(1);
  $$("[data-p]").forEach(b => b.setAttribute("aria-current", b.dataset.p === id));
  if (id && id !== seen) { const b = $(`[data-p="${id}"]`), nav = $(".pages"); nav.scrollLeft = b.offsetLeft - nav.offsetLeft - nav.clientWidth / 2; }
  seen = id;
}
addEventListener("scroll", () => { if (BOOKS) here(); }, { passive: true });

/* ── 새 해설 ── 인터넷이 다시 되거나, 화면으로 돌아오거나, 켜 둔 채 1분이 지날 때마다 확인한다 */
async function refresh() {
  if (!BOOKS || !navigator.onLine || document.hidden || $("#pop").open || $("#quiz").open || document.activeElement.tagName === "INPUT") return;
  try {
    const meta = await (await fetch("data/meta.json", { cache: "no-cache" })).json(), old = ver;
    if (meta.v === old) return;
    await unlock("", read(LOGIN, {}).k);
    if (ver !== old) keepPlace();
  } catch (e) {}
}
const wake = () => { if (BOOKS && !document.hidden) { rest(); refresh(); Sync.now(); } };
addEventListener("online", wake);
document.addEventListener("visibilitychange", wake);
setInterval(refresh, 60000);

/* ── 시작 ── */
const begin = () => {
  draw();
  resume();
  const y = scrollY;
  document.fonts.ready.then(() => { if (Math.abs(scrollY - y) < 5) resume(); });   // 글꼴이 오면 높이가 달라진다. 이미 움직였으면 그대로 둔다
  Sync.start();
};
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
if (navigator.serviceWorker) navigator.serviceWorker.register("sw.js");
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
const saved = [read(LOGIN, null), read(KANKEN, null)].find(x => x && Date.now() - x.t < KEEP);   // 칸켄을 연 기기면 그 열쇠로 연다
if (!window.crypto || !crypto.subtle || !window.DecompressionStream) lock("이 브라우저에서는 열 수 없어요. 최신 Safari나 Chrome을 써 주세요.");
else if (!saved) lock("");
else unlock("", saved.k).then(begin, e => lock(e.message));
})();

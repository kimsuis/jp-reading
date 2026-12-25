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
const st = Object.assign({ known: {}, hide: false, left: false, total: {} }, read(STORE, {}));
let BOOKS = null, seen = null;

/* ── 잠금 해제 ── */
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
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
    try { await unlock($("input").value.trim()); draw(); }
    catch (x) { $("[role=alert]").textContent = x.message; b.disabled = false; }
  };
}

/* ── 화면 ── */
const sentence = s => esc(s).replace(/\[\[(.*?)\]\]/g, "<mark>$1</mark>").replace(/\{(.*?)\|(.*?)\}/g, "<ruby>$1<rt>$2</rt></ruby>");
const useLine = (use, say) => !use ? "" : `<p class="use">${use === "회화" ? "회화에서도 써요" : use === "글말" ? "글말" : "전문어"}${say ? ` → 회화는 <span class="jp" lang="ja">${esc(say)}</span>` : ""}</p>`;
const part = ([w, r, m, use, say, tip]) => `<li><b class="jp" lang="ja">${esc(w)}</b>${r === w ? "" : `<span class="jp read" lang="ja">${esc(r)}</span>`}${esc(m)}${useLine(use, say)}<p>${esc(tip)}</p></li>`;
// 글씨 크기나 가로·세로를 바꾸면 쪽이 달라진다. 앱에 보이는 전체 쪽수로 비율을 맞춰 옮긴다. 표지·목차(front)는 그대로다
function pageOf(b, x) {
  const total = st.total[b.title];
  if (!total) return x.at[0];
  const pos = x.at[0] - 1 + (x.at[1] - 1) / b.lines;
  return Math.floor(b.front + (pos - b.front) * (total - b.front) / (b.pages - b.front)) + 1;
}
// 앱의 본문 검색에 붙여 넣을 말. 짧은 단어는 여러 곳에서 걸리므로 옆 글자까지 12자를 담는다
function query(x) {
  const [a, m, z] = x.s.replace(/\{(.*?)\|.*?\}/g, "$1").split(/\[\[|\]\]/);
  const before = a.split(/[。』『]/).pop(), after = z.split(/[。』『]/)[0], word = m.split(/[。』]/)[0];
  const more = after.slice(0, Math.max(0, 12 - word.length));
  return before.slice(before.length - Math.max(0, 12 - word.length - more.length)) + word + more;
}
function note(b, x) {
  const ans = `<div class="ans">${x.r === x.w ? "" : `<p class="jp read" lang="ja">${esc(x.r)}</p>`}<p class="mean">${esc(x.m)}</p>${useLine(x.use, x.say)}
    ${x.ko ? `<p class="ko">${esc(x.ko)}</p>` : ""}<p>${esc(x.note)}</p>${x.parts ? `<ul class="parts">${x.parts.map(part).join("")}</ul>` : ""}</div>`;
  return `<article data-n="${x.n}"><div class="where"><span>${x.n}번${st.total[b.title] ? "" : ` · ${x.at[1]}째 줄`}</span><button data-copy="${esc(query(x))}">검색어 복사</button><button data-known="${x.n}" aria-pressed="${!!st.known[x.n]}">외웠어요</button></div>
    <div><h3 class="jp word${x.w.length > 12 ? " long" : ""}" lang="ja">${esc(x.w)}</h3>${x.w.length > 30 ? "" : `<p class="jp sent" lang="ja">${sentence(x.s)}</p>`}</div>
    ${st.hide ? `<button class="show">뜻 보기</button><template>${ans}</template>` : ans}</article>`;
}
function draw() {
  const on = x => !st.left || !st.known[x.n];
  const pages = [...new Set(BOOKS.flatMap(b => b.notes.filter(on).map(x => pageOf(b, x))))];
  app.innerHTML = `<header class="top">${BOOKS.map((b, i) => `<h1 class="jp" lang="ja">${esc(b.title)}</h1><label>앱에 보이는 전체 쪽수<input type="number" inputmode="numeric" data-total="${i}" min="${b.front + 1}" value="${st.total[b.title] || b.pages}"></label>`).join("")}</header>
    <div class="bar"><div><nav class="pages" aria-label="쪽">${pages.map(p => `<button data-p="${p}">${p}</button>`).join("")}</nav>
    <div class="tools"><button data-t="hide" aria-pressed="${st.hide}">뜻 가리기</button><button data-t="left" aria-pressed="${st.left}">안 외운 것만</button></div></div></div>
    <main>${BOOKS.map(b => pages.map(p => {
      const list = b.notes.filter(x => pageOf(b, x) === p && on(x));
      return list.length ? `<section id="p${p}"><h2>${st.total[b.title] ? "약 " : ""}${p}쪽</h2>${list.map(x => note(b, x)).join("")}</section>` : "";
    }).join("")).join("") || '<p class="none">다 외웠어요</p>'}</main>`;
  $$("[data-p]").forEach(b => { b.onclick = () => $("#p" + b.dataset.p).scrollIntoView(); });
  $$("[data-t]").forEach(b => { b.onclick = () => { st[b.dataset.t] = !st[b.dataset.t]; keepPlace(); }; });
  $$("[data-total]").forEach(i => { i.onchange = () => {
    const b = BOOKS[i.dataset.total], n = Math.round(+i.value);
    n > b.front && n !== b.pages ? st.total[b.title] = n : delete st.total[b.title];
    write(STORE, st); draw();
  }; });
  $$("[data-copy]").forEach(b => { b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => {
    b.textContent = "복사했어요"; setTimeout(() => { b.textContent = "검색어 복사"; }, 1500);
  }); });
  $$("[data-known]").forEach(b => { b.onclick = () => {
    const n = b.dataset.known;
    st.known[n] ? delete st.known[n] : st.known[n] = 1;
    if (st.left) return keepPlace();
    write(STORE, st);
    b.setAttribute("aria-pressed", !!st.known[n]);
  }; });
  $$(".show").forEach(b => { b.onclick = () => { const t = b.nextElementSibling; b.replaceWith(t.content); t.remove(); }; });
  here();
}
// 가리기나 거르기를 눌러도 보던 항목이 화면의 같은 자리에 남게 한다
function keepPlace() {
  const all = $$("article"), bar = $(".bar").getBoundingClientRect().bottom, topOf = a => a.getBoundingClientRect().top;
  let at = all.findIndex(a => topOf(a) > bar - 20 && topOf(a) < innerHeight * .6);
  if (at < 0) at = all.findIndex(a => a.getBoundingClientRect().bottom > bar);
  const top = at < 0 ? 0 : Math.max(bar, topOf(all[at])), order = all.slice(Math.max(at, 0)).map(a => a.dataset.n);
  write(STORE, st);
  draw();
  const el = scrollY > 0 && order.map(n => $(`[data-n="${n}"]`)).find(Boolean);
  if (el) scrollBy(0, el.getBoundingClientRect().top - top);
}
function here() {
  const all = $$("section"), end = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const cur = end ? all[all.length - 1] : all.filter(s => s.getBoundingClientRect().top < 160).pop() || all[0], id = cur && cur.id.slice(1);
  $$("[data-p]").forEach(b => b.setAttribute("aria-current", b.dataset.p === id));
  if (id && id !== seen) { const b = $(`[data-p="${id}"]`), nav = $(".pages"); nav.scrollLeft = b.offsetLeft - nav.offsetLeft - nav.clientWidth / 2; }
  seen = id;
}
addEventListener("scroll", () => { if (BOOKS) here(); }, { passive: true });

/* ── 시작 ── */
const saved = [read(LOGIN, null), read(KANKEN, null)].find(x => x && Date.now() - x.t < KEEP);   // 칸켄을 연 기기면 그 열쇠로 연다
if (!window.crypto || !crypto.subtle || !window.DecompressionStream) lock("이 브라우저에서는 열 수 없어요. 최신 Safari나 Chrome을 써 주세요.");
else if (!saved) lock("");
else unlock("", saved.k).then(draw, e => lock(e.message));
})();

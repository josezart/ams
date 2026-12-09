// Mapa mental da conta (abre um ramo por vez) e página própria de cada unidade.
import { store, get, patch } from '../store.js';
import { h, section, btn, badge, kpi, openForm, healthBadge, table, toast, confirmBox, unitLabel, stageBadge, dueBadge } from '../ui.js';
import { accountStats, isGone, isLight, unitInherited, unitTriggers, unitWhitespace, isOpenPre } from '../engine.js';
import { ENUMS } from '../schema.js';
import { D, PEN } from '../domain.js';
import { fmt } from '../util.js';
import { go, setParam, quickLog, quickTask } from '../main.js';
import { wsMatrix, cycleWs } from './accounts.js';

// Ordem manual (campo `order`, definido ao arrastar); sem ordem, vai para o fim em ordem alfabética.
const ordOf = (n) => (n.rec.order == null || n.rec.order === '' ? Infinity : Number(n.rec.order));
const byName = (x, y) => (ordOf(x) - ordOf(y)) || (x.rec.name || '').localeCompare(y.rec.name || '', 'pt-BR');
const penKey = (v) => {
  const i = ENUMS.penetration.indexOf(v);
  return i === PEN.uses ? 'ok' : i === PEN.partial ? 'info' : i === PEN.competitor ? 'risk' : i === PEN.none ? 'warn' : 'muted';
};
const accNode = (rec) => ({ kind: 'acc', id: rec.id, rec });
const unitNode = (rec) => ({ kind: 'unit', id: rec.id, rec });

// ---------- Árvore ----------
export function nodeChildren(n) {
  const db = store.db;
  const units = db.units;
  const subs = db.accounts.filter((a) => !isGone(a));
  if (n.kind === 'acc') {
    const roots = units.filter((u) => u.accountId === n.id && (!u.parentUnitId || !units.some((x) => x.id === u.parentUnitId))).map(unitNode);
    const kids = subs.filter((a) => a.parentId === n.id && (!a.anchorUnitId || !units.some((u) => u.id === a.anchorUnitId))).map(accNode);
    return [...roots, ...kids].sort(byName);
  }
  return [
    ...units.filter((u) => u.parentUnitId === n.id).map(unitNode),
    ...subs.filter((a) => a.anchorUnitId === n.id).map(accNode),
  ].sort(byName);
}
const findNode = (id) => {
  const u = get('units', id);
  if (u) return unitNode(u);
  const a = get('accounts', id);
  return a ? accNode(a) : null;
};
function countAll(n) {
  let t = 0;
  const walk = (x) => nodeChildren(x).forEach((c) => { t++; walk(c); });
  walk(n);
  return t;
}
// Unidades da subárvore (a própria incluída)
export function subtreeUnitIds(unitId) {
  const ids = new Set([unitId]);
  let grew = true;
  while (grew) {
    grew = false;
    store.db.units.forEach((u) => { if (u.parentUnitId && ids.has(u.parentUnitId) && !ids.has(u.id)) { ids.add(u.id); grew = true; } });
  }
  return ids;
}
function unitCounts(u) {
  const db = store.db;
  return {
    people: db.contacts.filter((c) => c.unitId === u.id && !c.inactive).length,
    pre: db.prospects.filter((p) => p.unitId === u.id && isOpenPre(p)).length,
    lic: db.licenses.filter((l) => l.unitId === u.id && ['Ativa', 'Não iniciada'].includes(l.status)).length,
  };
}
const isDescendant = (node, maybeChildId) => {
  let found = false;
  const walk = (x) => nodeChildren(x).forEach((c) => { if (c.id === maybeChildId) found = true; else if (!found) walk(c); });
  walk(node);
  return found;
};

// ---------- Mover arrastando ----------
// Nó-pai no mapa (unidade-mãe, conta da unidade, ou posição/conta-mãe da subconta)
function parentNodeOf(n) {
  if (n.kind === 'unit') {
    const p = n.rec.parentUnitId && get('units', n.rec.parentUnitId);
    if (p) return unitNode(p);
    const a = get('accounts', n.rec.accountId);
    return a ? accNode(a) : null;
  }
  const u = n.rec.anchorUnitId && get('units', n.rec.anchorUnitId);
  if (u) return unitNode(u);
  const a = n.rec.parentId && get('accounts', n.rec.parentId);
  return a ? accNode(a) : null;
}
// Mudanças para pendurar `drag` dentro de `target` (ou mensagem de erro)
function placeUnder(drag, target) {
  if (drag.kind === 'unit') return target.kind === 'unit' ? { parentUnitId: target.id, accountId: target.rec.accountId } : { parentUnitId: '', accountId: target.id };
  const parentId = drag.rec.parentId;
  if (target.kind === 'acc' && target.id === parentId) return { anchorUnitId: '' };
  if (target.kind === 'unit' && target.rec.accountId === parentId) return { anchorUnitId: target.id };
  return { error: 'Uma subconta só pode ficar sob a conta-mãe ou sob unidades da conta-mãe. Para mudar a conta-mãe, use “Editar conta”.' };
}
const sameParent = (drag, ch) => Object.entries(ch).every(([k, v]) => (drag.rec[k] || '') === (v || ''));
function applyPlace(drag, ch) {
  if (drag.kind === 'unit') {
    if (ch.accountId !== drag.rec.accountId) subtreeUnitIds(drag.id).forEach((id) => id !== drag.id && patch('units', id, { accountId: ch.accountId }));
    patch('units', drag.id, ch);
  } else patch('accounts', drag.id, ch);
}

async function moveNode(dragId, target, where = 'inside') {
  const drag = findNode(dragId);
  if (!drag || drag.id === target.id) return;
  if (isDescendant(drag, target.id)) return toast('Não dá para mover um item para dentro dele mesmo', 'warn');
  if (where !== 'inside') return reorderNode(drag, target, where);
  const ch = placeUnder(drag, target);
  if (ch.error) return toast(ch.error, 'warn');
  if (sameParent(drag, ch)) return;
  const msg = drag.kind === 'unit' ? `Mover “${drag.rec.name}” para dentro de “${target.rec.name}”? As subunidades vão junto.` : `Posicionar a subconta “${drag.rec.name}” sob “${target.rec.name}”?`;
  if (!(await confirmBox(msg, 'Mover'))) return;
  applyPlace(drag, ch);
  toast('Estrutura atualizada');
}
// Solta antes/depois de um irmão: muda a ordem (e o pai, se vier de outro ramo)
async function reorderNode(drag, target, where) {
  const parent = parentNodeOf(target);
  if (!parent) return;
  const ch = placeUnder(drag, parent);
  if (ch.error) return toast(ch.error, 'warn');
  const moving = !sameParent(drag, ch);
  if (moving && !(await confirmBox(`Mover “${drag.rec.name}” para “${parent.rec.name}”, ${where === 'before' ? 'antes' : 'depois'} de “${target.rec.name}”?`, 'Mover'))) return;
  if (moving) applyPlace(drag, ch);
  const sibs = nodeChildren(parent).filter((x) => x.id !== drag.id);
  const i = sibs.findIndex((x) => x.id === target.id);
  sibs.splice(where === 'before' ? i : i + 1, 0, findNode(drag.id));
  sibs.forEach((x, k) => {
    const want = (k + 1) * 10;
    if (Number(x.rec.order) !== want) patch(x.kind === 'unit' ? 'units' : 'accounts', x.id, { order: want });
  });
  toast(moving ? 'Estrutura atualizada' : 'Ordem atualizada');
}

// ---------- Nó ----------
function nodeEl(n, { open, selected, depth, onPick }) {
  const isAcc = n.kind === 'acc';
  const r = n.rec;
  const kids = nodeChildren(n);
  const c = isAcc ? null : unitCounts(r);
  const st = isAcc ? accountStats(r) : null;
  const sub = isAcc
    ? [depth ? 'subconta' : 'conta', r.vendorNo && '#' + r.vendorNo, r.status].filter(Boolean).join(' · ')
    : [r.code, r.users ? `${r.users} usuários` : null, r.vendorNo && '#' + r.vendorNo].filter(Boolean).join(' · ') || r.type || '';
  const el = h('div', {
    class: `mm-node ${isAcc ? 'acc' : 'unit prio-' + (r.priority || 'Média')}${open ? ' open' : ''}${selected ? ' sel' : ''}${!isAcc && isLight(r) ? ' light' : ''}`,
    'data-id': n.id, draggable: depth > 0 ? 'true' : null, title: isAcc ? r.name : unitLabel(r),
    onclick: () => onPick(n),
  },
    h('div', { class: 'mm-top' },
      isAcc ? null : h('i', { class: 'pen ' + penKey(r.penetration), title: r.penetration || 'Desconhecido' }),
      h('b', null, r.name || '(sem nome)'),
      h('button', { class: 'mm-open', title: isAcc ? 'Abrir conta' : 'Abrir página da unidade', onclick: (e) => { e.stopPropagation(); go(isAcc ? `#/account/${r.id}?tab=map` : `#/unit/${r.id}`); } }, '↗')),
    sub ? h('small', { class: 'mm-sub' }, sub) : null,
    h('div', { class: 'mm-meta' },
      isAcc ? healthBadge(st) : null,
      !isAcc && c.people ? h('span', { title: 'pessoas' }, '👤 ' + c.people) : null,
      !isAcc && c.pre ? h('span', { class: 'c-info', title: 'iniciativas abertas' }, '◆ ' + c.pre) : null,
      !isAcc && c.lic ? h('span', { class: 'c-ok', title: 'licenças ativas' }, '● ' + c.lic) : null,
      !isAcc && r.priority === 'Alta' ? h('span', { class: 'c-accent', title: 'prioridade alta' }, '▲') : null,
      !isAcc && isLight(r) && unitTriggers(r).length ? h('span', { class: 'c-warn', title: 'tem gatilho para aprofundar' }, '⚑') : null,
      h('span', { class: 'spacer' }),
      kids.length ? h('span', { class: 'mm-kids' }, `${kids.length} ${open ? '‹' : '›'}`) : null),
  );
  if (depth > 0) {
    el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', n.id); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
  }
  // Borda de cima/baixo = reordenar (linha azul); meio = colocar dentro (contorno tracejado). Raiz só aceita “dentro”.
  const zone = (e) => {
    if (!depth) return 'inside';
    const r = el.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    return y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'inside';
  };
  const clear = () => el.classList.remove('drop', 'drop-before', 'drop-after');
  el.addEventListener('dragover', (e) => { e.preventDefault(); const z = zone(e); clear(); el.classList.add(z === 'inside' ? 'drop' : 'drop-' + z); });
  el.addEventListener('dragleave', clear);
  el.addEventListener('drop', (e) => { e.preventDefault(); const z = zone(e); clear(); moveNode(e.dataTransfer.getData('text/plain'), n, z); });
  return el;
}

// ---------- Mapa mental ----------
// path = ids abertos a partir da raiz (um ramo por vez). Guardado no endereço (?path=).
export function mindMap(root, params) {
  const path = (params.path || '').split(',').filter(Boolean);
  const cols = [[root]];
  const openIds = [];
  for (let k = 0; k <= path.length; k++) {
    const src = k === 0 ? root : cols[k].find((n) => n.id === path[k - 1]);
    if (!src) break;
    if (k > 0) openIds.push(src.id);
    const kids = nodeChildren(src);
    if (!kids.length) break;
    cols.push(kids);
  }
  const valid = openIds.length;
  const selId = valid ? openIds[valid - 1] : root.id;
  const pick = (k) => (n) => {
    // coluna k (0 = raiz): abre este nó; clicar de novo no nó aberto fecha o ramo
    if (k === 0) return setParam('path', '');
    const base = openIds.slice(0, k - 1);
    const next = openIds[k - 1] === n.id ? base : [...base, n.id];
    setParam('path', next.join(','));
  };
  const inner = h('div', { class: 'mm-inner' });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'mm-lines');
  const colEls = cols.map((nodes, k) => h('div', { class: 'mm-col' },
    nodes.map((n) => nodeEl(n, { open: k === 0 ? true : openIds[k - 1] === n.id, selected: n.id === selId, depth: k, onPick: pick(k) }))));
  inner.append(svg, ...colEls);
  const scroller = h('div', { class: 'mm-scroll' }, inner);

  const draw = () => {
    if (!inner.isConnected) return;
    colEls.forEach((c) => (c.style.marginTop = '0px'));
    const base = inner.getBoundingClientRect();
    // centraliza cada coluna em torno do nó de origem
    for (let k = 1; k < colEls.length; k++) {
      const srcId = k === 1 ? root.id : openIds[k - 2];
      const srcEl = colEls[k - 1].querySelector(`[data-id="${srcId}"]`);
      if (!srcEl) continue;
      const sr = srcEl.getBoundingClientRect();
      const cr = colEls[k].getBoundingClientRect();
      const want = sr.top + sr.height / 2 - cr.height / 2 - base.top;
      colEls[k].style.marginTop = Math.max(0, want) + 'px';
    }
    const b2 = inner.getBoundingClientRect();
    svg.setAttribute('width', b2.width);
    svg.setAttribute('height', b2.height);
    svg.replaceChildren();
    for (let k = 1; k < colEls.length; k++) {
      const srcId = k === 1 ? root.id : openIds[k - 2];
      const srcEl = colEls[k - 1].querySelector(`[data-id="${srcId}"]`);
      if (!srcEl) continue;
      const s = srcEl.getBoundingClientRect();
      const x1 = s.right - b2.left, y1 = s.top + s.height / 2 - b2.top;
      colEls[k].querySelectorAll('.mm-node').forEach((t) => {
        const r = t.getBoundingClientRect();
        const x2 = r.left - b2.left, y2 = r.top + r.height / 2 - b2.top;
        const mx = (x1 + x2) / 2;
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`);
        if (t.classList.contains('open')) p.setAttribute('class', 'on');
        svg.append(p);
      });
    }
    // mantém o último ramo aberto à vista
    const last = colEls[colEls.length - 1];
    if (last && scroller.scrollWidth > scroller.clientWidth && valid) scroller.scrollLeft = Math.max(0, last.offsetLeft + last.offsetWidth - scroller.clientWidth + 20);
  };
  requestAnimationFrame(() => requestAnimationFrame(draw));
  const onResize = () => (inner.isConnected ? draw() : window.removeEventListener('resize', onResize));
  window.addEventListener('resize', onResize);

  const sel = selId === root.id ? root : findNode(selId);
  const visibleKids = colEls.length > valid + 1 ? cols[valid + 1] : [];
  return { el: scroller, selected: sel, visibleKids };
}

// Painel do item selecionado (resumo curto + atalhos)
export function nodePanel(n, root) {
  const r = n.rec;
  const db = store.db;
  if (n.kind === 'acc') {
    const st = accountStats(r);
    return h('div', { class: 'mm-panel' },
      h('div', { class: 'mm-panel-head' },
        h('div', null, h('b', null, r.name), ' ', healthBadge(st), h('small', { class: 'block muted' }, [n.id === root.id ? 'conta' : 'subconta', r.status, r.vendorNo && `${D.vendorNoShort} #${r.vendorNo}`, `${countAll(n)} itens na estrutura`].filter(Boolean).join(' · '))),
        h('div', { class: 'actions' },
          n.id === root.id ? null : btn('Abrir conta →', () => go(`#/account/${r.id}`), 'primary small'),
          btn('＋ Unidade', () => openForm('units', { accountId: r.id }), 'small'),
          btn('Editar conta', () => openForm('accounts', r), 'small ghost'))),
      h('small', { class: 'muted' }, 'Clique numa unidade para abrir as subdivisões; ↗ abre a página dela. Arraste um cartão: soltando no meio de outro, ele vai para dentro; soltando na borda de cima ou de baixo, muda a ordem.'));
  }
  const c = unitCounts(r);
  const leader = r.leaderId && db.contacts.find((x) => x.id === r.leaderId);
  const people = db.contacts.filter((x) => x.unitId === r.id && !x.inactive);
  const ch = r.challenges || '';
  return h('div', { class: 'mm-panel prio-' + (r.priority || 'Média') },
    h('div', { class: 'mm-panel-head' },
      h('div', null,
        h('b', null, r.name), ' ', badge(r.penetration || 'Desconhecido', penKey(r.penetration)), r.priority === 'Alta' ? [' ', badge('Prioridade alta', 'accent')] : null,
        h('small', { class: 'block muted' }, [r.type, r.code, r.users ? `${r.users} usuários` : null, leader ? `líder: ${leader.name}` : null, r.vendorNo && `#${r.vendorNo}`].filter(Boolean).join(' · '))),
      h('div', { class: 'actions' },
        btn('Abrir página da unidade →', () => go(`#/unit/${r.id}`), 'primary small'),
        btn('Editar', () => openForm('units', r), 'small ghost'))),
    r.description || ch ? h('p', { class: 'mm-clamp' }, r.description || ch) : h('p', { class: 'muted' }, isLight(r) ? 'Unidade leve: só nome, usuários e líder.' : 'Desafios ainda não mapeados.'),
    h('div', { class: 'mm-panel-foot' },
      people.slice(0, 6).map((p) => h('span', { class: 'chip', onclick: () => openForm('contacts', p) }, p.name)),
      people.length > 6 ? h('small', { class: 'muted' }, `+${people.length - 6}`) : people.length ? null : h('small', { class: 'muted' }, 'sem pessoas mapeadas'),
      c.lic ? badge(`${c.lic} licença(s)`, 'ok') : null,
      c.pre ? badge(`${c.pre} iniciativa(s)`, 'info') : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn tiny ghost', onclick: () => openForm('units', { accountId: r.accountId, parentUnitId: r.id }) }, '＋ subunidade'),
      h('button', { class: 'btn tiny ghost', onclick: () => openForm('contacts', { accountId: r.accountId, unitId: r.id }) }, '＋ pessoa'),
      h('button', { class: 'btn tiny ghost', onclick: () => openForm('prospects', { accountId: r.accountId, unitId: r.id }) }, '＋ iniciativa')));
}

// Lista completa recuada (visão geral, tudo aberto)
export function outline(root) {
  const rows = [];
  const walk = (n, d) => nodeChildren(n).forEach((c) => { rows.push({ n: c, d }); walk(c, d + 1); });
  walk(root, 0);
  if (!rows.length) return h('div', { class: 'empty' }, 'Estrutura vazia. Comece por “＋ Unidade / departamento”.');
  return h('ul', { class: 'mm-outline' }, rows.map(({ n, d }) => {
    const r = n.rec;
    const c = n.kind === 'unit' ? unitCounts(r) : null;
    return h('li', { style: { paddingLeft: d * 22 + 'px' }, class: n.kind, onclick: () => go(n.kind === 'acc' ? `#/account/${r.id}?tab=map` : `#/unit/${r.id}`) },
      n.kind === 'unit' ? h('i', { class: 'pen ' + penKey(r.penetration) }) : h('span', { class: 'muted' }, '▣ '),
      h('b', null, r.name),
      h('small', { class: 'muted' }, ' ' + [n.kind === 'acc' ? 'subconta' : r.code, r.users ? `${r.users} usuários` : null, r.vendorNo && '#' + r.vendorNo].filter(Boolean).join(' · ')),
      c && c.people ? h('small', null, ' · 👤 ' + c.people) : null,
      c && c.pre ? h('small', { class: 'c-info' }, ' · ◆ ' + c.pre) : null,
      r.priority === 'Alta' ? h('small', { class: 'c-accent' }, ' · ▲ alta') : null);
  }));
}

// ---------- Página da unidade ----------
export function unitDetail({ id }) {
  const db = store.db;
  const u = get('units', id);
  if (!u) return h('div', { class: 'page' }, h('p', null, 'Unidade não encontrada. '), h('a', { href: '#/accounts' }, 'Voltar'));
  const acc = get('accounts', u.accountId);
  const chain = [];
  let p = u.parentUnitId && get('units', u.parentUnitId);
  let guard = 0;
  while (p && guard++ < 10) { chain.unshift(p); p = p.parentUnitId && get('units', p.parentUnitId); }
  // conta onde a unidade aparece no mapa (subconta pendurada na conta-mãe → abre a mãe)
  const mapAcc = acc;
  const mapPath = [...chain.map((x) => x.id), u.id];
  const ids = subtreeUnitIds(u.id);
  const inSub = (r) => r.unitId && ids.has(r.unitId);
  const kids = nodeChildren(unitNode(u));
  const people = db.contacts.filter(inSub).sort((a, b) => (a.unitId === u.id ? 0 : 1) - (b.unitId === u.id ? 0 : 1) || (a.name || '').localeCompare(b.name || '', 'pt-BR'));
  const lic = db.licenses.filter(inSub);
  const pre = db.prospects.filter(inSub);
  const preOpen = pre.filter(isOpenPre);
  const leader = u.leaderId && db.contacts.find((x) => x.id === u.leaderId);
  const tl = [
    ...db.interactions.filter(inSub).map((i) => ({ date: i.date, icon: '💬', kind: i.type, title: i.subject, sub: i.summary, open: () => openForm('interactions', i) })),
    ...db.techActivities.filter(inSub).map((t) => ({ date: t.date, icon: '⚙', kind: t.type, title: t.title, sub: [t.specialist, t.status].filter(Boolean).join(' · '), open: () => openForm('techActivities', t) })),
    ...db.trials.filter(inSub).map((t) => ({ date: t.startDate, icon: '🔑', kind: t.kind, title: t.products, sub: `${t.status || ''} · até ${fmt.date(t.endDate)}`, open: () => openForm('trials', t) })),
    ...db.engagements.filter(inSub).map((e) => ({ date: e.date, icon: '★', kind: e.type, title: e.title, sub: e.status, open: () => openForm('engagements', e) })),
    ...db.trainings.filter(inSub).map((t) => ({ date: t.startDate, icon: '🎓', kind: 'Treinamento', title: t.course, sub: t.status, open: () => openForm('trainings', t) })),
  ].filter((x) => x.date).sort((a, b) => b.date.localeCompare(a.date));
  const lastI = tl.find((x) => x.icon === '💬');
  const light = isLight(u);
  const trig = unitTriggers(u);
  const field = (key, label) => {
    if (u[key] && String(u[key]).trim()) return h('div', { class: 'u-field' }, h('span', { class: 'lbl' }, label), h('p', { class: 'pre-wrap' }, u[key]));
    const inh = unitInherited(u, key);
    if (inh) return h('div', { class: 'u-field inherited' }, h('span', { class: 'lbl' }, label), h('small', { class: 'muted block' }, `herdado de ${inh.from.name}`), h('p', { class: 'pre-wrap' }, inh.value));
    return null;
  };
  return h('div', { class: 'page' },
    h('div', { class: 'crumbs' },
      h('a', { href: '#/accounts' }, 'Contas'), ' / ',
      acc ? h('a', { href: `#/account/${acc.id}?tab=map` }, acc.name) : '—',
      chain.map((x) => [' / ', h('a', { href: `#/unit/${x.id}` }, x.name)])),
    h('div', { class: 'page-head acc-head' },
      h('div', null,
        h('h1', null, u.name || '(sem nome)', ' ', badge(u.penetration || 'Desconhecido', penKey(u.penetration)), u.priority === 'Alta' ? [' ', badge('Prioridade alta', 'accent')] : null, light ? [' ', badge('Leve', 'muted')] : null),
        h('p', { class: 'muted' }, [u.type, u.code, u.users ? `${u.users} usuários` : null, leader ? `líder: ${leader.name}` : null, u.vendorNo ? `${D.vendorNoShort} #${u.vendorNo}` : null].filter(Boolean).join(' · '))),
      h('div', { class: 'actions' },
        btn('＋ Registrar interação', () => quickLog({ accountId: u.accountId, unitId: u.id }), 'primary'),
        btn('＋ Iniciativa', () => openForm('prospects', { accountId: u.accountId, unitId: u.id })),
        btn('＋ Tarefa', () => quickTask({ accountId: u.accountId, title: `${u.name}: ` })),
        btn('Editar unidade', () => openForm('units', u)),
        btn('Ver no mapa', () => go(`#/account/${mapAcc.id}?tab=map&path=${mapPath.join(',')}`), 'ghost'))),
    h('div', { class: 'kpis small' },
      kpi('Pessoas', people.length, `${people.filter((c) => c.unitId === u.id).length} nesta unidade, ${people.filter((c) => c.unitId !== u.id).length} abaixo`, !people.length ? 'warn' : ''),
      kpi('Subdivisões', kids.length, kids.length ? 'veja abaixo' : 'nenhuma'),
      kpi('Licenças ativas', lic.filter((l) => ['Ativa', 'Não iniciada'].includes(l.status)).length, `${lic.length} no total`),
      kpi('Iniciativas abertas', preOpen.length, preOpen.length ? fmt.usd(preOpen.reduce((t, x) => t + (Number(x.potential) || 0), 0)) : 'nenhuma'),
      kpi('Última interação', lastI ? fmt.rel(lastI.date) : 'nunca', lastI ? lastI.title : ''),
      u.potential ? kpi('Potencial estimado', fmt.usd(u.potential), D.cur) : null),
    trig.length && light ? h('div', { class: 'card warn-strip' }, '⚑ Vale aprofundar esta unidade: ', trig.join(' · ')) : null,
    h('div', { class: 'grid-2' },
      h('div', null,
        section('O que fazem', btn('Editar', () => openForm('units', u), 'small ghost'),
          [field('description', 'Missão'), field('products', 'Desenvolve'), field('challenges', 'Desafios e dores'), field('compelling', 'Eventos motivadores')].filter(Boolean).length
            ? [field('description', 'Missão'), field('products', 'Desenvolve'), field('challenges', 'Desafios e dores'), field('compelling', 'Eventos motivadores')]
            : h('div', { class: 'empty' }, 'Nada mapeado ainda.')),
        section('Como gerar valor', null,
          [field('solutions', 'Soluções aderentes'), field('value', 'Hipótese de valor'), field('competitors', 'Ferramentas / concorrentes')].filter(Boolean).length
            ? [field('solutions', 'Soluções aderentes'), field('value', 'Hipótese de valor'), field('competitors', 'Ferramentas / concorrentes')]
            : h('div', { class: 'empty' }, 'Sem hipótese de valor ainda.'),
          u.nextAction ? h('div', { class: 'next' }, '→ ', u.nextAction) : null),
        section('Whitespace da unidade', h('small', { class: 'muted' }, 'soma as subdivisões'), wsMatrix([{ label: u.name, row: unitWhitespace(u), onCycle: (k) => cycleWs('units', u, k) }])),
        u.notes || u.link ? section('Observações', null, u.notes ? h('div', { class: 'note' }, u.notes) : null, u.link ? h('a', { href: u.link, target: '_blank', class: 'link' }, 'Abrir link ↗') : null) : null),
      h('div', null,
        section(`Subdivisões (${kids.length})`, btn('＋ Subunidade', () => openForm('units', { accountId: u.accountId, parentUnitId: u.id }), 'small'),
          kids.length ? h('ul', { class: 'list compact' }, kids.map((n) => {
            const r = n.rec;
            const c = n.kind === 'unit' ? unitCounts(r) : null;
            return h('li', { class: 'click', onclick: () => go(n.kind === 'unit' ? `#/unit/${r.id}` : `#/account/${r.id}`) },
              h('div', { class: 'li-main' }, h('b', null, n.kind === 'unit' ? h('i', { class: 'pen ' + penKey(r.penetration) }) : '▣ ', r.name),
                h('small', null, [n.kind === 'acc' ? 'subconta' : r.type, r.code, r.users ? `${r.users} usuários` : null, c && c.people ? `${c.people} pessoa(s)` : null, c && c.pre ? `${c.pre} iniciativa(s)` : null].filter(Boolean).join(' · '))),
              h('span', { class: 'muted' }, '›'));
          })) : h('div', { class: 'empty' }, 'Nenhuma subdivisão.')),
        section(`Pessoas (${people.length})`, btn('＋ Pessoa', () => openForm('contacts', { accountId: u.accountId, unitId: u.id }), 'small'),
          table(people, [
            { label: 'Nome', key: 'name', render: (c) => h('div', null, h('b', null, c.name), c.unitId !== u.id ? h('small', { class: 'block muted' }, get('units', c.unitId)?.name || '') : null) },
            { label: 'Cargo', key: 'title', render: (c) => h('small', null, c.title || '—') },
            { label: 'Papel', key: 'role', render: (c) => badge(c.role || '—', c.role === 'Champion' ? 'ok' : '') },
          ], { onRow: (c) => openForm('contacts', c), empty: 'Ninguém mapeado nesta unidade.' })),
        section(`Iniciativas (${pre.length})`, null,
          table(pre, [
            { label: 'Iniciativa', key: 'title', render: (x) => h('b', null, x.title) },
            { label: 'Estágio', key: 'stage', render: (x) => stageBadge(x.stage) },
            { label: 'Potencial', key: 'potential', cls: 'num', render: (x) => fmt.usd(x.potential) },
            { label: 'Próximo passo', key: 'nextStepDate', render: (x) => h('small', null, x.nextStep || '—', ' ', x.nextStepDate ? dueBadge(x.nextStepDate) : null) },
          ], { onRow: (x) => openForm('prospects', x), empty: 'Nenhuma iniciativa ligada a esta unidade.' })),
        lic.length ? section(`Licenças (${lic.length})`, null,
          table(lic, [
            { label: 'Produto', key: 'product', render: (l) => h('b', null, l.product) },
            { label: 'Qtd', key: 'qty', cls: 'num' },
            { label: 'Situação', key: 'status', render: (l) => badge(l.status || '—', { Ativa: 'ok', 'Não iniciada': 'info' }[l.status] || 'muted') },
            { label: 'Expiração', key: 'renewalDate', render: (l) => fmt.date(l.renewalDate) },
          ], { onRow: (l) => openForm('licenses', l) })) : null,
        section('Histórico da unidade', null,
          tl.length ? h('ul', { class: 'timeline' }, tl.slice(0, 12).map((it) => h('li', { class: 'click', onclick: it.open },
            h('span', { class: 'tl-date' }, fmt.date(it.date)),
            h('div', null, h('small', { class: 'muted' }, it.icon + ' ' + (it.kind || '')), h('b', { class: 'block' }, it.title), it.sub ? h('small', { class: 'block' }, it.sub) : null))))
            : h('div', { class: 'empty' }, 'Nada registrado com esta unidade (o campo “Unidade” das interações e atividades liga o registro aqui).')),
      )),
  );
}

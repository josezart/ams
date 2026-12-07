// Simulador de atingimento de meta (abre pelo card de meta do Painel).
// Nada aqui é gravado: o cenário fica só na memória desta aba (some ao recarregar a página).
import { store } from '../store.js';
import { h, modal, quotaLevel, toast } from '../ui.js';
import { quotaSummary, accName, isOpenPre, shiftQuarter } from '../engine.js';
import { fmt, periodLabel, currentPeriods, today } from '../util.js';
import { D } from '../domain.js';

const scenarios = {}; // período → { base, deals }
let seq = 0;

const num = (v) => {
  const raw = String(v ?? '').trim().toLowerCase();
  const mult = /\d\s*k$/.test(raw) ? 1e3 : /\d\s*m$/.test(raw) ? 1e6 : 1; // aceita 45k, 1,2M
  const s = raw.replace(/[^\d,.\-]/g, '');
  if (!s) return 0;
  if (mult > 1) return (Number(s.replace(',', '.')) || 0) * mult;
  // aceita "45.000", "45,5", "45000.50"
  const n = /,\d{1,2}$/.test(s) ? Number(s.replace(/\./g, '').replace(',', '.')) : Number(s.replace(/[.,](?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const pct = (d, t) => (t ? Math.round((d / t) * 100) : null);
const BANDS = { rr: [70, 85, 100], nb: [70, 90, 100], total: [70, 85, 100] };

function getScenario(period) {
  if (!scenarios[period]) {
    const { q } = quotaSummary(period);
    scenarios[period] = {
      base: { rrDone: Number(q?.rrDone) || 0, rrTarget: Number(q?.rrTarget) || 0, nbDone: Number(q?.nbDone) || 0, nbTarget: Number(q?.nbTarget) || 0 },
      deals: [],
    };
  }
  return scenarios[period];
}

export function openQuotaSim(initialPeriod) {
  const fe = store.db.settings.fyEndMonth;
  const per = currentPeriods(today(), fe);
  const periods = [per.quarter, shiftQuarter(per.quarter, 1), per.year];
  let period = periods.includes(initialPeriod) ? initialPeriod : per.quarter;

  const body = h('div', { class: 'qsim' });
  const draw = () => {
    const sc = getScenario(period);
    const { base, deals } = sc;
    body.innerHTML = '';

    // --- cabeçalho: período ---
    const perSel = h('select', { onchange: (e) => { period = e.target.value; draw(); } },
      periods.map((p) => h('option', { value: p, selected: p === period }, periodLabel(p))));

    // --- resultados ---
    const results = h('div', { class: 'qsim-results' });
    const calc = () => {
      const on = deals.filter((d) => d.on);
      const add = (type) => on.filter((d) => d.type === type).reduce((s, d) => s + num(d.value), 0);
      const rrAdd = add('RR');
      const nbAdd = add('NB');
      const rows = [
        ['Renewals', 'rr', base.rrDone, rrAdd, base.rrTarget],
        ['New Business', 'nb', base.nbDone, nbAdd, base.nbTarget],
        ['Total', 'total', base.rrDone + base.nbDone, rrAdd + nbAdd, base.rrTarget + base.nbTarget],
      ];
      results.innerHTML = '';
      rows.forEach(([label, kind, done, plus, target]) => {
        const now = pct(done, target);
        const proj = pct(done + plus, target);
        const tot = done + plus;
        const gaps = BANDS[kind].map((b) => {
          const need = (target * b) / 100 - tot;
          return h('span', { class: 'qsim-gap' + (need <= 0 ? ' ok' : '') }, `${b}%: `, need <= 0 ? '✓' : 'faltam ' + fmt.usd(need));
        });
        results.append(h('div', { class: 'qsim-row' },
          h('div', { class: 'qsim-label' },
            h('b', null, label),
            h('small', { class: 'muted' }, target ? `${fmt.usd(done)}${plus ? ` + ${fmt.usd(plus)}` : ''} = ${fmt.usd(tot)} de ${fmt.usd(target)}` : 'defina a meta acima')),
          h('div', { class: 'progress big ' + quotaLevel(kind, proj) },
            h('i', { style: { width: Math.min(100, proj || 0) + '%' } }),
            h('span', null, proj == null ? '—' : plus && now !== proj ? `${now}% → ${proj}%` : proj + '%')),
          target ? h('div', { class: 'qsim-gaps' }, gaps) : null,
        ));
      });
    };

    // --- base (realizado e meta, editáveis só aqui) ---
    const baseInput = (k) => h('input', { class: 'money', inputmode: 'decimal', value: base[k] ? fmt.usdFull(base[k]).replace(/^US\$\s?/, '') : '', placeholder: '0',
      oninput: (e) => { base[k] = num(e.target.value); calc(); } });
    const baseBox = h('div', { class: 'qsim-base' },
      h('div', null, h('span', null, 'Renewals realizado'), baseInput('rrDone')),
      h('div', null, h('span', null, 'Meta Renewals'), baseInput('rrTarget')),
      h('div', null, h('span', null, 'New Business realizado'), baseInput('nbDone')),
      h('div', null, h('span', null, 'Meta New Business'), baseInput('nbTarget')));

    // --- negócios simulados ---
    const list = h('div', { class: 'qsim-deals' });
    const drawDeals = () => {
      list.innerHTML = '';
      if (!deals.length) list.append(h('div', { class: 'empty small' }, 'Adicione negócios para ver o efeito na meta.'));
      deals.forEach((d) => {
        list.append(h('div', { class: 'qsim-deal' + (d.on ? '' : ' off') },
          h('input', { type: 'checkbox', checked: d.on, title: 'Considerar no cálculo', onchange: (e) => { d.on = e.target.checked; e.target.closest('.qsim-deal').classList.toggle('off', !d.on); calc(); } }),
          h('input', { class: 'desc', value: d.label, placeholder: 'Descrição (opcional)', oninput: (e) => (d.label = e.target.value) }),
          h('div', { class: 'seg' }, ['RR', 'NB'].map((t) => h('button', { type: 'button', class: d.type === t ? 'on' : '', title: t === 'RR' ? 'Renewal' : 'New Business',
            onclick: (e) => { d.type = t; e.target.parentNode.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.textContent === t)); calc(); } }, t))),
          h('input', { class: 'money', inputmode: 'decimal', value: d.value, placeholder: `${D.cur} (ex.: 45k)`, oninput: (e) => { d.value = e.target.value; calc(); } }),
          h('button', { type: 'button', class: 'icon-btn', title: 'Remover', onclick: () => { deals.splice(deals.indexOf(d), 1); drawDeals(); calc(); } }, '✕'),
        ));
      });
    };
    const addDeal = (d) => deals.push({ id: ++seq, on: true, type: 'NB', label: '', value: '', ...d });
    const inPeriod = (p) => p && (p === period || (/^FY\d{4}$/.test(period) && p.startsWith(period + '-')));
    const has = (src) => deals.some((d) => d.src === src);

    const addMrp = () => {
      const open = store.db.mrp.filter((m) => inPeriod(m.period) && ['Aberto', 'Renovado parcial'].includes(m.status || 'Aberto'));
      let n = 0;
      open.forEach((m) => {
        const left = (Number(m.value) || 0) - (m.status === 'Renovado parcial' ? Number(m.renewed) || 0 : 0);
        if (left > 0 && !has('mrp:' + m.id)) { addDeal({ src: 'mrp:' + m.id, type: 'RR', label: `Renovação · ${accName(m.accountId)}`, value: String(left) }); n++; }
      });
      toast(n ? `${n} renovação(ões) em aberto adicionada(s)` : 'Nenhuma renovação em aberto (MRP) neste período', n ? '' : 'warn');
      drawDeals(); calc();
    };
    const addPre = () => {
      const list2 = store.db.prospects.filter((p) => isOpenPre(p) && inPeriod(p.targetQuarter) && Number(p.potential) > 0);
      let n = 0;
      list2.forEach((p) => {
        if (!has('pre:' + p.id)) { addDeal({ src: 'pre:' + p.id, type: 'NB', label: `${accName(p.accountId)} · ${p.title || 'Iniciativa'}`, value: String(p.potential), on: p.stage?.startsWith('6') }); n++; }
      });
      toast(n ? `${n} iniciativa(s) adicionada(s) — as que não estão “Pronto para o Salesforce” entram desmarcadas` : 'Nenhuma iniciativa com potencial e trimestre-alvo neste período', n ? '' : 'warn');
      drawDeals(); calc();
    };

    body.append(
      h('div', { class: 'qsim-top' },
        h('label', null, h('span', { class: 'muted small' }, 'Período '), perSel),
        h('small', { class: 'muted' }, 'Nada aqui é salvo: é só uma simulação (fica nesta aba até recarregar a página).')),
      h('details', { class: 'qsim-base-wrap' }, h('summary', null, 'Realizado e meta (vêm da meta cadastrada; dá para ajustar aqui sem salvar)'), baseBox),
      h('div', { class: 'qsim-head' }, h('b', null, 'Negócios simulados'),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small primary', onclick: () => { addDeal({}); drawDeals(); calc(); list.querySelector('.qsim-deal:last-child .money')?.focus(); } }, '+ Negócio'),
          h('button', { class: 'btn small ghost', onclick: addMrp }, '+ Renovações em aberto (MRP)'),
          h('button', { class: 'btn small ghost', onclick: addPre }, '+ Iniciativas do período'),
          h('button', { class: 'btn small ghost', onclick: () => { deals.splice(0); drawDeals(); calc(); } }, 'Limpar'))),
      list,
      h('div', { class: 'qsim-head' }, h('b', null, 'Resultado')),
      results,
    );
    drawDeals();
    calc();
  };
  draw();
  modal('Simulador de meta', body, { wide: true });
}

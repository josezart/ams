// Configuração do ambiente (vocabulário, listas e catálogo).
// O código traz só textos genéricos. O conteúdo específico vem do pacote de configuração,
// que fica guardado dentro do cofre criptografado (db.domain) e é aplicado ao abrir.
import { ENUMS, FIELDS, ENTITIES, DEFAULTS, WEEK_REVIEW, PILLARS, FAMILY_GROUPS, FAMILIES, CORE_FAMILIES, SOLUTION_HINTS, PRODUCTS } from './schema.js';

// Textos usados nas telas (valores neutros até o pacote ser aplicado)
const NEUTRAL = {
  cur: 'USD',
  vendorNo: 'Nº no fornecedor',
  vendorNoShort: 'Nº',
  team: 'Time interno',
  teamShort: 'time interno',
  tam: 'TAM',
  usesLabel: 'Usam a solução',
  usesHint: 'onde cada unidade já usa a solução e onde há espaço; clique nas células livres para marcar Potencial, Usa via pool ou Sem fit',
  matrixTitle: 'Matriz unidade × domínio',
  fullCatalog: 'Catálogo completo',
  fullCatalogHint: 'agrupado por família',
  trials: 'Avaliações',
  trialsAdd: 'Avaliação / acesso temporário',
  trialsInCourse: 'AVALIAÇÕES EM CURSO',
  trainings: 'Treinamentos',
  trainingAdd: 'Treinamento / acesso',
  trainingsSection: 'Treinamentos e acessos',
  trainingsKpiHint: 'plataformas, trilhas, cursos',
  licenseSource: '',
  leasesHint: 'licenças temporárias',
  maintExpired: 'Manutenção expirada',
  valueCol: 'Valor',
  fyHint: '',
  productsExample: 'Digite ou escolha… Enter para adicionar',
  qJobs: 'vagas engenheiro',
  qJobsPre: 'vaga engenheiro',
  qLinkedin: 'gerente',
  qLinkedinPre: 'diretor OR gerente',
  qFunding: 'edital OR licitação OR projeto',
  qFundingPre: 'edital OR BNDES projeto',
  pillarAll: 'Todos os pilares',
  refTab: 'Capacitação',
  refSection: 'Vendas de capacitação',
  refAdd: 'Venda de capacitação',
  feeLabel: 'Comissão',
  feeNote: '',
  mapPrefixes: ['dep', 'sec'],
};
export const D = { ...NEUTRAL };
export const domainState = { loaded: false, at: '' };

// Índices das listas usados pela lógica (valores vêm do pacote)
// Regras de comissão: { perUnit: { tipo: valor por inscrição }, tiers: { tipo: [[até, valor], …, [null, valor]] } }
export const FEE = { perUnit: {}, tiers: {} };
export const PEN = { uses: 0, partial: 1, competitor: 2, none: 3, unknown: 4 };

const originals = new Map(); // guarda rótulos originais para reaplicar sem acumular
function replaceArray(arr, items) {
  if (!Array.isArray(arr) || !Array.isArray(items)) return;
  arr.splice(0, arr.length, ...items);
}

// Valores acrescentados depois que o pacote foi feito: entram mesmo quando o pacote traz a lista inteira.
// Vão depois da posição indicada para não deslocar os índices usados pela lógica (ex.: contactRole[4..6]).
const ENUM_ADDS = { contactRole: [['Technical Buyer', 6]] };
export function ensureEnumAdds() {
  for (const [k, adds] of Object.entries(ENUM_ADDS)) {
    const arr = ENUMS[k];
    if (!arr) continue;
    adds.forEach(([v, after]) => { if (!arr.includes(v)) arr.splice(Math.min(after + 1, arr.length), 0, v); });
  }
}

export function applyDomain(pack) {
  if (!pack || typeof pack !== 'object') return false;
  Object.assign(D, NEUTRAL, pack.strings || {});
  for (const [k, items] of Object.entries(pack.enums || {})) {
    if (!ENUMS[k]) ENUMS[k] = [];
    replaceArray(ENUMS[k], items);
  }
  ensureEnumAdds();
  replaceArray(PILLARS, pack.pillars);
  replaceArray(FAMILY_GROUPS, pack.familyGroups);
  replaceArray(FAMILIES, pack.families);
  replaceArray(CORE_FAMILIES, FAMILIES.filter((f) => f.core));
  replaceArray(SOLUTION_HINTS, pack.hints);
  replaceArray(PRODUCTS, (pack.catalog || []).map((p) => (Array.isArray(p) ? p[0] : p)));
  replaceArray(WEEK_REVIEW, pack.weekReview);
  // Rótulos e dicas dos formulários: { 'colecao.campo': { label, hint } }
  for (const [c, fields] of Object.entries(FIELDS)) {
    for (const f of fields) {
      const id = `${c}.${f.key || f.label}`;
      if (!originals.has(id)) originals.set(id, { label: f.label, hint: f.hint });
      const o = originals.get(id);
      const p = (pack.labels || {})[id] || {};
      f.label = (p.label ?? o.label)?.replace('(USD)', `(${D.cur})`);
      f.hint = p.hint ?? o.hint;
    }
  }
  for (const [k, v] of Object.entries(pack.entities || {})) if (ENTITIES[k]) Object.assign(ENTITIES[k], v);
  for (const [k, v] of Object.entries(pack.defaults || {})) if (DEFAULTS[k]) Object.assign(DEFAULTS[k], v);
  FEE.perUnit = pack.feeRules?.perUnit || {};
  FEE.tiers = pack.feeRules?.tiers || {};
  domainState.loaded = true;
  domainState.at = pack.at || '';
  return true;
}

// Renomeia campos/coleções antigos conforme o pacote (migração única dos dados).
export function migrateKeys(db, pack) {
  const rn = pack?.renames;
  if (!db || !rn) return false;
  let changed = false;
  for (const [from, to] of Object.entries(rn.collections || {})) {
    if (Array.isArray(db[from])) {
      db[to] = [...(Array.isArray(db[to]) ? db[to] : []), ...db[from]];
      delete db[from];
      changed = true;
    }
  }
  const fields = Object.entries(rn.fields || {});
  if (fields.length) {
    for (const v of Object.values(db)) {
      if (!Array.isArray(v)) continue;
      for (const r of v) {
        if (!r || typeof r !== 'object') continue;
        for (const [from, to] of fields) {
          if (from in r) {
            if (r[to] == null || r[to] === '') r[to] = r[from];
            delete r[from];
            changed = true; // sem mudar updatedAt: todas as cópias migram igual e continuam equivalentes
          }
        }
      }
    }
  }
  return changed;
}

// Rótulo de coluna/campo pelo id (para telas que montam rótulos à parte)
export const fieldLabel = (c, key) => FIELDS[c]?.find((f) => f.key === key)?.label || key;

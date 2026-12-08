// Sincronização do cofre criptografado com o repositório GitHub (API Contents).
export const configured = (g) => !!(g && g.owner && g.repo && g.token);

function api(g) {
  const path = (g.path || 'data/vault.json').replace(/^\/+/, '');
  return `https://api.github.com/repos/${encodeURIComponent(g.owner)}/${encodeURIComponent(g.repo)}/contents/${path}`;
}
function headers(g, extra = {}) {
  return { Authorization: `Bearer ${g.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...extra };
}
function utf8ToB64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

async function currentSha(g) {
  const r = await fetch(`${api(g)}?ref=${encodeURIComponent(g.branch || 'main')}&t=${Date.now()}`, { headers: headers(g), cache: 'no-store' });
  if (r.status === 404) return null;
  if (r.status === 401) throw new Error('Token do GitHub inválido ou expirado');
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status}`);
  return (await r.json()).sha;
}

export async function pushVault(g, vault) {
  const sha = await currentSha(g);
  const body = {
    message: `Atualiza dados (${new Date().toLocaleString('pt-BR')})`,
    content: utf8ToB64(JSON.stringify(vault)),
    branch: g.branch || 'main',
  };
  if (sha) body.sha = sha;
  const r = await fetch(api(g), { method: 'PUT', headers: headers(g, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
  if (!r.ok) {
    const t = await r.text();
    if (r.status === 401) throw new Error('Token do GitHub inválido ou expirado');
    if (r.status === 403 || r.status === 404) throw new Error('Sem permissão de escrita no repositório (confira o token e o nome do repositório)');
    if (r.status === 409) throw new Error('Conflito de versão no GitHub — tente sincronizar novamente');
    throw new Error(`Falha ao enviar (${r.status}): ${t.slice(0, 120)}`);
  }
  return true;
}

export async function pullVault(g) {
  const r = await fetch(`${api(g)}?ref=${encodeURIComponent(g.branch || 'main')}&t=${Date.now()}`, {
    headers: headers(g, { Accept: 'application/vnd.github.raw+json' }),
    cache: 'no-store',
  });
  if (r.status === 404) return null;
  if (r.status === 401) throw new Error('Token do GitHub inválido ou expirado');
  if (r.status === 403) throw new Error('O token não tem acesso a este repositório');
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status}`);
  return JSON.parse(await r.text());
}

// Histórico de versões do cofre (cada envio é um commit no repositório de dados)
export async function listVersions(g, n = 40) {
  const path = (g.path || 'data/vault.json').replace(/^\/+/, '');
  const url = `https://api.github.com/repos/${encodeURIComponent(g.owner)}/${encodeURIComponent(g.repo)}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(g.branch || 'main')}&per_page=${n}`;
  const r = await fetch(url, { headers: headers(g), cache: 'no-store' });
  if (r.status === 401) throw new Error('Token do GitHub inválido ou expirado');
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status}`);
  return (await r.json()).map((c) => ({ sha: c.sha, date: c.commit?.committer?.date || c.commit?.author?.date }));
}
export async function pullVaultAt(g, sha) {
  const r = await fetch(`${api(g)}?ref=${encodeURIComponent(sha)}`, { headers: headers(g, { Accept: 'application/vnd.github.raw+json' }), cache: 'no-store' });
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status}`);
  return JSON.parse(await r.text());
}

export async function testConnection(g) {
  const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(g.owner)}/${encodeURIComponent(g.repo)}`, { headers: headers(g) });
  if (r.status === 401) throw new Error('Token inválido');
  if (r.status === 404) throw new Error('Repositório não encontrado (ou o token não tem acesso a ele)');
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status}`);
  const j = await r.json();
  if (j.permissions && !j.permissions.push) throw new Error('O token não tem permissão de escrita (Contents: Read and write)');
  return j;
}

// Resumo para o e-mail diário (data/briefing.json, sem criptografia, no MESMO repositório privado de dados).
// Contém só o necessário para tarefas, renovações e prospecção; nada de e-mail, telefone, CNPJ, endereço ou token.
export const BRIEFING_PATH = 'data/briefing.json';
let privateChecked = null;
export async function pushBriefing(g, obj) {
  // Segurança: nunca grava o resumo num repositório público.
  const key = `${g.owner}/${g.repo}`;
  if (privateChecked?.key !== key) {
    const r0 = await fetch(`https://api.github.com/repos/${encodeURIComponent(g.owner)}/${encodeURIComponent(g.repo)}`, { headers: headers(g), cache: 'no-store' });
    if (!r0.ok) throw new Error(`GitHub respondeu ${r0.status}`);
    privateChecked = { key, ok: (await r0.json()).private === true };
  }
  if (!privateChecked.ok) throw new Error('Repositório de dados é público: resumo NÃO enviado');
  const bg = { ...g, path: BRIEFING_PATH };
  const sha = await currentSha(bg);
  const body = {
    message: `Atualiza resumo (${new Date().toLocaleString('pt-BR')})`,
    content: utf8ToB64(JSON.stringify(obj, null, 1)),
    branch: g.branch || 'main',
  };
  if (sha) body.sha = sha;
  const r = await fetch(api(bg), { method: 'PUT', headers: headers(g, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Falha ao enviar o resumo (${r.status})`);
  return true;
}

// Cópia CRIPTOGRAFADA do resumo para a tarefa agendada do e-mail (que não acessa o repositório privado).
// Vai para o repositório do site (público), cifrada com AES-256-GCM e uma chave própria (não é a senha do cofre).
export async function pushDigestPublic(g, owner, repo, path, payload) {
  const tg = { ...g, owner, repo, path };
  const sha = await currentSha(tg);
  const body = { message: 'Atualiza cache', content: utf8ToB64(JSON.stringify(payload)), branch: 'main' };
  if (sha) body.sha = sha;
  const r = await fetch(api(tg), { method: 'PUT', headers: headers(g, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
  if (r.status === 403 || r.status === 404) throw new Error(`O token não tem permissão de escrita em ${owner}/${repo} (inclua esse repositório no token, Contents: Read and write)`);
  if (!r.ok) throw new Error(`Falha ao enviar o resumo cifrado (${r.status})`);
  return true;
}

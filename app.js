(function () {
  'use strict';

  var sb = null;
  var META = {};
  var filters = {
    regional: '', loja: '', depto: [], mes: '',
    tipo: '', natureza: '', produto: '',
    data_ini: null, data_fim: null
  };
  var evolTipo = 'ALL';
  var matrizTipo = 'ALL';
  var matrizDeptoTipo = 'ALL';
  var lastMatrizDepto = null;
  var chartEvol = null;
  var loadingCount = 0;

  // Cache em memória + localStorage (evita reconsultar mesmos filtros)
  var memCache = {};
  var CACHE_TTL_MS = 30 * 60 * 1000; // 30 min
  var CACHE_PREFIX = 'painel_cache_v1:';

  function baseVersion() {
    try {
      return localStorage.getItem('painel_atualizado_em') || '';
    } catch (e) { return ''; }
  }

  function cacheKey(name, params) {
    // Versão da base na chave → após importação as chaves antigas param de bater
    return baseVersion() + '|' + name + '::' + JSON.stringify(params || {});
  }

  function cacheGet(name, params) {
    var key = cacheKey(name, params);
    var now = Date.now();
    if (memCache[key] && memCache[key].exp > now) return memCache[key].data;
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + key);
      if (raw) {
        var obj = JSON.parse(raw);
        if (obj && obj.exp > now) {
          memCache[key] = obj;
          return obj.data;
        }
        localStorage.removeItem(CACHE_PREFIX + key);
      }
    } catch (e) {}
    return null;
  }

  function cacheSet(name, params, data) {
    var key = cacheKey(name, params);
    var obj = { exp: Date.now() + CACHE_TTL_MS, data: data };
    memCache[key] = obj;
    try {
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(obj));
    } catch (e) {
      // quota cheia: limpa caches antigos
      try {
        Object.keys(localStorage).forEach(function (k) {
          if (k.indexOf(CACHE_PREFIX) === 0) localStorage.removeItem(k);
        });
        localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(obj));
      } catch (e2) {}
    }
  }

  function cacheClearAll() {
    memCache = {};
    try {
      Object.keys(localStorage).forEach(function (k) {
        if (k.indexOf(CACHE_PREFIX) === 0) localStorage.removeItem(k);
      });
      // mantém painel_atualizado_em / painel_total_lanc — são a "versão" da base
    } catch (e) {}
  }

  var lastDashboard = null;
  var lastMatriz = null;
  var cacheLojas = [];
  var cacheDeptos = [];
  var cacheRegionais = [];

  if (window.Chart && window.ChartDataLabels) {
    Chart.register(ChartDataLabels);
  }

  // Formato mobile-first: inteiro, ponto de milhar, SEM sinal, SEM casas decimais
  // Ex.: -8262234.94 → "8.262.235" (vermelho via moneyClass)
  function fmt(n, dec) {
    var v = Math.round(Number(n || 0));
    return Math.abs(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 });
  }
  function fmtMoney(n) {
    var v = Math.round(Number(n || 0));
    return Math.abs(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 });
  }
  function moneyClass(n) {
    var v = Number(n || 0);
    if (v < -0.5) return 'text-falta font-medium';
    if (v > 0.5) return 'text-sobra font-medium';
    return 'text-slate-600';
  }
  function tipoLabel(cod) {
    return cod === 'N' ? 'Ajustes' : cod === 'T' ? 'TOP20/ Ajuste Negativos' : cod === 'I' ? 'Inv. Dept.' : cod;
  }
  function el(id) { return document.getElementById(id); }


  function matrizFilterParams(tipoLocal) {
    return {
      p_regional: filters.regional || null,
      p_loja: filters.loja || null,
      p_deptos: (filters.depto && filters.depto.length) ? filters.depto : null,
      p_mes: filters.mes || null,
      p_data_ini: filters.data_ini || null,
      p_data_fim: filters.data_fim || null,
      p_tipo: tipoLocal === 'ALL' ? null : tipoLocal,
      p_natureza: filters.natureza || null
    };
  }

  function filterParams() {
    return {
      p_regional: filters.regional || null,
      p_loja: filters.loja || null,
      p_deptos: (filters.depto && filters.depto.length) ? filters.depto : null,
      p_mes: filters.mes || null,
      p_data_ini: filters.data_ini || null,
      p_data_fim: filters.data_fim || null,
      p_tipo: filters.tipo || null,
      p_natureza: filters.natureza || null,
      p_produto: filters.produto || null
    };
  }

  function setLoading(on) {
    loadingCount += on ? 1 : -1;
    if (loadingCount < 0) loadingCount = 0;
    var box = el('loading');
    if (!box) return;
    if (loadingCount === 0) box.style.display = 'none';
    else {
      box.style.display = 'flex';
      if (el('load-pct')) el('load-pct').textContent = 'Consultando Supabase...';
    }
  }

  var inflight = {};
  async function rpc(name, params, opts) {
    opts = opts || {};
    var skipCache = opts.skipCache || name === 'api_produto_detalhe' || name === 'api_meta';
    if (!skipCache) {
      var hit = cacheGet(name, params);
      if (hit !== null && hit !== undefined) return hit;
    }
    // chamadas idênticas em andamento compartilham a mesma resposta (evita pedir 2x ao servidor)
    var key = name + '|' + JSON.stringify(params || {});
    if (inflight[key]) return inflight[key];
    inflight[key] = (async function () {
      var res = await sb.rpc(name, params || {});
      if (res.error) throw new Error(res.error.message || JSON.stringify(res.error));
      if (!skipCache) cacheSet(name, params, res.data);
      return res.data;
    })();
    var limpa = function () { delete inflight[key]; };
    inflight[key].then(limpa, limpa);
    return inflight[key];
  }

  async function init() {
    var u = String(window.SUPABASE_URL || '').trim()
      .replace(/^https:\/\/https:\/\//i, 'https://')
      .replace(/^https:\/\/https\/\//i, 'https://')
      .replace(/^https\/\//i, 'https://')
      .replace(/\/+$/, '');
    if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u;
    window.SUPABASE_URL = u;
    if (!u || /SEU_PROJECT|COLE_AQUI/i.test(u + (window.SUPABASE_ANON_KEY || ''))) {
      if (el('load-pct')) el('load-pct').innerHTML = 'Configure <code>config.js</code> com a URL e a anon key do Supabase.';
      return;
    }
    sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
    setLoading(true);
    try {
      // aquece o cache em paralelo: o refreshAll() logo abaixo encontra tudo pronto
      var topN0 = parseInt((el('top-n-faltas') && el('top-n-faltas').value) || '10', 10);
      var topNS0 = parseInt((el('top-n-sobras') && el('top-n-sobras').value) || '10', 10);
      var warmed = [
        ['api_dashboard', Object.assign({}, filterParams(), { p_top_faltas: topN0, p_top_sobras: topNS0 })],
        ['api_matriz_lojas_mes', matrizFilterParams(matrizTipo)],
        ['api_matriz_deptos_mes', matrizFilterParams(matrizDeptoTipo)]
      ].map(function (w) { return { name: w[0], params: w[1], p: rpc(w[0], w[1]).catch(function () { return undefined; }) }; });
      var cacheLimpo = false;
      META = await rpc('api_meta', {}, { skipCache: true });
      // Detecta nova importação e invalida cache automaticamente (sem ação do usuário)
      try {
        var prev = localStorage.getItem('painel_atualizado_em') || '';
        var prevTotal = localStorage.getItem('painel_total_lanc') || '';
        var cur = META && META.atualizado_em ? String(META.atualizado_em) : '';
        var curTotal = META && META.total != null ? String(META.total) : '';
        if ((cur && prev !== cur) || (curTotal && prevTotal !== curTotal)) {
          cacheClearAll(); cacheLimpo = true;
        }
        if (cur) localStorage.setItem('painel_atualizado_em', cur);
        if (curTotal) localStorage.setItem('painel_total_lanc', curTotal);
      } catch (e) {}
      // base nova: o cache antigo foi limpo, mas o que acabou de chegar do servidor já é atual — recoloca
      if (cacheLimpo) {
        await Promise.all(warmed.map(function (w) {
          return w.p.then(function (d) { if (d !== undefined) cacheSet(w.name, w.params, d); });
        }));
      }
      initFilters();
      if (el('header-sub')) el('header-sub').textContent = '';
      setAtualizado();
      await refreshAll();
    } catch (err) {
      console.error(err);
      if (el('load-pct')) el('load-pct').textContent = 'Erro: ' + err.message;
      return;
    } finally {
      setLoading(false);
    }
  }

  function setAtualizado() {
    var n = el('atualizado-em');
    if (!n) return;
    var raw = META && META.atualizado_em;
    var d = raw ? new Date(raw) : null;
    if (!d || isNaN(d.getTime())) {
      n.textContent = 'Base sem data de importação registrada';
      return;
    }
    n.textContent = 'Atualizado em ' + d.toLocaleDateString('pt-BR') + ' às ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  function fillSelect(id, options, allLabel) {
    var s = el(id);
    if (!s) return;
    var cur = s.value;
    s.innerHTML = '<option value="">' + (allLabel || 'Todos') + '</option>' +
      (options || []).map(function (o) {
        var v = typeof o === 'string' ? o : o.nome;
        return '<option value="' + v + '">' + v + '</option>';
      }).join('');
    if (cur) s.value = cur;
  }

  function initFilters() {
    fillSelect('f-regional', META.regionais || []);
    fillSelect('f-mes', META.meses || []);
    renderDeptoCheckboxes(META.deptos || []);
    fillLojasForRegional();
    if (el('f-regional')) el('f-regional').addEventListener('change', fillLojasForRegional);
    if (el('f-grupo')) el('f-grupo').addEventListener('change', aplicarGrupo);
  }

  // Pereciveis, em ordem alfabetica; o restante e nao perecivel
  var PERECIVEIS = ['acougue', 'flv', 'frios', 'padaria e confeitaria',
    'pas congelados', 'pas refrigerados', 'peixaria', 'rotisserie'];
  function normDepto(s) {
    return String(s || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  function isPerecivel(nome) { return PERECIVEIS.indexOf(normDepto(nome)) >= 0; }
  function grupoDosDeptos(selecionados) {
    var todos = Array.from(document.querySelectorAll('.f-depto-cb')).map(function (c) { return c.value; });
    var pereciveis = todos.filter(isPerecivel);
    var naoPereciveis = todos.filter(function (d) { return !isPerecivel(d); });
    function igual(a, b) {
      return a.length === b.length && a.every(function (d) { return b.indexOf(d) >= 0; });
    }
    if (igual(selecionados, pereciveis) && pereciveis.length) return 'P';
    if (igual(selecionados, naoPereciveis) && naoPereciveis.length) return 'NP';
    return '';
  }
  function syncGrupoSelect() {
    var sel = el('f-grupo');
    if (!sel) return;
    var marcados = Array.from(document.querySelectorAll('.f-depto-cb:checked')).map(function (c) { return c.value; });
    sel.value = grupoDosDeptos(marcados);
  }
  function aplicarGrupo() {
    var grupo = el('f-grupo') ? el('f-grupo').value : '';
    document.querySelectorAll('.f-depto-cb').forEach(function (c) {
      c.checked = grupo === 'P' ? isPerecivel(c.value)
        : grupo === 'NP' ? !isPerecivel(c.value)
        : false;
    });
  }

  function renderDeptoCheckboxes(list) {
    var box = el('f-depto-container');
    if (!box) return;
    var ordenados = (list || []).slice().sort(function (a, b) {
      var na = typeof a === 'string' ? a : a.nome;
      var nb = typeof b === 'string' ? b : b.nome;
      return na.localeCompare(nb, 'pt-BR');
    });
    box.innerHTML = ordenados.map(function (d) {
      var name = typeof d === 'string' ? d : d.nome;
      return '<label class="flex items-center gap-2 text-sm text-slate-700 py-0.5 cursor-pointer">' +
        '<input type="checkbox" class="f-depto-cb rounded border-slate-300 text-brand-600" value="' + name + '" />' +
        '<span>' + name + '</span></label>';
    }).join('') || '<p class="text-xs text-slate-400">Nenhum departamento</p>';
    box.querySelectorAll('.f-depto-cb').forEach(function (c) {
      c.addEventListener('change', syncGrupoSelect);
    });
  }

  function fillLojasForRegional() {
    var reg = el('f-regional') && el('f-regional').value;
    var lojas = META.lojas || [];
    if (reg) lojas = lojas.filter(function (l) { return l.regional === reg; });
    fillSelect('f-loja', lojas.map(function (l) { return l.nome; }));
  }

  function openDrawer() {
    el('drawer').classList.add('open');
    el('drawer-overlay').classList.remove('hidden');
    requestAnimationFrame(function () { el('drawer-overlay').style.opacity = '1'; });
  }
  function closeDrawer() {
    el('drawer').classList.remove('open');
    el('drawer-overlay').style.opacity = '0';
    setTimeout(function () { el('drawer-overlay').classList.add('hidden'); }, 300);
  }

  function readFiltersFromUI() {
    filters.regional = (el('f-regional') && el('f-regional').value) || '';
    filters.loja = (el('f-loja') && el('f-loja').value) || '';
    filters.mes = (el('f-mes') && el('f-mes').value) || '';
    filters.tipo = (el('f-tipo') && el('f-tipo').value) || '';
    filters.natureza = (el('f-natureza') && el('f-natureza').value) || '';
    filters.produto = (el('f-produto') && el('f-produto').value.trim()) || '';
    filters.depto = Array.from(document.querySelectorAll('.f-depto-cb:checked')).map(function (c) { return c.value; });
    // inputs type=date devolvem YYYY-MM-DD (aceito pelo Postgres)
    var di = el('f-data-ini') && el('f-data-ini').value;
    var df = el('f-data-fim') && el('f-data-fim').value;
    filters.data_ini = di ? di : null;
    filters.data_fim = df ? df : null;
  }

  function clearFilters() {
    filters = { regional: '', loja: '', depto: [], mes: '', tipo: '', natureza: '', produto: '', data_ini: null, data_fim: null };
    ['f-regional','f-loja','f-grupo','f-mes','f-tipo','f-natureza'].forEach(function (id) {
      if (el(id)) el(id).value = '';
    });
    if (el('f-produto')) el('f-produto').value = '';
    if (el('f-data-ini')) el('f-data-ini').value = '';
    if (el('f-data-fim')) el('f-data-fim').value = '';
    document.querySelectorAll('.f-depto-cb').forEach(function (c) { c.checked = false; });
    fillLojasForRegional();
    refreshAll();
  }

  function renderActiveChips() {
    var box = el('active-filters');
    if (!box) return;
    var chips = [];
    if (filters.regional) chips.push({ k: 'regional', t: 'Regional: ' + filters.regional });
    if (filters.loja) chips.push({ k: 'loja', t: 'Loja: ' + filters.loja });
    if (filters.depto && filters.depto.length) {
      var grupo = grupoDosDeptos(filters.depto);
      chips.push({ k: 'depto', t: grupo === 'P' ? 'Perecíveis (' + filters.depto.length + ' deptos)'
        : grupo === 'NP' ? 'Não Perecíveis (' + filters.depto.length + ' deptos)'
        : 'Depto: ' + filters.depto.join(', ') });
    }
    if (filters.mes) chips.push({ k: 'mes', t: 'Mês: ' + filters.mes });
    if (filters.tipo) chips.push({ k: 'tipo', t: 'Tipo: ' + tipoLabel(filters.tipo) });
    if (filters.natureza) chips.push({ k: 'natureza', t: 'Natureza: ' + filters.natureza });
    if (filters.produto) chips.push({ k: 'produto', t: 'Produto: ' + filters.produto });
    box.innerHTML = chips.map(function (c) {
      return '<button data-clear="' + c.k + '" class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-brand-50 text-brand-700 text-[11px] font-medium">' +
        c.t + ' <span class="opacity-60">×</span></button>';
    }).join('');
    box.querySelectorAll('[data-clear]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var k = btn.dataset.clear;
        if (k === 'depto') {
          filters.depto = [];
          document.querySelectorAll('.f-depto-cb').forEach(function (c) { c.checked = false; });
          if (el('f-grupo')) el('f-grupo').value = '';
        } else if (k === 'data_ini' || k === 'data_fim') {
          filters[k] = null;
          var dateId = k === 'data_ini' ? 'f-data-ini' : 'f-data-fim';
          if (el(dateId)) el(dateId).value = '';
        } else {
          filters[k] = '';
          var map = { regional: 'f-regional', loja: 'f-loja', mes: 'f-mes', tipo: 'f-tipo', natureza: 'f-natureza', produto: 'f-produto' };
          if (map[k] && el(map[k])) el(map[k]).value = '';
          if (k === 'regional') fillLojasForRegional();
        }
        refreshAll();
      });
    });
  }

  async function refreshAll() {
    renderActiveChips();
    var p = filterParams();
    var topN = parseInt((el('top-n-faltas') && el('top-n-faltas').value) || '10', 10);
    var topNS = parseInt((el('top-n-sobras') && el('top-n-sobras').value) || '10', 10);
    var dashParams = Object.assign({}, p, { p_top_faltas: topN, p_top_sobras: topNS });
    var fromCache = cacheGet('api_dashboard', dashParams) != null;
    if (!fromCache) setLoading(true);

    try {
      // Prefer single RPC (faster); fallback to individuais
      // dispara as matrizes já (em paralelo com o dashboard); os erros ficam guardados
      var pMatriz = rpc('api_matriz_lojas_mes', matrizFilterParams(matrizTipo)).then(function (v) { return { v: v }; }, function (e) { return { e: e }; });
      var pMatrizD = rpc('api_matriz_deptos_mes', matrizFilterParams(matrizDeptoTipo)).then(function (v) { return { v: v }; }, function (e) { return { e: e }; });
      var dash = null;
      try {
        dash = await rpc('api_dashboard', dashParams);
      } catch (e1) {
        console.warn('api_dashboard indisponível, usando RPCs individuais', e1.message);
      }

      if (dash) {
        lastDashboard = dash;
        renderKPIs(dash.kpis || {});
        cacheLojas = dash.lojas || [];
        cacheDeptos = dash.deptos || [];
        cacheRegionais = dash.regionais || [];
        renderLojas(cacheLojas);
        renderDeptos(cacheDeptos);
        renderRegionais(cacheRegionais);
        renderChart(dash.evolucao || []);
        renderTopFaltas(dash.faltas || []);
        renderTopSobras(dash.sobras || []);
      } else {
        var kpis = await rpc('api_kpis', p);
        renderKPIs(kpis || {});
        cacheLojas = await rpc('api_ranking_lojas', p) || [];
        renderLojas(cacheLojas);
        cacheDeptos = await rpc('api_ranking_deptos', p) || [];
        renderDeptos(cacheDeptos);
        cacheRegionais = await rpc('api_ranking_regionais', p) || [];
        renderRegionais(cacheRegionais);
        renderChart(await rpc('api_evolucao', p) || []);
        renderTopFaltas(await rpc('api_top_produtos', Object.assign({}, p, { p_natureza: 'F', p_limit: topN })) || []);
        renderTopSobras(await rpc('api_top_produtos', Object.assign({}, p, { p_natureza: 'S', p_limit: topNS })) || []);
      }

      // Matrizes × meses (respeitam filtros globais)
      var rm = await pMatriz;
      if (rm.e) { console.warn('matriz lojas', rm.e.message); renderMatriz(null); }
      else { lastMatriz = rm.v; renderMatriz(lastMatriz); }
      var rd2 = await pMatrizD;
      if (rd2.e) { console.warn('matriz deptos', rd2.e.message); renderMatrizDepto(null); }
      else { lastMatrizDepto = rd2.v; renderMatrizDepto(lastMatrizDepto); }

      setAtualizado();
    } catch (err) {
      console.error(err);
      alert('Erro ao carregar dados: ' + err.message);
    } finally {
      setLoading(false);
    }
  }

  function renderKPIs(k) {
    function set(id, v) {
      var node = el(id);
      if (!node) return;
      node.textContent = fmtMoney(v);
      node.className = ('kpi-value text-center mt-1 font-bold tabular-nums ' + moneyClass(v)).trim();
    }
    set('kpi-total', k.total);
    set('kpi-normal', k.N);
    set('kpi-top20', k.T);
    set('kpi-inv', k.I);
  }

  function cellMoney(v) {
    return '<td class="py-1.5 tabular-nums text-xs col-val ' + moneyClass(v) + '">' + fmtMoney(v) + '</td>';
  }

  function rankingRows(list, nameKey, dataAttr) {
    return (list || []).map(function (row) {
      return '<tr class="border-t border-slate-50 hover:bg-slate-50 cursor-pointer" ' + dataAttr + '="' + row[nameKey] + '">' +
        '<td class="py-1.5 pl-1 text-sm font-medium text-slate-800 col-name">' + row[nameKey] + '</td>' +
        cellMoney(row.N) + cellMoney(row.T) + cellMoney(row.I) + cellMoney(row.total) +
        '</tr>';
    }).join('');
  }

  function rankingTotalRow(list) {
    var sumN = 0, sumT = 0, sumI = 0, sumTot = 0;
    (list || []).forEach(function (row) {
      sumN += Number(row.N) || 0;
      sumT += Number(row.T) || 0;
      sumI += Number(row.I) || 0;
      sumTot += Number(row.total) || 0;
    });
    function cellBold(v) {
      return '<td class="py-2 tabular-nums text-xs font-bold col-val ' + moneyClass(v) + '">' + fmtMoney(v) + '</td>';
    }
    return '<tr class="border-t-2 border-slate-300 bg-slate-50">' +
      '<td class="py-2 pl-1 text-sm font-bold text-slate-900 col-name">Total</td>' +
      cellBold(sumN) + cellBold(sumT) + cellBold(sumI) + cellBold(sumTot) +
      '</tr>';
  }

  function sortRanking(list, selectId, nameKey) {
    list = (list || []).slice();
    var sort = (el(selectId) && el(selectId).value) || 'total_asc';
    if (sort === 'total_asc') list.sort(function (a, b) { return a.total - b.total; });
    else if (sort === 'total_desc') list.sort(function (a, b) { return b.total - a.total; });
    else list.sort(function (a, b) { return String(a[nameKey]).localeCompare(String(b[nameKey])); });
    return list;
  }

  function renderLojas(list) {
    list = (list || []).slice();
    var sort = (el('sort-lojas') && el('sort-lojas').value) || 'total_asc';
    if (sort === 'total_asc') list.sort(function (a, b) { return a.total - b.total; });
    else if (sort === 'total_desc') list.sort(function (a, b) { return b.total - a.total; });
    else list.sort(function (a, b) { return String(a.loja).localeCompare(String(b.loja)); });
    cacheLojas = list;
    var tbody = el('rank-lojas');
    if (!tbody) return;
    tbody.innerHTML = rankingRows(list, 'loja', 'data-filter-loja') + rankingTotalRow(list);
    tbody.querySelectorAll('[data-filter-loja]').forEach(function (row) {
      row.addEventListener('click', function () {
        filters.loja = row.dataset.filterLoja;
        if (el('f-loja')) el('f-loja').value = filters.loja;
        refreshAll();
      });
    });
  }

  function renderDeptos(list) {
    list = sortRanking(list, 'sort-deptos', 'depto');
    cacheDeptos = list;
    var tbody = el('rank-deptos');
    if (!tbody) return;
    tbody.innerHTML = rankingRows(list, 'depto', 'data-filter-depto') + rankingTotalRow(list);
    tbody.querySelectorAll('[data-filter-depto]').forEach(function (row) {
      row.addEventListener('click', function () {
        filters.depto = [row.dataset.filterDepto];
        document.querySelectorAll('.f-depto-cb').forEach(function (c) {
          c.checked = c.value === row.dataset.filterDepto;
        });
        syncGrupoSelect();
        refreshAll();
      });
    });
  }

  function renderRegionais(list) {
    list = sortRanking(list, 'sort-regionais', 'regional');
    cacheRegionais = list;
    var tbody = el('rank-regionais');
    if (!tbody) return;
    tbody.innerHTML = rankingRows(list, 'regional', 'data-filter-reg') + rankingTotalRow(list);
    tbody.querySelectorAll('[data-filter-reg]').forEach(function (row) {
      row.addEventListener('click', function () {
        filters.regional = row.dataset.filterReg;
        if (el('f-regional')) el('f-regional').value = filters.regional;
        fillLojasForRegional();
        refreshAll();
      });
    });
  }

  function renderChart(meses) {
    if (!window.Chart) return; // gráfico de evolução está oculto; para reativar, inclua chart.js no index.html
    var canvas = el('chart-evolucao');
    if (!canvas) return;
    var order = { jan:1,fev:2,mar:3,abr:4,mai:5,jun:6,jul:7,ago:8,set:9,out:10,nov:11,dez:12 };
    meses = (meses || []).slice().sort(function (a, b) {
      return (order[a.mes] || 99) - (order[b.mes] || 99);
    });
    var labels = meses.map(function (m) { return m.mes; });
    var key = evolTipo === 'ALL' ? 'total' : evolTipo;
    var data = meses.map(function (m) { return Number(m[key]) || 0; });
    var label = evolTipo === 'ALL' ? 'Total' : evolTipo === 'N' ? 'Ajustes' : evolTipo === 'T' ? 'TOP20/Aj.Neg.' : 'Inv. Dept.';

    if (chartEvol) chartEvol.destroy();
    chartEvol = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{
          label: label,
          data: data,
          backgroundColor: data.map(function (v) {
            return v < 0 ? 'rgba(239,68,68,0.75)' : v > 0 ? 'rgba(16,185,129,0.75)' : 'rgba(148,163,184,0.5)';
          }),
          borderRadius: 6,
          maxBarThickness: 36
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function (ctx) { return label + ': ' + fmtMoney(ctx.parsed.y); }
            }
          },
          datalabels: {
            anchor: 'end',
            align: function (ctx) {
              return ctx.dataset.data[ctx.dataIndex] < 0 ? 'start' : 'end';
            },
            clamp: true,
            color: '#334155',
            font: { size: 9, weight: '600' },
            formatter: function (v) {
              if (v === 0) return '';
              return fmtMoney(v);
            }
          }
        },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 11 } } },
          y: {
            grid: { color: '#f1f5f9' },
            ticks: {
              font: { size: 10 },
              callback: function (v) {
                return Number(v).toLocaleString('pt-BR', { notation: 'compact' });
              }
            }
          }
        }
      }
    });
  }

  function renderTopFaltas(list) {
    var box = el('rank-faltas');
    if (!box) return;
    box.innerHTML = (list || []).map(function (p, i) {
      return '<button data-prod="' + p.cod + '" class="w-full text-left px-3 py-2.5 hover:bg-slate-50 flex items-start gap-2">' +
        '<span class="text-[11px] text-slate-400 w-5 shrink-0">' + (i + 1) + '</span>' +
        '<div class="min-w-0 flex-1"><p class="text-sm font-medium text-slate-800 truncate">' + p.produto + '</p>' +
        '<p class="text-[10px] text-slate-400 mt-0.5">' + (p.depto || '') + ' · Cód ' + p.cod + '</p></div>' +
        '<span class="text-xs font-semibold tabular-nums ' + moneyClass(p.valor) + '">' + fmtMoney(p.valor) + '</span></button>';
    }).join('') || '<p class="p-4 text-sm text-slate-400">Sem dados</p>';
    box.querySelectorAll('[data-prod]').forEach(function (btn) {
      btn.addEventListener('click', function () { openProductModal(btn.dataset.prod); });
    });
  }

  function renderTopSobras(list) {
    var box = el('rank-sobras');
    if (!box) return;
    box.innerHTML = (list || []).map(function (p, i) {
      return '<button data-prod="' + p.cod + '" class="w-full text-left px-3 py-2.5 hover:bg-slate-50 flex items-start gap-2">' +
        '<span class="text-[11px] text-slate-400 w-5 shrink-0">' + (i + 1) + '</span>' +
        '<div class="min-w-0 flex-1"><p class="text-sm font-medium text-slate-800 truncate">' + p.produto + '</p>' +
        '<p class="text-[10px] text-slate-400 mt-0.5">' + (p.depto || '') + ' · Cód ' + p.cod + '</p></div>' +
        '<span class="text-xs font-semibold tabular-nums ' + moneyClass(p.valor) + '">' + fmtMoney(p.valor) + '</span></button>';
    }).join('') || '<p class="p-4 text-sm text-slate-400">Sem dados</p>';
    box.querySelectorAll('[data-prod]').forEach(function (btn) {
      btn.addEventListener('click', function () { openProductModal(btn.dataset.prod); });
    });
  }

  function renderMatriz(data) {
    var head = el('matriz-head');
    var body = el('matriz-body');
    var empty = el('matriz-empty');
    if (!head || !body) return;

    if (empty) empty.classList.add('hidden');

    var meses = (data && data.meses) || [];
    var linhas = (data && data.linhas) || [];
    head.innerHTML = '<th class="pb-2 font-medium pl-1 text-left sticky top-0 left-0 bg-white z-20 col-name">Loja</th>' +
      meses.map(function (m) {
        var label = m ? (m.charAt(0).toUpperCase() + m.slice(1)) : m;
        return '<th class="pb-2 font-medium text-center px-1.5 whitespace-nowrap sticky top-0 bg-white z-10 col-val">' + label + '</th>';
      }).join('');

    if (!linhas.length) {
      body.innerHTML = '<tr><td class="py-4 text-sm text-slate-400" colspan="' + (meses.length + 1) + '">Sem dados para esta regional</td></tr>';
      return;
    }

    var totals = {};
    meses.forEach(function (m) { totals[m] = 0; });
    var rowsHtml = linhas.map(function (row) {
      var por = row.por_mes || {};
      return '<tr class="border-t border-slate-50">' +
        '<td class="py-1.5 pl-1 pr-2 text-sm font-medium text-slate-800 sticky left-0 bg-white whitespace-nowrap col-name">' + row.loja + '</td>' +
        meses.map(function (m) {
          var v = por[m] != null ? Number(por[m]) : 0;
          totals[m] += v;
          return '<td class="py-1.5 px-1.5 text-center tabular-nums text-xs whitespace-nowrap col-val ' + moneyClass(v) + '">' + fmtMoney(v) + '</td>';
        }).join('') +
        '</tr>';
    }).join('');

    var totalRow = '<tr class="border-t-2 border-slate-300 bg-slate-50">' +
      '<td class="py-2 pl-1 pr-2 text-sm font-bold text-slate-900 sticky left-0 bg-slate-50 whitespace-nowrap">Total</td>' +
      meses.map(function (m) {
        var v = totals[m] || 0;
        return '<td class="py-2 px-1.5 text-center tabular-nums text-xs font-bold whitespace-nowrap ' + moneyClass(v) + '">' + fmtMoney(v) + '</td>';
      }).join('') +
      '</tr>';

    body.innerHTML = rowsHtml + totalRow;
  }


  function renderMatrizDepto(data) {
    var head = el('matriz-depto-head');
    var body = el('matriz-depto-body');
    if (!head || !body) return;

    var meses = (data && data.meses) || [];
    var linhas = (data && data.linhas) || [];
    head.innerHTML = '<th class="pb-2 font-medium pl-1 text-left sticky top-0 left-0 bg-white z-20 col-name">Departamento</th>' +
      meses.map(function (m) {
        var label = m ? (m.charAt(0).toUpperCase() + m.slice(1)) : m;
        return '<th class="pb-2 font-medium text-center px-1.5 whitespace-nowrap sticky top-0 bg-white z-10 col-val">' + label + '</th>';
      }).join('');

    if (!linhas.length) {
      body.innerHTML = '<tr><td class="py-4 text-sm text-slate-400" colspan="' + (meses.length + 1) + '">Sem dados</td></tr>';
      return;
    }

    var totals = {};
    meses.forEach(function (m) { totals[m] = 0; });
    var rowsHtml = linhas.map(function (row) {
      var por = row.por_mes || {};
      return '<tr class="border-t border-slate-50">' +
        '<td class="py-1.5 pl-1 pr-2 text-sm font-medium text-slate-800 sticky left-0 bg-white whitespace-nowrap col-name">' + (row.depto || '') + '</td>' +
        meses.map(function (m) {
          var v = por[m] != null ? Number(por[m]) : 0;
          totals[m] += v;
          return '<td class="py-1.5 px-1.5 text-center tabular-nums text-xs whitespace-nowrap col-val ' + moneyClass(v) + '">' + fmtMoney(v) + '</td>';
        }).join('') +
        '</tr>';
    }).join('');

    var totalRow = '<tr class="border-t-2 border-slate-300 bg-slate-50">' +
      '<td class="py-2 pl-1 pr-2 text-sm font-bold text-slate-900 sticky left-0 bg-slate-50 whitespace-nowrap">Total</td>' +
      meses.map(function (m) {
        var v = totals[m] || 0;
        return '<td class="py-2 px-1.5 text-center tabular-nums text-xs font-bold whitespace-nowrap ' + moneyClass(v) + '">' + fmtMoney(v) + '</td>';
      }).join('') +
      '</tr>';

    body.innerHTML = rowsHtml + totalRow;
  }

  function openListModal(title, html) {
    if (el('list-modal-title')) el('list-modal-title').textContent = title;
    if (el('list-modal-body')) el('list-modal-body').innerHTML = html;
    if (el('list-modal')) el('list-modal').classList.remove('hidden');
  }
  function closeListModal() {
    if (el('list-modal')) el('list-modal').classList.add('hidden');
  }

  function tableHtml(list, nameKey, nameLabel) {
    return '<div class="overflow-x-auto scrollbar-thin"><table class="rank-table w-full text-left">' +
      '<thead><tr class="text-[10px] text-slate-400 uppercase">' +
      '<th class="pb-2 font-medium col-name">' + nameLabel + '</th>' +
      '<th class="pb-2 font-medium col-val">Ajustes</th>' +
      '<th class="pb-2 font-medium col-val">TOP20/Aj.Neg.</th>' +
      '<th class="pb-2 font-medium col-val">Inv.</th>' +
      '<th class="pb-2 font-medium col-val">Total</th>' +
      '</tr></thead><tbody>' +
      rankingRows(list, nameKey, 'data-x') + rankingTotalRow(list) +
      '</tbody></table></div>';
  }

  async function openProductModal(cod) {
    try {
      setLoading(true);
      var det = await rpc('api_produto_detalhe', Object.assign(filterParams(), { p_codigo: cod }));
      if (!det) { alert('Produto não encontrado'); return; }
      var lojaRows = (det.por_loja || []).map(function (e) {
        return '<tr class="border-t border-slate-50"><td class="py-1.5 text-sm">' + e.loja + '</td>' +
          '<td class="py-1.5 text-sm text-right tabular-nums ' + moneyClass(e.valor) + '">' + fmtMoney(e.valor) + '</td></tr>';
      }).join('');
      var hist = (det.historico || []).map(function (h) {
        return '<tr class="border-t border-slate-50"><td class="py-1 text-xs">' + h.data + '</td><td class="py-1 text-xs">' + h.loja +
          '</td><td class="py-1 text-xs">' + tipoLabel(h.tipo) + '</td><td class="py-1 text-xs text-right tabular-nums ' + moneyClass(h.valor) + '">' + fmtMoney(h.valor) + '</td></tr>';
      }).join('');
      el('modal-title').textContent = det.produto || 'Produto';
      el('modal-body').innerHTML =
        '<p class="text-xs text-slate-400 mt-1">Cód ' + det.codigo + ' · ' + (det.depto || '') + '</p>' +
        '<p class="text-lg font-bold mt-2 ' + moneyClass(det.total) + '">' + fmtMoney(det.total) + '</p>' +
        '<h4 class="text-xs font-semibold uppercase text-slate-500 mt-4 mb-1">Por loja</h4>' +
        '<table class="w-full"><thead><tr class="text-[10px] text-slate-400 uppercase"><th class="pb-1 font-medium text-left">Loja</th><th class="pb-1 font-medium text-right">Resultado</th></tr></thead><tbody>' + lojaRows + '</tbody></table>' +
        '<h4 class="text-xs font-semibold uppercase text-slate-500 mt-4 mb-1">Histórico</h4>' +
        '<table class="w-full"><thead><tr class="text-[10px] text-slate-400 uppercase"><th class="pb-1 font-medium text-left">Data</th><th class="pb-1 font-medium">Loja</th><th class="pb-1 font-medium">Tipo</th><th class="pb-1 font-medium text-right">Valor</th></tr></thead><tbody>' + hist + '</tbody></table>';
      el('modal').classList.remove('hidden');
    } catch (err) {
      alert('Erro: ' + err.message);
    } finally {
      setLoading(false);
    }
  }
  function closeModal() { el('modal').classList.add('hidden'); }

  function exportCsv() {
    var rows = [];
    rows.push(['Tipo', 'Nome', 'Ajustes', 'TOP20/Aj.Neg.', 'Inv', 'Total'].join(';'));
    function add(tipo, list, key) {
      (list || []).forEach(function (r) {
        rows.push([tipo, r[key], r.N, r.T, r.I, r.total].join(';'));
      });
    }
    add('Loja', cacheLojas, 'loja');
    add('Departamento', cacheDeptos, 'depto');
    add('Regional', cacheRegionais, 'regional');
    if (lastMatriz && lastMatriz.linhas) {
      var meses = lastMatriz.meses || [];
      rows.push('');
      rows.push(['Matriz Loja x Mês'].concat(meses).concat(['Total']).join(';'));
      lastMatriz.linhas.forEach(function (r) {
        var por = r.por_mes || {};
        rows.push([r.loja].concat(meses.map(function (m) { return por[m] != null ? por[m] : ''; })).concat([r.total]).join(';'));
      });
    }
    var blob = new Blob(['\ufeff' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'painel-inventarios-' + new Date().toISOString().slice(0, 10) + '.csv';
    a.click();
  }

  // Events
  if (el('btn-filters')) el('btn-filters').addEventListener('click', openDrawer);
  if (el('btn-close-drawer')) el('btn-close-drawer').addEventListener('click', closeDrawer);
  if (el('drawer-overlay')) el('drawer-overlay').addEventListener('click', closeDrawer);
  if (el('btn-apply')) el('btn-apply').addEventListener('click', function () {
    readFiltersFromUI();
    refreshAll();
    closeDrawer();
  });
  if (el('btn-clear')) el('btn-clear').addEventListener('click', clearFilters);
  if (el('btn-export')) el('btn-export').addEventListener('click', exportCsv);
  if (el('sort-lojas')) el('sort-lojas').addEventListener('change', function () { renderLojas(cacheLojas); });
  var deptoBox = el('f-depto-container');
  if (deptoBox) deptoBox.addEventListener('wheel', function (e) {
    e.preventDefault();
    var d = e.deltaY;
    if (e.deltaMode === 1) d *= 16;
    else if (e.deltaMode === 2) d *= deptoBox.clientHeight;
    deptoBox.scrollTop += d * 0.35;
  }, { passive: false });
  if (el('sort-regionais')) el('sort-regionais').addEventListener('change', function () { renderRegionais(cacheRegionais); });
  if (el('sort-deptos')) el('sort-deptos').addEventListener('change', function () { renderDeptos(cacheDeptos); });
  if (el('top-n-faltas')) el('top-n-faltas').addEventListener('change', function () { refreshAll(); });
  if (el('top-n-sobras')) el('top-n-sobras').addEventListener('change', function () { refreshAll(); });
  if (el('modal-close')) el('modal-close').addEventListener('click', closeModal);
  if (el('modal-overlay')) el('modal-overlay').addEventListener('click', closeModal);
  if (el('list-modal-close')) el('list-modal-close').addEventListener('click', closeListModal);
  if (el('list-modal-overlay')) el('list-modal-overlay').addEventListener('click', closeListModal);

  if (el('btn-expand-lojas')) el('btn-expand-lojas').addEventListener('click', function () {
    openListModal('Todas as lojas', tableHtml(cacheLojas, 'loja', 'Loja'));
  });
  if (el('btn-expand-deptos')) el('btn-expand-deptos').addEventListener('click', function () {
    openListModal('Todos os departamentos', tableHtml(cacheDeptos, 'depto', 'Departamento'));
  });
  if (el('btn-expand-regionais')) el('btn-expand-regionais').addEventListener('click', function () {
    openListModal('Todas as regionais', tableHtml(cacheRegionais, 'regional', 'Regional'));
  });
  if (el('btn-expand-matriz')) el('btn-expand-matriz').addEventListener('click', function () {
    var wrap = el('matriz-wrap');
    if (wrap) openListModal('Lojas × Meses', wrap.innerHTML);
  });

  document.querySelectorAll('.evol-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      evolTipo = btn.dataset.evol;
      document.querySelectorAll('.evol-btn').forEach(function (b) {
        b.classList.toggle('chip-active', b === btn);
        b.classList.toggle('bg-slate-100', b !== btn);
        b.classList.toggle('text-slate-600', b !== btn);
      });
      if (lastDashboard && lastDashboard.evolucao) renderChart(lastDashboard.evolucao);
      else refreshAll();
    });
  });

  document.querySelectorAll('.matriz-btn').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      matrizTipo = btn.dataset.matriz;
      document.querySelectorAll('.matriz-btn').forEach(function (b) {
        b.classList.toggle('chip-active', b === btn);
        b.classList.toggle('bg-slate-100', b !== btn);
        b.classList.toggle('text-slate-600', b !== btn);
      });
      try {
        setLoading(true);
        lastMatriz = await rpc('api_matriz_lojas_mes', matrizFilterParams(matrizTipo));
        renderMatriz(lastMatriz);
      } catch (err) {
        console.error(err);
        alert('Erro na matriz: ' + err.message);
      } finally {
        setLoading(false);
      }
    });
  });

  document.querySelectorAll('.matriz-depto-btn').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      matrizDeptoTipo = btn.dataset.matrizDepto;
      document.querySelectorAll('.matriz-depto-btn').forEach(function (b) {
        b.classList.toggle('chip-active', b === btn);
        b.classList.toggle('bg-slate-100', b !== btn);
        b.classList.toggle('text-slate-600', b !== btn);
      });
      try {
        setLoading(true);
        lastMatrizDepto = await rpc('api_matriz_deptos_mes', matrizFilterParams(matrizDeptoTipo));
        renderMatrizDepto(lastMatrizDepto);
      } catch (err) {
        console.error(err);
        alert('Erro na matriz departamentos: ' + err.message);
      } finally {
        setLoading(false);
      }
    });
  });

  if (el('btn-expand-matriz-depto')) el('btn-expand-matriz-depto').addEventListener('click', function () {
    var wrap = el('matriz-depto-wrap');
    if (wrap) openListModal('Departamentos × Meses', wrap.innerHTML);
  });

  init();
})();
